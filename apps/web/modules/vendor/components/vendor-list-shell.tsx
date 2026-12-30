"use client";

import type {
  VendorGridQuery,
  VendorGridReference,
  VendorRecord,
  CreateVendorRequest,
  VendorContextReferences,
} from "@smsystem/contracts/vendor";
import type { GridFilter } from "@smsystem/contracts/grid";
import { RefreshCcw, SendToBack } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState, useTransition } from "react";
import { createVendor, fetchVendorContextReferences, fetchVendorGrid } from "@/shared/api/vendor/vendor";
import { useCommandIntent } from "@/shared/hooks/use-command-intent";
import { SmartDataGrid } from "@/shared/datagrid/smart-data-grid";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { gridPageParams, useCompleteGridRows } from "@/shared/datagrid/complete-grid-rows";
import type {
  SmartDataGridColumn,
  SmartDataGridFilterDefinition,
  SmartDataGridSavedView,
  SmartDataGridSortOption,
} from "@/shared/datagrid/types";

interface VendorListShellProps {
  rows: VendorRecord[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
  state: VendorGridQuery;
  references: VendorGridReference;
  summary: {
    pendingApproval: number;
    activeVendorCount: number;
    overdueCount: number;
    reworkCount: number;
  };
  canCreate: boolean;
}

interface VendorItemState {
  itemName: string;
  quantity: string;
  uom: string;
  goodsConditionOut: string;
  estimatedCost: string;
  masterPanelId: string;
  countdownId: string;
}

interface VendorCreateFormState {
  carId: string;
  targetDivisionId: string;
  vendorName: string;
  targetDateReturn: string;
  remarks: string;
  items: VendorItemState[];
}

function emptyForm(): VendorCreateFormState {
  return {
    carId: "",
    targetDivisionId: "",
    vendorName: "",
    targetDateReturn: "",
    remarks: "",
    items: [
      {
        itemName: "",
        quantity: "1",
        uom: "pcs",
        goodsConditionOut: "",
        estimatedCost: "",
        masterPanelId: "",
        countdownId: "",
      },
    ],
  };
}

export function buildVendorCreateItems(items: VendorItemState[]): CreateVendorRequest["items"] {
  return items.map(item=>({
    itemName: item.itemName.trim(),
    quantity: item.quantity ? Number(item.quantity) : null,
    uom: item.uom.trim() || null,
    goodsConditionOut: item.goodsConditionOut.trim() || null,
    estimatedCost: item.estimatedCost ? Number(item.estimatedCost) : null,
    ...(item.masterPanelId ? {masterPanelId:Number(item.masterPanelId)} : {}),
    ...(item.countdownId ? {countdownId:item.countdownId} : {}),
  }));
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
  { label: "Nomor WOV", value: "wovNumber" },
  { label: "Unit", value: "unitName" },
  { label: "Vendor", value: "vendorName" },
  { label: "Status", value: "status" },
  { label: "Target Kembali", value: "targetDateReturn" },
  { label: "Aging", value: "agingDays" },
];

const savedViews: SmartDataGridSavedView[] = [
  {
    id: "all-vendor",
    label: "Semua",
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
    id: "rework",
    label: "Rework",
    sortBy: "createdAt",
    sortDirection: "desc",
    filters: [
      {
        field: "status",
        operator: "eq",
        value: "REWORK_VENDOR",
      } satisfies GridFilter,
    ],
  },
];

const columns: SmartDataGridColumn[] = [
  {
    key: "wovNumber",
    label: "WOV",
    kind: "mono",
    sticky: true,
    renderCell: (value, row) => (
      <Link
        href={`/vendor/${String(row.wovId)}`}
        className="text-app-accent-ink transition-colors hover:text-app-accent-ink"
      >
        {String(value)}
      </Link>
    ),
  },
  { key: "unitName", label: "Unit" },
  { key: "vendorName", label: "Vendor" },
  { key: "itemName", label: "Item" },
  { key: "status", label: "Status", kind: "status" },
  { key: "targetDateReturn", label: "Target Return" },
  { key: "qcStatus", label: "QC", kind: "status" },
  { key: "agingDays", label: "Aging", kind: "number", align: "right" },
  { key: "riskScore", label: "Risk", kind: "number", align: "right" },
];

export function VendorListShell({
  rows,
  meta,
  state,
  references,
  summary,
  canCreate,
}: VendorListShellProps) {
  const fetchPage = useCallback((page: number) => fetchVendorGrid("", gridPageParams(state, page)), [state]);
  const snapshot = useCompleteGridRows({ rows, meta, query: state, fetchPage, rowKey: "wovId" });
  const criticalRows = snapshot.rows.filter(row => row.isCritical);
  const router = useRouter();
  const commandIntent = useCommandIntent();
  const [isPending, startTransition] = useTransition();
  const [form, setForm] = useState<VendorCreateFormState>(emptyForm());
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [context, setContext] = useState<VendorContextReferences>({panels:[],countdowns:[]});
  const [isLoadingContext,setIsLoadingContext] = useState(false);
  const [contextError,setContextError] = useState<string|null>(null);
  const contextRequest = useRef(0);

  async function changeUnit(carId:string) {
    const request=++contextRequest.current;
    setForm(current=>({...current,carId,items:current.carId===carId?current.items:current.items.map(item=>({...item,masterPanelId:"",countdownId:""}))}));
    setContext({panels:[],countdowns:[]});setContextError(null);setIsLoadingContext(Boolean(carId));
    if(!carId)return;
    const result=await fetchVendorContextReferences(carId);
    if(request!==contextRequest.current)return;
    setIsLoadingContext(false);
    if(!result.payload){setContextError(result.status===403?"Anda tidak memiliki akses ke panel dan Countdown unit ini.":"Panel dan Countdown belum berhasil dimuat. Coba lagi.");return;}
    setContext(result.payload);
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
      field: "vendorName",
      label: "Vendor",
      options: references.vendors,
    },
  ];

  async function handleCreate() {
    setMessage(null);
    setError(null);
    setIsCreating(true);

    try {
      const result = await createVendor({
        operationKey: commandIntent.key(form),
        businessEventKey: commandIntent.key(form),
        carId: form.carId,
        targetDivisionId: Number(form.targetDivisionId),
        coreId: null,
        prId: null,
        vendorId: null,
        vendorName: form.vendorName.trim() || null,
        picVendor: null,
        itemName: null,
        quantity: null,
        uom: null,
        goodsConditionOut: null,
        targetDateReturn: form.targetDateReturn || null,
        estimatedCost: null,
        remarks: form.remarks.trim() || null,
        items: buildVendorCreateItems(form.items),
      });

      if (!result.success) {
        setError(result.message);
        return;
      }

      setMessage("Rekomendasi WOV tersimpan. Pengajuan resmi dilakukan melalui detail WOV.");
      commandIntent.reset();
      setForm(emptyForm());
      setContext({panels:[],countdowns:[]});
      router.push(`/vendor/${result.result.wovId}`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Rekomendasi WOV belum berhasil disimpan.");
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
          helper="Buka detail WOV untuk memeriksa pengajuan dan tahap approval saat ini."
        />
        <SummaryCard
          label="WOV Aktif"
          value={String(summary.activeVendorCount)}
          helper="Ticket vendor yang belum masuk status closed."
        />
        <SummaryCard
          label="Overdue"
          value={String(summary.overdueCount)}
          helper="Target return lewat dari tanggal hari ini."
        />
        <SummaryCard
          label="Rework"
          value={String(summary.reworkCount)}
          helper="Ticket vendor yang kembali ke vendor untuk rework."
        />
      </section>

      <section className="rounded-[28px] border border-white/[0.06] bg-card p-6 shadow-[0_0_0_1px_rgba(255,255,255,0.02)]">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="max-w-2xl">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-primary/20">
                <SendToBack className="h-5 w-5 text-app-accent-ink" />
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
                  Vendor WO
                </p>
                <h3 className="mt-1 text-lg font-medium text-foreground">
                  Approval, progress vendor luar, dan receive checkpoint
                </h3>
              </div>
            </div>
            <p className="mt-3 text-sm leading-6 text-foreground/45">
              Modul ini membaca `sms_purchase.vnd_wo_vendor` dan membatasi read berdasarkan unit
              assignment serta divisi requester, bukan role hardcode.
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

        <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
          <div className="rounded-3xl border border-destructive/12 bg-destructive/[0.05] p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-destructive/75">
              Overdue Snapshot
            </p>
            {criticalRows.length === 0 ? (
              <p className="mt-3 text-sm text-foreground/35">Belum ada WOV urgent di scope aktif.</p>
            ) : (
              <SmsAgGrid<VendorRecord> key={snapshot.key} filterRows={snapshot.filterRows} rowData={criticalRows} columnDefs={[
                { field: "wovNumber", headerName: "WOV", minWidth: 160, flex: 1, cellRenderer: ({ data }: { data?: VendorRecord }) => data ? <Link href={`/vendor/${encodeURIComponent(data.wovId)}`} className="text-app-accent-ink underline">{data.wovNumber}</Link> : null },
                { field: "vendorName", headerName: "Vendor", minWidth: 140, flex: 1 },
                { field: "status", headerName: "Status", minWidth: 120 },
                { field: "targetDateReturn", headerName: "Target kembali", minWidth: 140 },
                { field: "riskScore", headerName: "Risiko", width: 100 },
              ]} getRowId={params => params.data.wovId} heightClassName="mt-4 h-64" />
            )}
          </div>

          <div className="rounded-3xl border border-white/[0.06] bg-white/[0.025] p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
              Rekomendasi WOV
            </p>
            <p className="mt-2 text-xs text-muted-foreground">Simpan kebutuhan terlebih dahulu. KD atau KP mengajukan dokumen resmi dari halaman detail.</p>
            <div className="mt-3 grid gap-3">
              <select
                value={form.carId}
                onChange={(event) => void changeUnit(event.target.value)}
                disabled={!canCreate || isCreating}
                aria-label="Unit kebutuhan WOV"
                className="h-11 rounded-2xl border border-white/[0.06] bg-white/[0.03] px-3 text-sm text-foreground outline-none focus:border-primary/30 disabled:opacity-40"
              >
                <option value="">Pilih Unit</option>
                {references.units.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>

              {isLoadingContext?<p role="status" className="text-xs text-muted-foreground">Memuat panel dan Countdown...</p>:null}
              {contextError?<div role="alert" className="space-y-1 text-xs text-destructive"><p>{contextError}</p><button type="button" onClick={()=>void changeUnit(form.carId)} disabled={!canCreate||isCreating} className="min-h-11 underline">Muat ulang panel dan Countdown</button></div>:null}

              <select
                value={form.targetDivisionId}
                onChange={event => setForm(current => ({ ...current, targetDivisionId: event.target.value }))}
                disabled={!canCreate || isCreating}
                aria-label="Divisi tujuan kebutuhan WOV"
                className="h-11 rounded-2xl border border-border bg-card px-3 text-sm text-foreground outline-none focus:border-primary/30 disabled:opacity-40"
              >
                <option value="">Pilih divisi tujuan kebutuhan</option>
                {references.divisions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>

              <input
                value={form.vendorName}
                onChange={(event) => setForm((current) => ({ ...current, vendorName: event.target.value }))}
                disabled={!canCreate}
                placeholder="Rekomendasi vendor (opsional)"
                aria-label="Rekomendasi vendor (opsional)"
                className="h-11 rounded-2xl border border-white/[0.06] bg-white/[0.03] px-3 text-sm text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30 disabled:opacity-40"
              />

              <div className="flex flex-col gap-1">
                <span className="text-[10px] text-foreground/45 uppercase tracking-wider pl-1 font-medium">Target Tanggal Kembali</span>
                <input
                  type="date"
                  value={form.targetDateReturn}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, targetDateReturn: event.target.value }))
                  }
                  disabled={!canCreate}
                  className="h-11 rounded-2xl border border-white/[0.06] bg-white/[0.03] px-3 text-sm text-foreground outline-none focus:border-primary/30 disabled:opacity-40"
                />
              </div>

              <textarea
                value={form.remarks}
                onChange={(event) => setForm((current) => ({ ...current, remarks: event.target.value }))}
                disabled={!canCreate}
                placeholder="Remarks (Header)"
                className="min-h-20 rounded-3xl border border-white/[0.06] bg-white/[0.03] px-4 py-3 text-sm text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30 disabled:opacity-40"
              />

              <div className="border-t border-white/[0.06] my-2 pt-3">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs uppercase tracking-widest text-app-accent-ink/80 font-medium">List Item ({form.items.length})</span>
                  <button
                    type="button"
                    onClick={() => setForm((current) => ({
                      ...current,
                      items: [...current.items, { itemName: "", quantity: "1", uom: "pcs", goodsConditionOut: "", estimatedCost: "", masterPanelId: "", countdownId: "" }]
                    }))}
                    disabled={!canCreate || isCreating}
                    className="text-xs text-app-accent-ink hover:text-app-accent-ink font-semibold transition-colors"
                  >
                    + Tambah Item Vendor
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

                      <input
                        value={item.itemName}
                        onChange={(event) => {
                          const val = event.target.value;
                          setForm((current) => {
                            const newItems = [...current.items];
                            newItems[index] = { ...newItems[index], itemName: val };
                            return { ...current, items: newItems };
                          });
                        }}
                        disabled={!canCreate}
                        placeholder="Item / Pekerjaan Vendor"
                        className="w-full h-10 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 text-xs text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30"
                      />

                      <label className="block text-xs text-muted-foreground">
                        Panel / part (opsional)
                        <select aria-label={`Panel / part item ${index+1} (opsional)`} value={item.masterPanelId} disabled={!canCreate||isCreating||!form.carId||isLoadingContext||Boolean(contextError)}
                          onChange={event=>setForm(current=>({...current,items:current.items.map((row,i)=>i===index?{...row,masterPanelId:event.target.value,countdownId:""}:row)}))}
                          className="mt-1 h-11 min-w-0 w-full rounded-xl border border-border bg-card px-3 text-xs text-foreground outline-none focus:border-primary/30 disabled:opacity-40">
                          <option value="">Tidak dipilih</option>
                          {context.panels.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
                        </select>
                      </label>
                      <label className="block text-xs text-muted-foreground">
                        Countdown (opsional)
                        <select aria-label={`Countdown item ${index+1} (opsional)`} value={item.countdownId} disabled={!canCreate||isCreating||!form.carId||isLoadingContext||Boolean(contextError)}
                          onChange={event=>{const value=event.target.value,job=context.countdowns.find(option=>option.value===value);setForm(current=>({...current,items:current.items.map((row,i)=>i===index?{...row,countdownId:value,masterPanelId:job?.masterPanelId==null?row.masterPanelId:String(job.masterPanelId)}:row)}));}}
                          className="mt-1 h-11 min-w-0 w-full rounded-xl border border-border bg-card px-3 text-xs text-foreground outline-none focus:border-primary/30 disabled:opacity-40">
                          <option value="">Tidak dipilih</option>
                          {context.countdowns.filter(option=>!item.masterPanelId||String(option.masterPanelId)===item.masterPanelId).map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
                        </select>
                      </label>

                      <div className="grid gap-2 grid-cols-2">
                        <input
                          value={item.quantity}
                          onChange={(event) => {
                            const val = event.target.value;
                            setForm((current) => {
                              const newItems = [...current.items];
                              newItems[index] = { ...newItems[index], quantity: val };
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
                        value={item.estimatedCost}
                        onChange={(event) => {
                          const val = event.target.value;
                          setForm((current) => {
                            const newItems = [...current.items];
                            newItems[index] = { ...newItems[index], estimatedCost: val };
                            return { ...current, items: newItems };
                          });
                        }}
                        disabled={!canCreate}
                        placeholder="Estimasi biaya per item (optional)"
                        className="w-full h-10 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 text-xs text-foreground outline-none placeholder:text-foreground/20 focus:border-primary/30"
                      />

                      <textarea
                        value={item.goodsConditionOut}
                        onChange={(event) => {
                          const val = event.target.value;
                          setForm((current) => {
                            const newItems = [...current.items];
                            newItems[index] = { ...newItems[index], goodsConditionOut: val };
                            return { ...current, items: newItems };
                          });
                        }}
                        disabled={!canCreate}
                        placeholder="Kondisi barang keluar..."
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
                  !form.carId ||
                  !form.targetDivisionId ||
                  !form.targetDateReturn ||
                  form.items.some((it) => !it.itemName.trim() || !it.quantity.trim() || !it.uom.trim())
                }
                onClick={() => {
                  void handleCreate();
                }}
                className="rounded-2xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary disabled:opacity-40"
              >
                {isCreating ? "Menyimpan..." : "Simpan rekomendasi WOV"}
              </button>
            </div>
          </div>
        </div>
      </section>

      <SmartDataGrid
        renderMode="ag-grid"
        rowKeyField="wovId"
        viewportClassName="max-h-[calc(100svh-260px)]"
        title="Vendor WO List"
        description="Pantau pekerjaan vendor dan penerimaan. Buka detail untuk status approval saat ini."
        columns={columns}
        rows={rows as unknown as Array<Record<string, string | number | boolean | null>>}
        meta={meta}
        state={state}
        searchPlaceholder="Cari WOV, unit, vendor, item, atau divisi..."
        filters={filters}
        sortOptions={sortOptions}
        savedViews={savedViews}
        emptyMessage="Belum ada Vendor WO yang cocok dengan query saat ini."
      />
    </div>
  );
}
