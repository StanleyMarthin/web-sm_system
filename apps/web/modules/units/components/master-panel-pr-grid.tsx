"use client";

import type { CreatePrInput } from "@smsystem/contracts/pr";
import type { UnitPanelActivity, UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import type { CellValueChangedEvent, ColDef, ICellRendererParams } from "ag-grid-community";
import { useMemo, useRef, useState } from "react";
import { createPr } from "@/shared/api/pr/pr";
import { createCommandIntent, type CommandIntent } from "@/shared/api/command-intent";
import { SmsAgGrid, SmsGridDraftActions } from "@/shared/datagrid/sms-ag-grid";
import { SmartSelectCellEditor, type SmartSelectOption } from "./master-panel-smart-select-editor";

const ORIGIN_OPTIONS: SmartSelectOption[] = [
  { label: "Lokal", value: "LOKAL" },
  { label: "Luar Negeri", value: "LN" },
];
const PRIORITY_OPTIONS: SmartSelectOption[] = [
  { label: "Rendah", value: "LOW" },
  { label: "Normal", value: "NORMAL" },
  { label: "Tinggi", value: "HIGH" },
];

interface MasterPanelPrGridProps {
  detail: UnitPanelDetail;
  canCreatePr: boolean;
  onCreated: () => Promise<void>;
}

interface PrGridRow {
  clientId: string;
  id: string | null;
  isNew: boolean;
  prNumber: string;
  status: string;
  itemName: string;
  vendorSummary: string;
  totalItems: number | null;
  qty: number;
  uom: string;
  originType: "LOKAL" | "LN";
  estimatedPrice: number | null;
  targetDate: string;
  priority: string;
  notes: string;
  error: string | null;
}

function textMetadata(activity: UnitPanelActivity, key: string): string {
  const value = activity.metadata[key];
  return typeof value === "string" ? value : "";
}

function numberMetadata(activity: UnitPanelActivity, key: string): number | null {
  const value = Number(activity.metadata[key]);
  return Number.isFinite(value) ? value : null;
}

function compactItemSummary(itemSummary: string, totalItems: number | null): string {
  const names = itemSummary.split(",").map((item) => item.trim()).filter(Boolean);
  if (names.length === 0) return "-";
  const rest = Math.max((totalItems ?? names.length) - 1, 0);
  return rest > 0 ? `${names[0]} +${rest} item` : names[0];
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function makeDraftRow(detail: UnitPanelDetail): PrGridRow {
  return {
    clientId: `pr-draft-${crypto.randomUUID()}`,
    id: null,
    isNew: true,
    prNumber: "",
    status: "OPEN",
    itemName: detail.panel.name,
    vendorSummary: "-",
    totalItems: null,
    qty: 1,
    uom: "pcs",
    originType: "LOKAL",
    estimatedPrice: null,
    targetDate: today(),
    priority: "NORMAL",
    notes: "",
    error: null,
  };
}

function toExistingRows(detail: UnitPanelDetail): PrGridRow[] {
  return detail.activities
    .filter((activity) => activity.type === "PR")
    .map((activity) => {
      const totalItems = numberMetadata(activity, "totalItems");
      return {
        clientId: `pr-${activity.id}`,
        id: activity.id,
        isNew: false,
        prNumber: textMetadata(activity, "prNumber") || activity.title,
        status: activity.status ?? "-",
        itemName: compactItemSummary(textMetadata(activity, "itemSummary"), totalItems),
        vendorSummary: textMetadata(activity, "vendorSummary") || "-",
        totalItems,
        qty: 0,
        uom: "",
        originType: "LOKAL",
        estimatedPrice: null,
        targetDate: "",
        priority: "",
        notes: "",
        error: null,
      };
    });
}

function validateDraft(row: PrGridRow): string | null {
  if (!row.itemName.trim()) return "Item wajib diisi.";
  if (!Number.isFinite(row.qty) || row.qty <= 0) return "Qty harus lebih dari 0.";
  if (!row.uom.trim()) return "UOM wajib diisi.";
  if (row.estimatedPrice !== null && (!Number.isFinite(row.estimatedPrice) || row.estimatedPrice < 0)) return "Estimasi harga tidak valid.";
  return null;
}

function buildPayload(detail: UnitPanelDetail, row: PrGridRow): CreatePrInput {
  return {
    carId: detail.unitId,
    panelId: detail.panel.id,
    divisionName: null,
    targetDate: row.targetDate || null,
    priority: row.priority || "NORMAL",
    notes: row.notes.trim() || null,
    items: [{
      itemName: row.itemName.trim(),
      description: null,
      originType: row.originType,
      qty: row.qty,
      uom: row.uom.trim(),
      estimatedPrice: row.estimatedPrice,
      photoUrl: null,
    }],
  };
}

function ActionRenderer(params: ICellRendererParams<PrGridRow>) {
  const row = params.data;
  if (!row?.isNew) return row?.id ? <a href={`/pr/${row.id}`} className="text-app-accent-ink hover:underline">Detail</a> : null;
  return row.error ? <span className="text-[12px] text-destructive">{row.error}</span> : <span className="text-[12px] text-muted-foreground">Draft</span>;
}

export function MasterPanelPrGrid({ detail, canCreatePr, onCreated }: MasterPanelPrGridProps) {
  const [draftRows, setDraftRows] = useState<PrGridRow[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const commandIntents = useRef(new Map<string, CommandIntent>());
  const rows = useMemo(() => [...toExistingRows(detail), ...draftRows], [detail, draftRows]);

  const columnDefs = useMemo<ColDef<PrGridRow>[]>(() => [
    { headerName: "PR", field: "prNumber", editable: false, minWidth: 130 },
    { headerName: "Item", field: "itemName", editable: ({ data }) => Boolean(data?.isNew), minWidth: 220, flex: 1.5 },
    { headerName: "Qty", field: "qty", editable: ({ data }) => Boolean(data?.isNew), minWidth: 80, width: 85, valueParser: ({ newValue }) => Number(newValue), valueFormatter: ({ data, value }) => data?.isNew ? String(value ?? "") : "" },
    { headerName: "UOM", field: "uom", editable: ({ data }) => Boolean(data?.isNew), minWidth: 85, width: 90, valueFormatter: ({ data, value }) => data?.isNew ? String(value ?? "") : "" },
    {
      headerName: "Asal",
      field: "originType",
      editable: ({ data }) => Boolean(data?.isNew),
      cellEditor: SmartSelectCellEditor,
      cellEditorParams: { values: ORIGIN_OPTIONS },
      cellEditorPopup: true,
      cellEditorPopupPosition: "under",
      minWidth: 110,
      width: 120,
      valueFormatter: ({ data, value }) => data?.isNew ? ORIGIN_OPTIONS.find((option) => option.value === String(value ?? ""))?.label ?? "" : "",
    },
    { headerName: "Target", field: "targetDate", editable: ({ data }) => Boolean(data?.isNew), cellEditor: "agDateStringCellEditor", minWidth: 120 },
    {
      headerName: "Prioritas",
      field: "priority",
      editable: ({ data }) => Boolean(data?.isNew),
      cellEditor: SmartSelectCellEditor,
      cellEditorParams: { values: PRIORITY_OPTIONS },
      cellEditorPopup: true,
      cellEditorPopupPosition: "under",
      minWidth: 110,
      valueFormatter: ({ data, value }) => data?.isNew ? PRIORITY_OPTIONS.find((option) => option.value === String(value ?? ""))?.label ?? "" : "",
    },
    { headerName: "Status", field: "status", editable: false, minWidth: 115 },
    { headerName: "Vendor", field: "vendorSummary", editable: false, minWidth: 140 },
    { headerName: "Tindakan", field: "error", editable: false, cellRenderer: ActionRenderer, minWidth: 130, pinned: "right" },
  ], []);

  function updateDraft(event: CellValueChangedEvent<PrGridRow>) {
    const row = event.data;
    if (!row.isNew) return;
    setDraftRows((current) => current.map((draft) => draft.clientId === row.clientId ? { ...row, error: null } : draft));
  }

  async function saveDrafts() {
    if (draftRows.length === 0 || isSaving) return;
    const validated = draftRows.map((row) => ({ ...row, error: validateDraft(row) }));
    const firstError = validated.find((row) => row.error);
    if (firstError) {
      setDraftRows(validated);
      setError(firstError.error);
      return;
    }

    setIsSaving(true);
    setError(null);
    for (const row of validated) {
      const payload = buildPayload(detail, row);
      const intent = commandIntents.current.get(row.clientId) ?? createCommandIntent();
      commandIntents.current.set(row.clientId, intent);
      const operationKey = intent.key(payload);
      let result;
      try { result = await createPr({ ...payload, operationKey, businessEventKey: operationKey }); }
      catch {
        setError("Layanan PR belum dapat dihubungi. Coba simpan kembali untuk melanjutkan draft yang sama.");
        setIsSaving(false);
        return;
      }
      if (!result.success) {
        setDraftRows((current) => current.map((draft) => draft.clientId === row.clientId ? { ...draft, error: result.message } : draft));
        setError(result.message);
        setIsSaving(false);
        return;
      }
      commandIntents.current.delete(row.clientId);
      setDraftRows(current => current.filter(draft => draft.clientId !== row.clientId));
    }
    setDraftRows([]);
    await onCreated();
    setIsSaving(false);
  }

  return (
    <div className="space-y-3 border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[12px] font-mono uppercase tracking-[0.12em] text-muted-foreground">Purchase Request</p>
          {error ? <p className="mt-1 text-[13px] text-destructive">{error}</p> : null}
        </div>
        <SmsGridDraftActions
          canCreate={canCreatePr}
          hasDrafts={draftRows.length > 0}
          isSaving={isSaving}
          onAdd={() => setDraftRows((current) => [...current, makeDraftRow(detail)])}
          onSave={() => void saveDrafts()}
          onCancel={() => { setDraftRows([]); setError(null); }}
        />
      </div>
      <SmsAgGrid<PrGridRow>
        heightClassName="h-[20rem]"
        rowData={rows}
        columnDefs={columnDefs}
        getRowId={({ data }) => data.clientId}
        singleClickEdit
        onCellValueChanged={updateDraft}
        emptyMessage="Belum ada PR untuk part ini."
      />
    </div>
  );
}
