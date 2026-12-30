"use client";

import type {
  PrGridQuery,
  PrGridReference,
  PrRecord,
} from "@smsystem/contracts/pr";
import type { GridFilter } from "@smsystem/contracts/grid";
import type { CreateUnitPanelRequest, UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { PackageSearch, RefreshCcw, Loader2, UploadCloud, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { createPr, requestPrUploadTicket } from "@/shared/api/pr/pr";
import { useCommandIntent } from "@/shared/hooks/use-command-intent";
import { createUnitPanel, fetchUnitPanels } from "@/shared/api/units/units";
import { MasterPanelCreateForm } from "@/modules/units/components/master-panel-create-form";
import { SearchableSelect } from "@/shared/ui/compact";
import {humanizeCodeLabel} from "@/shared/format/humanize";
import { flattenPrMasterPanels, resolvePrMasterSelection, resolvePrWarehouseSource, type PrWarehouseSource } from "../pr-master-panels";
import { ReferenceSelect } from "@/shared/ui/reference-select";
import { SmartDataGrid } from "@/shared/datagrid/smart-data-grid";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import type {
  SmartDataGridColumn,
  SmartDataGridFilterDefinition,
  SmartDataGridSavedView,
  SmartDataGridSortOption,
} from "@/shared/datagrid/types";

interface PrListShellProps {
  rows: PrRecord[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
  state: PrGridQuery;
  references: PrGridReference;
  summary: {
    pendingApproval: number;
    huntingCount: number;
    orderedCount: number;
    criticalCount: number;
  };
  criticalRows: PrRecord[];
  canCreate: boolean;
  canManagePanels: boolean;
  canLinkWarehouseRequest?: boolean;
}

interface PrItemState {
  warehouseSource?:PrWarehouseSource;
  panelId: number | null;
  description: string;
  qty: string;
  uom: string;
  estimatedPrice: string;
  photoUrl: string;
  isUploading?: boolean;
}

interface PrCreateFormState {
  carId: string;
  targetDivisionId: string;
  targetDate: string;
  priority: string;
  notes: string;
  items: PrItemState[];
}

function emptyForm(): PrCreateFormState {
  return {
    carId: "",
    targetDivisionId: "",
    targetDate: "",
    priority: "NORMAL",
    notes: "",
    items: [
      {
        panelId: null,
        description: "",
        qty: "1",
        uom: "pcs",
        estimatedPrice: "",
        photoUrl: "",
      },
    ],
  };
}

function SummaryCard({
  label,
  value,
  helper,
}: {
  label: string;
  value: string;
  helper?: string;
}) {
  return (
    <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-5">
      <p className="text-[10px] uppercase tracking-[0.18em] text-foreground/35">{label}</p>
      <p className="mt-3 text-lg text-foreground">{value}</p>
      {helper ? <p className="mt-2 text-sm text-foreground/40">{helper}</p> : null}
    </div>
  );
}

const sortOptions: SmartDataGridSortOption[] = [
  { label: "Dibuat", value: "createdAt" },
  { label: "Nomor PR", value: "prNumber" },
  { label: "Unit", value: "unitName" },
  { label: "Divisi", value: "divisionName" },
  { label: "Status", value: "status" },
  { label: "Jumlah Item", value: "totalItems" },
  { label: "Total Qty", value: "totalQty" },
  { label: "Aging", value: "agingDays" },
];

const savedViews: SmartDataGridSavedView[] = [
  {
    id: "all-pr",
    label: "All",
    sortBy: "createdAt",
    sortDirection: "desc",
    filters: [],
  },
  {
    id: "approval",
    label: "Belum disetujui",
    sortBy: "createdAt",
    sortDirection: "desc",
    filters: [
      {
        field: "accTracking",
        operator: "contains",
        value: "PENDING",
      } satisfies GridFilter,
    ],
  },
  {
    id: "hunting",
    label: "Hunting",
    sortBy: "createdAt",
    sortDirection: "desc",
    filters: [
      {
        field: "status",
        operator: "eq",
        value: "HUNTING",
      } satisfies GridFilter,
    ],
  },
];

const columns: SmartDataGridColumn[] = [
  {
    key: "prNumber",
    label: "PR",
    kind: "mono",
    sticky: true,
    renderCell: (value, row) => (
      <Link
        href={`/pr/${String(row.prId)}`}
        className="text-app-accent-ink transition-colors hover:text-app-accent-ink"
      >
        {String(value)}
      </Link>
    ),
  },
  { key: "unitName", label: "Unit" },
  { key: "divisionName", label: "Divisi" },
  { key: "requestedByName", label: "Requester" },
  { key: "status", label: "Status proses", kind: "status",renderCell:(value,row)=>humanizeCodeLabel(String(row.processingStatus??value)) },
  { key: "totalItems", label: "Item", kind: "number", align: "right" },
  { key: "vendorSummary", label: "Vendor" },
  { key: "agingDays", label: "Aging", kind: "number", align: "right" },
  { key: "riskScore", label: "Risk", kind: "number", align: "right" },
];

export function PrListShell({
  rows,
  meta,
  state,
  references,
  summary,
  criticalRows,
  canCreate,
  canManagePanels,
  canLinkWarehouseRequest=false,
}: PrListShellProps) {
  const router = useRouter();
  const commandIntent = useCommandIntent();
  const [isPending, startTransition] = useTransition();
  const [form, setForm] = useState<PrCreateFormState>(emptyForm());
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [panelRecords, setPanelRecords] = useState<UnitPanelRecord[]>([]);
  const [warehouseSources,setWarehouseSources]=useState<PrWarehouseSource[]>([]);
  const [isLoadingPanels, setIsLoadingPanels] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [creatingPanelIndex, setCreatingPanelIndex] = useState<number | null>(null);
  const [isSavingPanel, setIsSavingPanel] = useState(false);
  const [panelCreateError, setPanelCreateError] = useState<string | null>(null);
  const panelRequest = useRef(0);
  const panelOptions = panelRecords.filter((record) => record.isActive && record.carId === form.carId).map((record) => ({
    value: String(record.id),
    label: `${record.name} · ${record.category ?? "Lainnya"} / ${record.section}${record.partNumber ? ` · ${record.partNumber}` : ""} (#${record.id})`,
  }));

  async function changeUnit(carId: string) {
    const request = ++panelRequest.current;
    setForm((current) => ({ ...current, carId, items: current.items.map((item) => ({ ...item, panelId: null,warehouseSource:undefined })) }));
    setWarehouseSources([]);
    setPanelRecords([]);
    setPanelError(null);
    setError(null);
    setIsLoadingPanels(Boolean(carId));
    if (!carId) return;
    const result = await fetchUnitPanels("", carId);
    if (request !== panelRequest.current) return;
    setIsLoadingPanels(false);
    if (!result.payload) {
      setPanelError("Master panel/part unit belum berhasil dimuat. Coba lagi.");
      return;
    }
    setPanelRecords(flattenPrMasterPanels(result.payload.data.tree));
  }

  async function handleCreatePanel(input: CreateUnitPanelRequest) {
    if (!canCreate || !canManagePanels || !form.carId || creatingPanelIndex === null || isSavingPanel) return;
    const index = creatingPanelIndex;
    const carId = form.carId;
    setIsSavingPanel(true);
    setPanelCreateError(null);
    try {
      const result = await createUnitPanel(carId, input);
      if (!result.success) {
        setPanelCreateError(result.message);
        return;
      }
      setPanelRecords((current) => [...current, ...flattenPrMasterPanels([result.result])]);
      setForm((current) => ({ ...current, items: current.items.map((item, itemIndex) => itemIndex === index ? { ...item, panelId: result.result.id } : item) }));
      setCreatingPanelIndex(null);
    } catch (cause) {
      setPanelCreateError(cause instanceof Error ? cause.message : "Panel/part belum berhasil disimpan.");
    } finally {
      setIsSavingPanel(false);
    }
  }

  async function handleUploadFile(index: number, file: File) {
    if (!file) return;

    setForm((current) => {
      const newItems = [...current.items];
      newItems[index] = { ...newItems[index], isUploading: true };
      return { ...current, items: newItems };
    });

    try {
      const ticketResult = await requestPrUploadTicket({
        filename: file.name,
        contentType: file.type || "image/jpeg",
        size: file.size,
      });

      if (!ticketResult.success) {
        throw new Error(ticketResult.message || "Gagal mendapatkan tiket upload.");
      }

      const uploadResponse = await fetch(ticketResult.result.uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": file.type || "image/jpeg",
        },
        body: file,
      });

      if (!uploadResponse.ok) {
        throw new Error("Upload ke penyimpanan gagal.");
      }

      setForm((current) => {
        const newItems = [...current.items];
        newItems[index] = {
          ...newItems[index],
          photoUrl: ticketResult.result.publicUrl,
          isUploading: false,
        };
        return { ...current, items: newItems };
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Gagal mengunggah foto.";
      alert(errMsg);
      setForm((current) => {
        const newItems = [...current.items];
        newItems[index] = { ...newItems[index], isUploading: false };
        return { ...current, items: newItems };
      });
    }
  }

  const filters: SmartDataGridFilterDefinition[] = [
    {
      field: "status",
      label: "Status",
      options: references.statuses,
    },
    {
      field: "accTracking",
      label: "Hasil persetujuan",
      options: references.approvalStages.filter(stage => stage.value === "APPROVED"),
    },
    {
      field: "divisionName",
      label: "Divisi",
      options: references.divisions,
    },
  ];

  async function handleCreate() {
    setMessage(null);
    setError(null);
    setIsCreating(true);

    try {
      if (form.items.some(item=>!item.warehouseSource)&&(isLoadingPanels || panelError)) throw new Error("Muat master panel/part unit terlebih dahulu.");
      const selection = resolvePrMasterSelection(form.carId, form.items.map((item) => item.panelId), panelRecords,form.items.map(item=>item.warehouseSource));
      const result = await createPr({
        operationKey: commandIntent.key(form),
        businessEventKey: commandIntent.key(form),
        carId: form.carId,
        panelId: selection.panelId,
        targetDivisionId: Number(form.targetDivisionId),
        divisionName: references.divisions.find(division => division.value === form.targetDivisionId)?.label ?? null,
        targetDate: form.targetDate || null,
        priority: form.priority || "NORMAL",
        notes: form.notes.trim() || null,
        items: form.items.map((item, index) => ({
          sourceTransactionItemId:item.warehouseSource?.id,
          masterItemId:item.warehouseSource?.itemId,
          countdownId:item.warehouseSource?.countdownId,
          panelId: item.panelId,
          itemName: selection.names[index],
          description: item.description.trim() || null,
          originType: null,
          qty: Number(item.qty),
          uom: item.uom.trim(),
          estimatedPrice: item.estimatedPrice ? Number(item.estimatedPrice) : null,
          photoUrl: item.photoUrl.trim() || null,
        })),
      });

      if (!result.success) {
        setError(result.message);
        return;
      }

      setMessage("Rekomendasi PR tersimpan. Pengajuan resmi dilakukan melalui detail PR.");
      commandIntent.reset();
      setForm(emptyForm());
      router.push(`/pr/${result.result.prId}`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "PR belum berhasil disimpan.");
    } finally {
      setIsCreating(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="grid gap-4 xl:grid-cols-[repeat(4,minmax(0,1fr))]">
        <SummaryCard
          label="Belum disetujui"
          value={String(summary.pendingApproval)}
          helper="Buka detail PR untuk memeriksa pengajuan dan tahap approval saat ini."
        />
        <SummaryCard
          label="Hunting"
          value={String(summary.huntingCount)}
          helper="PR yang sudah approved dan sedang procurement."
        />
        <SummaryCard
          label="Ordered"
          value={String(summary.orderedCount)}
          helper="PR yang sudah locked vendor dan menunggu barang datang."
        />
        <SummaryCard
          label="Critical"
          value={String(summary.criticalCount)}
          helper="Aging tinggi atau masih tertahan di fase aktif."
        />
      </section>

      <section className="rounded-[28px] border border-white/[0.06] bg-card p-6 shadow-[0_0_0_1px_rgba(255,255,255,0.02)]">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="max-w-2xl">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-primary/20">
                <PackageSearch className="h-5 w-5 text-app-accent-ink" />
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
                  Purchase Request
                </p>
                <h3 className="mt-1 text-lg font-medium text-foreground">
                  Intake PR, approval lane, hunting, dan receiving
                </h3>
              </div>
            </div>
            <p className="mt-3 text-sm leading-6 text-foreground/45">
              Data PR dibaca dari `sms_purchase.pur_pr_header` dan `pur_pr_items`, dengan scope
              unit/divisi tetap mengikuti session aktif dan assignment user.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              startTransition(() => {
                router.refresh();
              });
            }}
            className="inline-flex items-center gap-2 rounded-full bg-white/[0.03] px-3 py-1.5 text-[11px] uppercase tracking-[0.16em] text-foreground/55 ring-1 ring-white/[0.06] hover:text-foreground/80"
          >
            <RefreshCcw className="h-3.5 w-3.5" />
            {isPending ? "Refreshing" : "Refresh"}
          </button>
        </div>

        <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)]">
          <div className="rounded-3xl border border-white/[0.06] bg-white/[0.025] p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
              Critical PR
            </p>
            {criticalRows.length === 0 ? (
              <p className="mt-3 text-sm text-foreground/35">Belum ada PR critical di scope saat ini.</p>
            ) : (
              <SmsAgGrid<PrRecord> rowData={criticalRows} columnDefs={[
                { field: "prNumber", headerName: "PR", minWidth: 160, flex: 1, cellRenderer: ({ data }: { data?: PrRecord }) => data ? <Link href={`/pr/${encodeURIComponent(data.prId)}`} className="text-app-accent-ink underline">{data.prNumber}</Link> : null },
                { field: "unitName", headerName: "Unit", minWidth: 140, flex: 1 },
                { field: "status", headerName: "Status", minWidth: 120 },
                { field: "riskScore", headerName: "Risiko", width: 100 },
              ]} getRowId={params => params.data.prId} heightClassName="mt-4 h-64" />
            )}
          </div>

          <div className="rounded-3xl border border-white/[0.06] bg-white/[0.025] p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
              Rekomendasi PR
            </p>
            <p className="mt-2 text-xs text-muted-foreground">Simpan kebutuhan terlebih dahulu. KD atau KP mengajukan dokumen resmi dari halaman detail.</p>
            <div className="mt-3 grid gap-3">
              <select
                value={form.carId}
                onChange={(event) => void changeUnit(event.target.value)}
                disabled={!canCreate || isCreating || creatingPanelIndex !== null}
                aria-label="Unit PR"
                className="h-11 rounded-2xl border border-white/[0.06] bg-white/[0.03] px-3 text-sm text-foreground outline-none focus:border-primary/30 disabled:opacity-40"
              >
                <option value="">Pilih Unit</option>
                {references.units.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>

              <select
                value={form.targetDivisionId}
                onChange={event => {setWarehouseSources([]);setForm(current => ({ ...current, targetDivisionId: event.target.value,items:current.items.map(item=>({...item,...(item.warehouseSource?{warehouseSource:undefined,panelId:null}:{})})) }));}}
                disabled={!canCreate || isCreating}
                aria-label="Divisi tujuan kebutuhan PR"
                className="h-11 rounded-2xl border border-border bg-card px-3 text-sm text-foreground outline-none focus:border-primary/30 disabled:opacity-40"
              >
                <option value="">Pilih divisi tujuan kebutuhan</option>
                {references.divisions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>

              {isLoadingPanels ? <p role="status" className="text-sm text-muted-foreground">Memuat master panel/part unit...</p> : panelError ? (
                <div className="space-y-2">
                  <p role="alert" className="text-sm text-destructive">{panelError}</p>
                  <button type="button" onClick={() => void changeUnit(form.carId)} className="text-sm text-app-accent-ink focus-visible:ring-2 focus-visible:ring-primary">Coba lagi</button>
                </div>
              ) : form.carId && panelOptions.length === 0 ? <p role="status" className="text-sm text-muted-foreground">Belum ada master panel/part pada unit ini. {canManagePanels ? "Tambahkan melalui Buat panel/part baru." : "Minta pengelola master data menambahkan sparepart."}</p> : null}

              <div className="grid gap-3 md:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <span className="text-[10px] text-foreground/45 uppercase tracking-wider pl-1 font-medium">Target Date</span>
                  <input
                    type="date"
                    value={form.targetDate}
                    onChange={(event) => setForm((current) => ({ ...current, targetDate: event.target.value }))}
                    disabled={!canCreate}
                    className="h-11 rounded-2xl border border-white/[0.06] bg-white/[0.03] px-3 text-sm text-foreground outline-none focus:border-primary/30 disabled:opacity-40"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-[10px] text-foreground/45 uppercase tracking-wider pl-1 font-medium">Prioritas</span>
                  <select
                    value={form.priority}
                    onChange={(event) => setForm((current) => ({ ...current, priority: event.target.value }))}
                    disabled={!canCreate}
                    className="h-11 rounded-2xl border border-white/[0.06] bg-white/[0.03] px-3 text-sm text-foreground outline-none focus:border-primary/30 disabled:opacity-40"
                  >
                    <option value="NORMAL">NORMAL</option>
                    <option value="URGENT">URGENT</option>
                  </select>
                </div>
              </div>

              <textarea
                value={form.notes}
                onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
                disabled={!canCreate}
                placeholder="Catatan PR (Header)"
                className="min-h-20 rounded-3xl border border-white/[0.06] bg-white/[0.03] px-4 py-3 text-sm text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30 disabled:opacity-40"
              />

              <div className="border-t border-white/[0.06] my-2 pt-3">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs uppercase tracking-widest text-app-accent-ink/80 font-medium">List Item ({form.items.length})</span>
                  <button
                    type="button"
                    onClick={() => setForm((current) => ({
                      ...current,
                      items: [...current.items, { panelId: null, description: "", qty: "1", uom: "pcs", estimatedPrice: "", photoUrl: "" }]
                    }))}
                    disabled={!canCreate || isCreating || creatingPanelIndex !== null}
                    className="text-xs text-app-accent-ink hover:text-app-accent-ink font-semibold transition-colors"
                  >
                    + Tambah Item
                  </button>
                </div>

                <div className="space-y-4 max-h-[350px] overflow-y-auto pr-1">
                  {form.items.map((item, index) => (
                    <div key={index} className="relative rounded-2xl border border-white/[0.05] bg-white/[0.015] p-3 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-foreground/50">Item #{index + 1}</span>
                        {form.items.length > 1 && (
                          <button
                            type="button"
                            disabled={!canCreate || isCreating || creatingPanelIndex !== null}
                            onClick={() => setForm((current) => ({
                              ...current,
                              items: current.items.filter((_, idx) => idx !== index)
                            }))}
                            className="text-[10px] text-destructive hover:text-destructive transition-colors font-medium"
                          >
                            Hapus
                          </button>
                        )}
                      </div>

                      {canLinkWarehouseRequest?<div className="space-y-2">
                        <label htmlFor={`pr-warehouse-source-${index}`} className="text-sm text-muted-foreground">Permintaan gudang asal (opsional)</label>
                        <ReferenceSelect key={`${form.carId}-${form.targetDivisionId}-${index}`} id={`pr-warehouse-source-${index}`} ariaLabel={`Permintaan gudang asal item ${index+1}`}
                          source="requestItems" own parentId={form.carId} value={item.warehouseSource?.id??""}
                          options={warehouseSources.map(source=>({value:source.id,label:source.label}))}
                          acceptEntry={entry=>resolvePrWarehouseSource(entry,form.carId,Number(form.targetDivisionId))!==null}
                          onLoaded={(_source,entries)=>setWarehouseSources(previous=>[...new Map([...previous,...entries.map(entry=>resolvePrWarehouseSource(entry,form.carId,Number(form.targetDivisionId))).filter((source):source is PrWarehouseSource=>source!==null)].map(source=>[source.id,source])).values()])}
                          onChange={value=>setForm(current=>({...current,items:current.items.map((row,itemIndex)=>{
                            if(itemIndex!==index)return row;const source=warehouseSources.find(entry=>entry.id===value);
                            return{...row,warehouseSource:source,panelId:source?.masterPanelId??null,...(source?{uom:source.uom}:{})};
                          })}))}
                          disabled={!canCreate||!form.carId||!form.targetDivisionId||isCreating}
                          placeholder="Pilih kebutuhan gudang yang belum terpenuhi"/>
                      </div>:null}
                      <div role="group" aria-label={`Nama sparepart item ${index + 1}`} className="space-y-2">
                        <p className="text-sm text-muted-foreground">Nama sparepart</p>
                        {item.warehouseSource?<p className="text-sm">{item.warehouseSource.itemName}</p>:<SearchableSelect
                          key={form.carId}
                          value={item.panelId === null ? "" : String(item.panelId)}
                          options={panelOptions}
                          onChange={(value) => setForm((current) => ({ ...current, items: current.items.map((row, itemIndex) => itemIndex === index ? { ...row, panelId: value ? Number(value) : null } : row) }))}
                          disabled={!canCreate || !form.carId || isLoadingPanels || Boolean(panelError) || isCreating || creatingPanelIndex !== null}
                          placeholder={!form.carId ? "Pilih unit terlebih dahulu" : "Pilih panel/part dari master data"}
                        />}
                        {canCreate && canManagePanels && !item.warehouseSource ? (
                          <button type="button" disabled={!form.carId || isLoadingPanels || Boolean(panelError) || isCreating || creatingPanelIndex !== null}
                            onClick={() => { setPanelCreateError(null); setCreatingPanelIndex(index); }}
                            className="min-h-11 text-sm text-app-accent-ink focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-40">Buat panel/part baru</button>
                        ) : null}
                      </div>

                      <div className="grid gap-2 grid-cols-2">
                        <input
                          value={item.qty}
                          onChange={(event) => {
                            const val = event.target.value;
                            setForm((current) => {
                              const newItems = [...current.items];
                              newItems[index] = { ...newItems[index], qty: val };
                              return { ...current, items: newItems };
                            });
                          }}
                          disabled={!canCreate}
                          placeholder="Qty"
                          className="h-10 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2 text-xs text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30"
                        />
                        <input
                          value={item.uom}
                          onChange={(event) => {
                            const val = event.target.value;
                            setForm((current) => {
                              const newItems = [...current.items];
                              newItems[index] = { ...newItems[index], uom: val };
                              return { ...current, items: newItems };
                            });
                          }}
                          disabled={!canCreate}
                          placeholder="UOM"
                          className="h-10 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2 text-xs text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30"
                        />
                      </div>

                      <input
                        value={item.estimatedPrice}
                        onChange={(event) => {
                          const val = event.target.value;
                          setForm((current) => {
                            const newItems = [...current.items];
                            newItems[index] = { ...newItems[index], estimatedPrice: val };
                            return { ...current, items: newItems };
                          });
                        }}
                        disabled={!canCreate}
                        placeholder="Estimasi harga per item (optional)"
                        className="w-full h-10 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 text-xs text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30"
                      />

                      <div className="space-y-1.5">
                        {item.isUploading ? (
                          <div className="flex items-center justify-center w-full h-10 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 text-xs text-foreground/50">
                            <Loader2 className="h-4 w-4 animate-spin text-app-accent-ink mr-2" />
                            <span>Mengunggah foto...</span>
                          </div>
                        ) : item.photoUrl ? (
                          <div className="flex items-center justify-between w-full h-10 rounded-xl border border-primary/30 bg-primary/5 px-3 text-xs text-foreground">
                            <div className="flex items-center gap-2 overflow-hidden">
                              <img
                                src={item.photoUrl}
                                alt="Item attachment"
                                className="w-6 h-6 rounded object-cover border border-white/10"
                              />
                              <span className="truncate text-foreground/70 max-w-[180px]">
                                {item.photoUrl.split("/").pop()}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setForm((current) => {
                                  const newItems = [...current.items];
                                  newItems[index] = { ...newItems[index], photoUrl: "" };
                                  return { ...current, items: newItems };
                                });
                              }}
                              className="text-foreground/40 hover:text-foreground transition-colors"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                        ) : (
                          <div className="relative flex items-center justify-center w-full h-10 rounded-xl border border-dashed border-white/15 bg-white/[0.01] hover:bg-white/[0.03] transition-colors cursor-pointer group">
                            <input
                              type="file"
                              accept="image/*"
                              disabled={!canCreate}
                              onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) {
                                  handleUploadFile(index, file);
                                }
                              }}
                              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
                            />
                            <div className="flex items-center gap-2 text-foreground/40 group-hover:text-foreground/70 transition-colors pointer-events-none">
                              <UploadCloud className="h-4 w-4" />
                              <span className="text-xs">Upload Foto Item (Optional)</span>
                            </div>
                          </div>
                        )}
                      </div>

                      <textarea
                        value={item.description}
                        onChange={(event) => {
                          const val = event.target.value;
                          setForm((current) => {
                            const newItems = [...current.items];
                            newItems[index] = { ...newItems[index], description: val };
                            return { ...current, items: newItems };
                          });
                        }}
                        disabled={!canCreate}
                        placeholder="Deskripsi item / catatan teknis"
                        className="w-full min-h-16 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2 text-xs text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {message ? (
                <p className="rounded-2xl border border-success/15 bg-success/[0.08] px-3 py-2 text-sm text-success">
                  {message}
                </p>
              ) : null}
              {error ? (
                <p className="rounded-2xl border border-destructive/15 bg-destructive/[0.08] px-3 py-2 text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <button
                type="button"
                disabled={
                  !canCreate ||
                  isCreating ||
                  (form.items.some(item=>!item.warehouseSource)&&(isLoadingPanels || Boolean(panelError))) ||
                  creatingPanelIndex !== null ||
                  !form.carId ||
                  !form.targetDivisionId ||
                  !form.targetDate ||
                  form.items.some((it) => (!it.warehouseSource&&it.panelId === null) || !it.qty.trim() || !it.uom.trim())
                }
                onClick={() => {
                  void handleCreate();
                }}
                className="rounded-2xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary disabled:opacity-40"
              >
                {isCreating ? "Menyimpan..." : "Simpan rekomendasi PR"}
              </button>
            </div>
          </div>
        </div>
      </section>

      <SmartDataGrid
        renderMode="ag-grid"
        rowKeyField="prId"
        viewportClassName="max-h-[calc(100svh-260px)]"
        title="PR List"
        description="Pantau kebutuhan dan proses PR. Buka detail untuk status approval saat ini."
        columns={columns}
        rows={rows as unknown as Array<Record<string, string | number | boolean | null>>}
        meta={meta}
        state={state}
        searchPlaceholder="Cari PR, unit, requester, vendor, atau item..."
        filters={filters}
        sortOptions={sortOptions}
        savedViews={savedViews}
        emptyMessage="Belum ada PR yang cocok dengan query saat ini."
      />
      {creatingPanelIndex !== null ? (
        <MasterPanelCreateForm records={panelRecords} initialCategory="" initialParentId={form.items[creatingPanelIndex]?.panelId ?? null}
          isSaving={isSavingPanel} error={panelCreateError} onClose={() => setCreatingPanelIndex(null)} onSubmit={handleCreatePanel} />
      ) : null}
    </div>
  );
}
