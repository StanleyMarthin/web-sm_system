"use client";

import type { CreateVendorRequest } from "@smsystem/contracts/vendor";
import type { UnitPanelActivity, UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import type { CellValueChangedEvent, ColDef, ICellRendererParams } from "ag-grid-community";
import { useMemo, useRef, useState } from "react";
import { createVendor } from "@/shared/api/vendor/vendor";
import { createCommandIntent, type CommandIntent } from "@/shared/api/command-intent";
import { SmsAgGrid, SmsGridDraftActions } from "@/shared/datagrid/sms-ag-grid";
import { SmartSelectCellEditor, type SmartSelectOption } from "./master-panel-smart-select-editor";

interface MasterPanelWovGridProps {
  detail: UnitPanelDetail;
  canCreateVendor: boolean;
  onCreated: () => Promise<void>;
}

interface WovGridRow {
  clientId: string;
  id: string | null;
  isNew: boolean;
  wovNumber: string;
  vendorName: string;
  itemName: string;
  status: string;
  targetDateReturn: string;
  parentKey: string;
  quantity: number | null;
  uom: string;
  goodsConditionOut: string;
  estimatedCost: number | null;
  remarks: string;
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

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function parentOptions(detail: UnitPanelDetail): SmartSelectOption[] {
  return detail.activities
    .filter((activity) => activity.type === "COUNTDOWN" || activity.type === "PR")
    .map((activity) => ({
      value: `${activity.type}:${activity.id}`,
      label: `${activity.type === "COUNTDOWN" ? "Countdown" : "PR"} - ${activity.title}`,
    }));
}

function makeDraftRow(detail: UnitPanelDetail): WovGridRow {
  const parents = parentOptions(detail);
  const firstParent = parents.length === 1 ? parents[0].value : "";
  return {
    clientId: `wov-draft-${crypto.randomUUID()}`,
    id: null,
    isNew: true,
    wovNumber: "",
    vendorName: "",
    itemName: detail.panel.name,
    status: "OPEN",
    targetDateReturn: today(),
    parentKey: firstParent,
    quantity: 1,
    uom: "pcs",
    goodsConditionOut: "",
    estimatedCost: null,
    remarks: "",
    error: null,
  };
}

function toExistingRows(detail: UnitPanelDetail): WovGridRow[] {
  return detail.activities
    .filter((activity) => activity.type === "WOV")
    .map((activity) => ({
      clientId: `wov-${activity.id}`,
      id: activity.id,
      isNew: false,
      wovNumber: textMetadata(activity, "wovNumber") || activity.title,
      vendorName: textMetadata(activity, "vendorName") || "-",
      itemName: textMetadata(activity, "itemName") || activity.title,
      status: activity.status ?? "-",
      targetDateReturn: textMetadata(activity, "targetDateReturn"),
      parentKey: "",
      quantity: null,
      uom: "",
      goodsConditionOut: "",
      estimatedCost: null,
      remarks: "",
      error: null,
    }));
}

function validateDraft(row: WovGridRow): string | null {
  if (!row.parentKey) return "Parent Countdown atau PR wajib dipilih.";
  if (!row.itemName.trim()) return "Item wajib diisi.";
  if (row.quantity !== null && (!Number.isFinite(row.quantity) || row.quantity <= 0)) return "Qty harus lebih dari 0.";
  if (row.estimatedCost !== null && (!Number.isFinite(row.estimatedCost) || row.estimatedCost < 0)) return "Estimasi biaya tidak valid.";
  return null;
}

function buildPayload(detail: UnitPanelDetail, row: WovGridRow): CreateVendorRequest {
  const [parentType, parentId] = row.parentKey.split(":");
  return {
    carId: detail.unitId,
    coreId: parentType === "COUNTDOWN" ? parentId : null,
    prId: parentType === "PR" ? parentId : null,
    vendorId: null,
    vendorName: row.vendorName.trim() || null,
    picVendor: null,
    itemName: null,
    quantity: null,
    uom: null,
    goodsConditionOut: null,
    targetDateReturn: row.targetDateReturn || null,
    estimatedCost: null,
    remarks: row.remarks.trim() || null,
    items: [{
      itemName: row.itemName.trim(),
      quantity: row.quantity,
      uom: row.uom.trim() || null,
      goodsConditionOut: row.goodsConditionOut.trim() || null,
      estimatedCost: row.estimatedCost,
    }],
  };
}

function ActionRenderer(params: ICellRendererParams<WovGridRow>) {
  const row = params.data;
  if (!row?.isNew) return row?.id ? <a href={`/vendor/${row.id}`} className="text-app-accent-ink hover:underline">Detail</a> : null;
  return row.error ? <span className="text-[12px] text-destructive">{row.error}</span> : <span className="text-[12px] text-muted-foreground">Draft</span>;
}

export function MasterPanelWovGrid({ detail, canCreateVendor, onCreated }: MasterPanelWovGridProps) {
  const parentChoices = useMemo(() => parentOptions(detail), [detail]);
  const [draftRows, setDraftRows] = useState<WovGridRow[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const commandIntents = useRef(new Map<string, CommandIntent>());
  const rows = useMemo(() => [...toExistingRows(detail), ...draftRows], [detail, draftRows]);

  const columnDefs = useMemo<ColDef<WovGridRow>[]>(() => [
    { headerName: "WOV", field: "wovNumber", editable: false, minWidth: 130 },
    {
      headerName: "Parent",
      field: "parentKey",
      editable: ({ data }) => Boolean(data?.isNew) && parentChoices.length > 1,
      cellEditor: SmartSelectCellEditor,
      cellEditorParams: { values: parentChoices },
      cellEditorPopup: true,
      cellEditorPopupPosition: "under",
      valueFormatter: ({ value }) => parentChoices.find((option) => option.value === String(value ?? ""))?.label ?? (parentChoices.length === 0 ? "Tidak ada pilihan" : ""),
      minWidth: 220,
    },
    { headerName: "Rekomendasi vendor (opsional)", field: "vendorName", editable: ({ data }) => Boolean(data?.isNew), minWidth: 170, flex: 1 },
    { headerName: "Item", field: "itemName", editable: ({ data }) => Boolean(data?.isNew), minWidth: 190, flex: 1.2 },
    { headerName: "Qty", field: "quantity", editable: ({ data }) => Boolean(data?.isNew), minWidth: 80, width: 85, valueParser: ({ newValue }) => Number(newValue) },
    { headerName: "UOM", field: "uom", editable: ({ data }) => Boolean(data?.isNew), minWidth: 85, width: 90 },
    { headerName: "Kondisi Keluar", field: "goodsConditionOut", editable: ({ data }) => Boolean(data?.isNew), minWidth: 145 },
    { headerName: "Target Kembali", field: "targetDateReturn", editable: ({ data }) => Boolean(data?.isNew), cellEditor: "agDateStringCellEditor", minWidth: 135 },
    { headerName: "Estimasi Biaya", field: "estimatedCost", editable: ({ data }) => Boolean(data?.isNew), minWidth: 125, valueParser: ({ newValue }) => newValue === "" || newValue === null ? null : Number(newValue) },
    { headerName: "Status", field: "status", editable: false, minWidth: 110 },
    { headerName: "Catatan", field: "remarks", editable: ({ data }) => Boolean(data?.isNew), minWidth: 160, flex: 0.8 },
    { headerName: "Tindakan", field: "error", editable: false, cellRenderer: ActionRenderer, minWidth: 130, pinned: "right" },
  ], [parentChoices]);

  function updateDraft(event: CellValueChangedEvent<WovGridRow>) {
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
      try { result = await createVendor({ ...payload, operationKey, businessEventKey: operationKey }); }
      catch {
        setError("Layanan WOV belum dapat dihubungi. Coba simpan kembali untuk melanjutkan draft yang sama.");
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
          <p className="text-[12px] font-mono uppercase tracking-[0.12em] text-muted-foreground">Vendor WO</p>
          {error ? <p className="mt-1 text-[13px] text-destructive">{error}</p> : null}
        </div>
        <SmsGridDraftActions
          canCreate={canCreateVendor && parentChoices.length > 0}
          hasDrafts={draftRows.length > 0}
          isSaving={isSaving}
          onAdd={() => setDraftRows((current) => [...current, makeDraftRow(detail)])}
          onSave={() => void saveDrafts()}
          onCancel={() => { setDraftRows([]); setError(null); }}
        />
      </div>
      {canCreateVendor && parentChoices.length === 0 ? <p className="text-[13px] text-muted-foreground">WOV membutuhkan parent Countdown atau PR yang sudah terhubung ke Master Panel ini.</p> : null}
      <SmsAgGrid<WovGridRow>
        heightClassName="h-[20rem]"
        rowData={rows}
        columnDefs={columnDefs}
        getRowId={({ data }) => data.clientId}
        singleClickEdit
        onCellValueChanged={updateDraft}
        emptyMessage="Belum ada WOV untuk part ini."
      />
    </div>
  );
}
