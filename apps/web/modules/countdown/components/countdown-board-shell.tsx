"use client";

import type { CountdownBoardRow } from "@smsystem/contracts/countdown";
import type { GridQueryState } from "@smsystem/contracts/grid";
import type { ColDef, GridApi, IDatasource, ICellRendererParams } from "ag-grid-community";
import { fetchCountdownFilterValues,
  createCountdownRecord,
  fetchCountdownDetail,
  deleteCountdownRecord,
  downloadCountdownTemplate,
  downloadCountdownWorkbook,
  fetchCountdownBoard,
  updateCountdownRecord,
  uploadCountdownWorkbook,
} from "@/shared/api/countdown/countdown";
import type { SpreadsheetFilterValues } from "@/shared/datagrid/spreadsheet-filter";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { useDataGridState } from "@/shared/datagrid/use-data-grid-state";
import {
  ActionButton, CompactInput, CompactSelect, FieldLabel, PageHeader,
} from "@/shared/ui/compact";
import { parseHHMMToDecimal } from "@/shared/format/time";
import { CountdownBoardForm, emptyCountdownFormValues, type CountdownFormValues } from "./forms/countdown-board-form";
import { Download, FileText, FileUp, Pencil, Plus, Printer, RefreshCcw, Search, Trash2, Upload, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { formatCountdownImportIssue, formatCountdownStatus } from "../countdown-copy";
import { buildCountdownFilterValuesRequest, buildCountdownGridRequest, COUNTDOWN_BLOCK_SIZE, loadCountdownPrintRows, type CountdownGridSnapshot } from "../countdown-grid";
import { buildCountdownPrintHtml } from "../countdown-print";
import {
  buildCountdownExportParams,
  resolveCountdownEntryMode,
  type CountdownEntryMode,
} from "../countdown-dialog";

const countdownOrigins = [
  ["", "Semua asal"], ["MAIN", "Countdown"], ["ADDITIONAL", "Jobdesc tambahan"], ["WO", "WO"], ["WOV", "WOV (vendor)"],
] as const;

/* ------------------------------------------------------------------ */
/*  Types                                                               */
/* ------------------------------------------------------------------ */

interface ReferenceOption {
  label: string;
  value: string;
  carId?: string | null;
  section?: string | null;
  description?: string | null;
  code?: string | null;
  parentId?: number | null;
  parentName?: string | null;
  parentCode?: string | null;
  divisionId?: number | null;
  divisionName?: string | null;
  divisionParentId?: number | null;
  divisionParentName?: string | null;
  divisionParentCode?: string | null;
}

interface CountdownReferences {
  divisions: ReferenceOption[];
  units: ReferenceOption[];
  panels: ReferenceOption[];
  sections?: ReferenceOption[];
  jobTypes: ReferenceOption[];
  taskCategories?: ReferenceOption[];
}

interface CountdownBoardShellProps {
  rows: CountdownBoardRow[];
  references: CountdownReferences;
  canManage: boolean;
  canCreate?: boolean;
  canUpdate?: boolean;
  canDelete?: boolean;
  canImport?: boolean;
  canExport?: boolean;
  meta: {
    page: number; limit: number; total: number;
    totalPages: number; hasNext: boolean; hasPrev: boolean;
  };
  state: GridQueryState;
}

function normalizeTextInput(value: string): string | null {
  const v = value.trim();
  return v.length > 0 ? v : null;
}

function formatDecimalToHHMM(decimalHours: number): string {
  if (!Number.isFinite(decimalHours)) return "";
  const totalMinutes = Math.round(decimalHours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(2).replace(/\.00$/u, "");
}

/* ------------------------------------------------------------------ */
/*  Grid config                                                         */
/* ------------------------------------------------------------------ */

function buildCountdownColumns(
  canUpdate: boolean,
  canDelete: boolean,
  onEdit: (row: CountdownBoardRow) => void,
  onDelete: (row: CountdownBoardRow) => void,
): ColDef<CountdownBoardRow>[] {
  return [
    {
      headerName: "Unit",
      field: "unitName",
      pinned: "left",
      minWidth: 175,
      flex: 0.8,
      cellRenderer: ({ value, data }: ICellRendererParams<CountdownBoardRow>) => (
        <div className="space-y-0.5">
          <Link
            href={`/countdown/${String(data?.countdownId ?? "")}`}
            className="text-[12px] font-medium text-foreground hover:text-app-accent-ink"
          >
            {String(value ?? "-")}
          </Link>
          <div className="flex items-center gap-1.5">
            <p className="text-[10px] text-foreground/30">{String(data?.carId ?? "-")}</p>
            {data ? (
              <>
                {canUpdate ? <button type="button" onClick={(event) => { event.stopPropagation(); onEdit(data); }} title="Edit Jobdesc" aria-label="Edit Jobdesc" className="text-foreground/35 transition-colors hover:text-app-accent-ink">
                  <Pencil className="h-3 w-3" />
                </button> : null}
                {canDelete ? <button type="button" onClick={(event) => { event.stopPropagation(); onDelete(data); }} title="Hapus Jobdesc" aria-label="Hapus Jobdesc" className="text-foreground/35 transition-colors hover:text-destructive">
                  <Trash2 className="h-3 w-3" />
                </button> : null}
              </>
            ) : null}
          </div>
        </div>
      ),
    },
    { headerName: "Komponen", field: "componentName", minWidth: 140, valueFormatter: ({ value }) => String(value ?? "-") },
    {
      headerName: "Panel",
      field: "panelName",
      minWidth: 160,
      flex: 1,
      cellRenderer: ({ value }: ICellRendererParams<CountdownBoardRow>) => (
        <div className="space-y-0.5">
          <p className="text-[12px] text-foreground">{String(value ?? "-")}</p>
        </div>
      ),
    },
    { headerName: "Divisi", field: "divisionName", minWidth: 120 },
    {
      headerName: "Jobdesc",
      field: "jobTypeName",
      minWidth: 190,
      flex: 1.1,
      valueFormatter: ({ value }) => String(value ?? "-"),
    },
    { headerName: "Grade", field: "requiredGrade", minWidth: 90, valueFormatter: ({ value }) => String(value ?? "-") },
    { headerName: "PIC", field: "picName", minWidth: 140, valueFormatter: ({ data, value }) => String(value ?? data?.picPlan ?? "-") },
    { 
      headerName: "Target Hours",
      field: "targetHoursRevised",
      minWidth: 105,
      valueFormatter: ({ value }) => formatDecimalToHHMM(Number(value)) || "00:00",
      cellClass: "text-right tabular-nums",
      filterParams: { filterOptions: ["equals"], maxNumConditions: 1, trimInput: true, debounceMs: 300 },
    },
    { 
      headerName: "Aktual",
      field: "totalActualHours",
      minWidth: 92,
      valueFormatter: ({ value }) => formatDecimalToHHMM(Number(value)) || "00:00",
      cellClass: "text-right tabular-nums",
      filterParams: { filterOptions: ["equals"], maxNumConditions: 1, trimInput: true, debounceMs: 300 },
    },
    { 
      headerName: "Sisa",
      field: "remainingHours",
      minWidth: 92,
      valueFormatter: ({ value }) => formatDecimalToHHMM(Number(value)) || "00:00",
      cellClass: "text-right tabular-nums",
      filterParams: { filterOptions: ["equals"], maxNumConditions: 1, trimInput: true, debounceMs: 300 },
    },
    { headerName: "Progress", field: "actualProgressPercent", minWidth: 95, valueFormatter: ({ value }) => `${formatNumber(Number(value ?? 0))}%`, cellClass: "text-right", filter: "agNumberColumnFilter", filterParams: { filterOptions: ["equals", "greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual"], maxNumConditions: 1, debounceMs: 300 } },
    { headerName: "Mulai", field: "startDate", minWidth: 105 },
    {
      headerName: "Deadline",
      field: "deadlineDate",
      minWidth: 130,
      cellRenderer: ({ value, data }: ICellRendererParams<CountdownBoardRow>) => (
        <div className="space-y-0.5">
          <p className="text-[12px] text-foreground">{String(value ?? "-")}</p>
          {data?.isOverdue ? (
            <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-destructive">Terlambat</p>
          ) : null}
        </div>
      ),
    },
    {
      headerName: "Status",
      field: "status",
      minWidth: 105,
      valueFormatter: ({ value }) => formatCountdownStatus(String(value ?? "")),
    },
  ];
}

/* ------------------------------------------------------------------ */
/*  Main export                                                         */
/* ------------------------------------------------------------------ */

export function CountdownBoardShell({ rows, references, canCreate = false, canUpdate = false, canDelete = false, canImport = false, canExport = false, meta, state }: CountdownBoardShellProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const gridState = useDataGridState(state);
  const [searchInput, setSearchInput] = useState(state.search);
  useEffect(() => setSearchInput(state.search), [state.search]);
  const sweetAlert = useSweetAlert();
  const [isUploading, setIsUploading] = useState(false);
  const [entryMode, setEntryMode] = useState<CountdownEntryMode>("manual");
  const [uploadUnitId, setUploadUnitId] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<{
    inserted: number; updated: number; rejected: number;
    issues: Array<{ rowNumber: number; field: string; message: string; value: string | null }>;
  } | null>(null);
  const [editorMode, setEditorMode] = useState<"create" | "edit" | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportUnitId, setExportUnitId] = useState("");
  const [exportDivisionId, setExportDivisionId] = useState("");
  const [exportStatus, setExportStatus] = useState("");
  const [exportOrigin, setExportOrigin] = useState("");
  const [initialFormValues, setInitialFormValues] = useState<CountdownFormValues | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [gridApi, setGridApi] = useState<GridApi<CountdownBoardRow> | null>(null);
  const [columnState, setColumnState] = useState<CountdownGridSnapshot>({ filterModel: {}, sortModel: [] });
  const [lazyTotal, setLazyTotal] = useState(meta.total);
  const [loadError, setLoadError] = useState<string | null>(null);
  const saveInFlightRef = useRef(false);
  const useLazyLoading = Boolean(state.search || state.filters.length || Object.keys(columnState.filterModel).length);
  useEffect(() => setLazyTotal(meta.total), [meta.total, state]);

  const datasource = useMemo<IDatasource>(() => {
    const lifecycle = { destroyed: false, latestSignature: "" };
    return {
      async getRows(params) {
        if (lifecycle.destroyed || params.api.isDestroyed()) return;
        const signature = JSON.stringify([params.filterModel, params.sortModel]);
        lifecycle.latestSignature = signature;
        params.api.setGridOption("activeOverlay", undefined);
        try {
          const page = Math.floor(params.startRow / COUNTDOWN_BLOCK_SIZE) + 1;
          const { payload } = await fetchCountdownBoard("", buildCountdownGridRequest(state, { filterModel: params.filterModel, sortModel: params.sortModel }, page));
          if (lifecycle.destroyed || params.api.isDestroyed() || signature !== lifecycle.latestSignature) return;
          if (!payload) throw new Error("Countdown belum bisa dimuat. Klik Muat Ulang untuk mencoba lagi.");
          setLoadError(null); setLazyTotal(payload.meta.total);
          params.successCallback(payload.data, payload.meta.total);
          if (!params.api.isDestroyed()) params.api.setGridOption("activeOverlay", payload.meta.total === 0 ? "agNoRowsOverlay" : undefined);
        } catch (error) {
          if (lifecycle.destroyed || params.api.isDestroyed() || signature !== lifecycle.latestSignature) return;
          setLoadError(error instanceof Error ? error.message : "Countdown belum bisa dimuat.");
          params.failCallback();
        }
      },
      destroy() { lifecycle.destroyed = true; },
    };
  }, [state, useLazyLoading]);

  const getFilterValues = useCallback<SpreadsheetFilterValues>(async ({ field, search, signal }) => {
    const filterModel = { ...(gridApi && !gridApi.isDestroyed() ? gridApi.getFilterModel() : columnState.filterModel) };
    const result = await fetchCountdownFilterValues(buildCountdownFilterValuesRequest(state, { filterModel, sortModel: [] }, field), field, search, signal);
    return { ...result, values: result.values.map(option => ({ ...option, label: option.value === "" ? "(Kosong)"
      : ["targetHoursRevised", "totalActualHours", "remainingHours"].includes(field) ? formatDecimalToHHMM(Number(option.value)) || "00:00"
      : field === "actualProgressPercent" ? `${formatNumber(Number(option.value))}%` : field === "status" ? formatCountdownStatus(option.value) : option.label })) };
  }, [state, gridApi, columnState.filterModel]);

  function rememberGridState(api: GridApi<CountdownBoardRow>) {
    const next = { filterModel: api.getFilterModel(), sortModel: api.getState().sort?.sortModel ?? [] };
    setColumnState((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
  }

  const activeUnitFilter = state.filters?.find((f) => f.field === "unitId");
  const activeDivisionFilter = state.filters?.find((f) => f.field === "divisionId");

  const activeUnitId = activeUnitFilter?.value as string | undefined;
  const activeDivisionId = activeDivisionFilter?.value as string | undefined;

  // Resolve label untuk display di UI
  const activeUnitLabel = references.units.find((u) => u.value === activeUnitId)?.label ?? null;
  const activeDivisionLabel = references.divisions.find((d) => d.value === activeDivisionId)?.label ?? null;

  useEffect(() => {
    if (!message) {
      return;
    }

    sweetAlert.notifySuccess("Berhasil", message);
    setMessage(null);
  }, [message, sweetAlert]);

  useEffect(() => {
    if (!error) {
      return;
    }

    sweetAlert.notifyError("Tindakan gagal", error);
    setError(null);
  }, [error, sweetAlert]);

  function openCreateCountdown(mode: CountdownEntryMode = "manual") {
    setError(null); setMessage(null); setImportResult(null);
    setEntryMode(mode); setUploadUnitId(activeUnitId ?? "");
    setSelectedFile(null); setEditorMode("create");
    setInitialFormValues({ ...emptyCountdownFormValues, carId: activeUnitId ?? "" });
  }

  async function openEditCountdown(row: CountdownBoardRow) {
    const result = await fetchCountdownDetail("", row.countdownId);
    if (!result.payload?.success) { setError("Detail Countdown belum dapat dimuat. Coba lagi."); return; }
    const detail = result.payload.data.countdown;
    row = detail;
    setError(null); setMessage(null); setImportResult(null);
    setEntryMode("manual"); setEditorMode("edit"); setInitialFormValues({
      countdownId: row.countdownId,
      carId: row.carId,
      divisionId: row.divisionId ? String(row.divisionId) : "",
      panelId: row.panelId ? String(row.panelId) : "",
      taskCategory: row.taskCategory,
      sectionName: row.sectionName ?? "",
      workDescription: detail.workDescription ?? "",
      workSteps: (detail.workSteps ?? []).slice().sort((a, b) => a.position - b.position).map(step => ({ instruction: step.instruction })),
      jobTypeId: row.jobTypeId ?? "",
      targetHoursInitial: Number.isFinite(row.targetHoursInitial) ? formatDecimalToHHMM(row.targetHoursInitial) : "",
      startDate: row.startDate ?? "",
      deadlineDate: row.deadlineDate ?? "",
      prerequisiteCoreId: row.prerequisiteCoreId ?? "",
      refWoId: row.refWoId ?? "",
      temuanAwal: row.temuanAwal ?? "",
      keterangan: row.keterangan ?? "",
      status: row.status ?? "PLAN",
    });
  }

  function closeEditor() { setEditorMode(null); setInitialFormValues(null); setSelectedFile(null); }

  async function submitImport() {
    if (!selectedFile) { setError("Pilih file Excel terlebih dahulu."); return; }
    if (!uploadUnitId) { setError("Unit wajib dipilih sebelum mengunggah."); return; }
    setError(null); setMessage(null); setImportResult(null);
    setIsUploading(true);
    try {
      const result = await uploadCountdownWorkbook(selectedFile, { unitId: uploadUnitId });
      if (!result.success) { setError(result.message); return; }
      setImportResult(result.result);
      setMessage(`Impor selesai. ${result.result.inserted} data ditambahkan, ${result.result.rejected} data ditolak.`);
      setSelectedFile(null);
      router.refresh();
    } finally { setIsUploading(false); }
  }

  async function handleTemplateDownload() {
    if (!uploadUnitId) {
      setError("Pilih unit terlebih dahulu sebelum mengunduh templat.");
      return;
    }
    setError(null); setMessage(null);
    const result = await downloadCountdownTemplate({ unitId: uploadUnitId });
    if (!result.success) { setError(result.message); return; }
    const unitLabel = references.units.find((unit) => unit.value === uploadUnitId)?.label ?? uploadUnitId;
    setMessage(`Templat countdown untuk unit “${unitLabel}” berhasil diunduh.`);
  }

  async function handleCountdownDownload() {
    const params = buildCountdownExportParams(exportUnitId, exportDivisionId, exportStatus, exportOrigin);
    if (!params) {
      setError("Pilih unit terlebih dahulu sebelum mengunduh countdown.");
      return;
    }
    setError(null); setMessage(null);

    const result = await downloadCountdownWorkbook(params);

    if (!result.success) { setError(result.message); return; }

    const unitLabel = references.units.find((unit) => unit.value === exportUnitId)?.label ?? exportUnitId;
    const divisionLabel = references.divisions.find((division) => division.value === exportDivisionId)?.label;
    const filterDescription = divisionLabel ? `divisi “${divisionLabel}”` : "semua divisi";
    setMessage(`Countdown unit ${unitLabel} berhasil diunduh untuk ${filterDescription}.`);
    setExportOpen(false);
  }

  async function handleSaveCountdown(data: CountdownFormValues) {
    if (saveInFlightRef.current) {
      return;
    }

    const payload = {
      carId: data.carId.trim(),
      divisionId: Number(data.divisionId),
      panelId: normalizeTextInput(data.panelId ?? "") ? Number(data.panelId) : null,
      taskCategory: data.taskCategory,
      sectionName: references.panels.find(panel => panel.value === data.panelId)?.section ?? null,
      workDescription: data.workDescription?.trim() ?? "",
      workSteps: data.workSteps,
      jobTypeId: normalizeTextInput(data.jobTypeId ?? ""),
      targetHoursInitial: parseHHMMToDecimal(data.targetHoursInitial),
      startDate: normalizeTextInput(data.startDate ?? ""),
      deadlineDate: data.deadlineDate.trim(),
      prerequisiteCoreId: normalizeTextInput(data.prerequisiteCoreId ?? ""),
      refWoId: normalizeTextInput(data.refWoId ?? ""),
      temuanAwal: normalizeTextInput(data.temuanAwal ?? ""),
      keterangan: normalizeTextInput(data.keterangan ?? ""),
      status: data.status,
    };

    if (!payload.carId || !Number.isFinite(payload.divisionId) || payload.divisionId <= 0) {
      setError("Unit dan divisi wajib diisi."); return;
    }
    if (!payload.jobTypeId) { setError("Jobdesc wajib dipilih dari master jobdesc."); return; }
    if (!Number.isFinite(payload.targetHoursInitial) || payload.targetHoursInitial < 0) {
      setError("Target jam awal tidak valid."); return;
    }
    if (!payload.deadlineDate) { setError("Tanggal deadline wajib diisi."); return; }

    saveInFlightRef.current = true;
    setIsSaving(true); setError(null); setMessage(null); setImportResult(null);
    try {
      if (editorMode === "edit" && data.countdownId) {
        const result = await updateCountdownRecord(data.countdownId, payload);
        if (!result.success) { setError(result.message); return; }
        setMessage("Countdown berhasil diperbarui.");
        closeEditor(); router.refresh(); return;
      }
      const result = await createCountdownRecord(payload);
      if (!result.success) { setError(result.message); return; }
      setMessage("Countdown berhasil dibuat.");
      closeEditor();
      router.refresh();
    } catch { setError("Form countdown tidak valid."); }
    finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  }

  async function handleDeleteCountdown(row: CountdownBoardRow) {
    const shouldDelete = await sweetAlert.confirm({
      title: "Hapus countdown?",
      description: `${row.unitName} akan dihapus dari daftar countdown aktif.`,
      tone: "warning",
      confirmLabel: "Hapus Countdown",
    });
    if (!shouldDelete) return;
    setError(null); setMessage(null); setImportResult(null);
    const result = await deleteCountdownRecord(String(row.countdownId));
    if (!result.success) { setError(result.message); return; }
    if (initialFormValues?.countdownId === row.countdownId) closeEditor();
    setMessage("Countdown berhasil dihapus.");
    router.refresh();
  }

  const columns = buildCountdownColumns(canUpdate, canDelete, openEditCountdown, handleDeleteCountdown)
    .filter((column) => !activeUnitId || column.field !== "unitName");
  function pageHref(page: number) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("page", String(page));
    params.set("limit", String(meta.limit));
    return `${pathname}?${params.toString()}`;
  }

  async function openReportPrint() {
    if (!gridApi || gridApi.isDestroyed() || isPrinting) return;
    const snapshot = structuredClone({ filterModel: gridApi.getFilterModel(), sortModel: gridApi.getState().sort?.sortModel ?? [] });
    setIsPrinting(true);
    try {
      const printRows = await loadCountdownPrintRows(state, snapshot);
      if (!printRows.length) throw new Error("Tidak ada countdown sesuai filter untuk dicetak.");
      const iframe = document.createElement("iframe");
      iframe.title = "Cetak countdown";
      iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
      iframe.onload = () => {
        try {
          const target = iframe.contentWindow;
          if (!target) throw new Error("Halaman cetak belum tersedia.");
          target.onafterprint = () => iframe.remove();
          target.focus(); target.print();
        } catch { iframe.remove(); setError("Halaman cetak belum bisa dibuka. Coba lagi."); }
      };
      iframe.srcdoc = buildCountdownPrintHtml(printRows, { unit: activeUnitLabel ?? "", division: activeDivisionLabel ?? "", search: state.search });
      document.body.appendChild(iframe);
    } catch (error) { setError(error instanceof Error ? error.message : "Data cetak belum bisa dimuat."); }
    finally { setIsPrinting(false); }
  }

  return (
    <div className="space-y-3" aria-busy={gridState.isPending}>
      {/* ── Header ── */}
      <PageHeader
        eyebrow="Countdown"
        title="Daftar Countdown"
        actions={
          <>
            <Link href={`/countdown/revisions?${new URLSearchParams({ ...(activeUnitId ? { unitId: activeUnitId } : {}), ...(activeDivisionId ? { divisionId: activeDivisionId } : {}) })}`} className="inline-flex min-h-8 items-center border border-border px-2.5 text-xs text-foreground hover:bg-muted">Pengajuan & persetujuan</Link>
            {canCreate ? (
              <>
                <ActionButton variant="success" onClick={() => openCreateCountdown()}>
                  <Plus className="h-3 w-3" />Tambah Jobdesc
                </ActionButton>
              </>
            ) : null}

            {canImport ? <ActionButton onClick={() => openCreateCountdown("upload")}><Upload className="h-3 w-3" />Impor</ActionButton> : null}
            {canExport ? <ActionButton
              onClick={() => {
                setExportUnitId(activeUnitId ?? "");
                setExportDivisionId(activeDivisionId ?? "");
                setExportStatus(String(state.filters?.find((filter) => filter.field === "status")?.value ?? ""));
                setExportOrigin(String(state.filters.find((filter) => filter.field === "taskCategory")?.value ?? ""));
                setExportOpen(true);
              }}
            >
              <Download className="h-3 w-3" />Unduh
            </ActionButton> : null}

            {canExport ? <ActionButton disabled={!gridApi || isPrinting || gridState.isPending} onClick={() => void openReportPrint()}>
              <Printer className="h-3 w-3" />{isPrinting ? "Menyiapkan..." : "Cetak"}
            </ActionButton> : null}

            <ActionButton onClick={() => { setLoadError(null); if (useLazyLoading) gridApi?.purgeInfiniteCache(); else router.refresh(); }}>
              <RefreshCcw className="h-3 w-3" />Muat Ulang
            </ActionButton>
          </>
        }
      />

      {sweetAlert.alertElement}

      {editorMode && (editorMode === "create" ? canCreate || canImport : canUpdate) ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-2 backdrop-blur-[1px] sm:p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="countdown-entry-title" className="flex max-h-[calc(100svh-1rem)] w-full max-w-5xl flex-col overflow-hidden border border-border bg-card shadow-2xl sm:max-h-[calc(100svh-2rem)]">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
              <div className="flex items-center gap-2">
                <Pencil className="h-3.5 w-3.5 text-success" />
                <p id="countdown-entry-title" className="text-sm font-semibold text-foreground">
                  {editorMode === "edit" ? "Edit Jobdesc" : "Tambah Jobdesc"}
                </p>
              </div>
              <ActionButton onClick={closeEditor}><X className="h-3 w-3" />Tutup</ActionButton>
            </div>
            {editorMode === "create" && canCreate && canImport ? (
              <div className="flex shrink-0 gap-1 border-b border-border bg-background px-4 py-2 sm:px-5">
                {(["manual", "upload"] as const).map((mode) => (
                  <ActionButton
                    key={mode}
                    variant={entryMode === mode ? "primary" : undefined}
                    aria-pressed={entryMode === mode}
                    onClick={() => { setEntryMode(mode); setImportResult(null); }}
                  >
                    {mode === "manual" ? <Pencil className="h-3 w-3" /> : <FileUp className="h-3 w-3" />}
                    {mode === "manual" ? "Manual" : "Unggah Excel"}
                  </ActionButton>
                ))}
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
            {editorMode === "edit" || canCreate && resolveCountdownEntryMode(editorMode, entryMode) === "manual" ? (
              <CountdownBoardForm
                initialValues={initialFormValues}
                editorMode={editorMode}
                references={references}
                isSaving={isSaving}
                onCancel={closeEditor}
                onSubmit={(data) => {
                  void handleSaveCountdown(data);
                }}
              />
            ) : (
              <div className="mx-auto max-w-xl space-y-4">
                <div>
                  <FieldLabel required>Unit</FieldLabel>
                  <CompactSelect value={uploadUnitId} onChange={(event) => setUploadUnitId(event.target.value)}>
                    <option value="">Pilih unit</option>
                    {references.units.map((unit) => <option key={unit.value} value={unit.value}>{unit.label}</option>)}
                  </CompactSelect>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border border-border bg-background px-3 py-2">
                  <p className="text-[11px] text-muted-foreground">Gunakan templat agar kolom Excel sesuai.</p>
                  <ActionButton disabled={!uploadUnitId} onClick={() => void handleTemplateDownload()}>
                    <FileText className="h-3 w-3" />Unduh Templat
                  </ActionButton>
                </div>
                <input
                  type="file"
                  accept=".xlsx"
                  disabled={!uploadUnitId}
                  onChange={(event) => setSelectedFile(event.target.files?.[0] ?? null)}
                  className="block w-full border border-border bg-background p-2 text-[11px] text-muted-foreground disabled:cursor-not-allowed disabled:opacity-40 file:mr-2 file:border-0 file:bg-primary/10 file:px-2 file:py-1 file:text-[10px] file:uppercase file:tracking-wider file:text-app-accent-ink"
                />
                {importResult ? (
                  <div className="border border-border bg-background px-3 py-2 text-[11px] text-muted-foreground">
                    <p>Ditambahkan: {importResult.inserted}. Diperbarui: {importResult.updated}. Ditolak: {importResult.rejected}.</p>
                    {importResult.issues.length > 0 ? (
                      <div className="mt-2 space-y-1 text-destructive/80">
                        {importResult.issues.map((issue) => {
                          const [field, issueMessage] = formatCountdownImportIssue(issue.field, issue.message);
                          return <p key={`${issue.rowNumber}-${issue.field}`}>Baris {issue.rowNumber}. Kolom {field}. {issueMessage}</p>;
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <div className="flex justify-end border-t border-border pt-3">
                  <ActionButton variant="primary" disabled={isUploading || !uploadUnitId || !selectedFile} onClick={() => void submitImport()}>
                    <Upload className="h-3 w-3" />{isUploading ? "Mengunggah…" : "Unggah"}
                  </ActionButton>
                </div>
              </div>
            )}
            </div>
          </div>
        </div>
      ) : null}

      {exportOpen ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]">
          <div role="dialog" aria-modal="true" aria-labelledby="countdown-export-title" className="flex max-h-[calc(100svh-2rem)] w-full max-w-lg flex-col overflow-hidden border border-border bg-card shadow-2xl">
            <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
              <p id="countdown-export-title" className="text-sm font-semibold text-foreground">Unduh Countdown</p>
              <ActionButton onClick={() => setExportOpen(false)}><X className="h-3 w-3" />Tutup</ActionButton>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              <div><FieldLabel required>Unit</FieldLabel><CompactSelect value={exportUnitId} onChange={(event) => setExportUnitId(event.target.value)}><option value="">Pilih unit</option>{references.units.map((unit) => <option key={unit.value} value={unit.value}>{unit.label}</option>)}</CompactSelect></div>
              <div><FieldLabel>Divisi</FieldLabel><CompactSelect value={exportDivisionId} onChange={(event) => setExportDivisionId(event.target.value)}><option value="">Semua divisi</option>{references.divisions.map((division) => <option key={division.value} value={division.value}>{division.label}</option>)}</CompactSelect></div>
              <div><FieldLabel>Status</FieldLabel><CompactSelect value={exportStatus} onChange={(event) => setExportStatus(event.target.value)}><option value="">Semua status</option>{["PLAN", "PROSES", "QC_READY", "DONE"].map((status) => <option key={status} value={status}>{formatCountdownStatus(status)}</option>)}</CompactSelect></div>
              <div><FieldLabel>Asal pekerjaan</FieldLabel><CompactSelect value={exportOrigin} onChange={(event) => setExportOrigin(event.target.value)}>{countdownOrigins.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</CompactSelect></div>
            </div>
            <div className="flex shrink-0 justify-end border-t border-border px-4 py-3">
              <ActionButton variant="primary" disabled={!exportUnitId} onClick={() => void handleCountdownDownload()}><Download className="h-3 w-3" />Unduh</ActionButton>
            </div>
          </div>
        </div>
      ) : null}

      <section className="border border-border bg-card">
        <form
          role="search"
          aria-label="Pencarian countdown"
          className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3"
          onSubmit={(event) => { event.preventDefault(); gridState.setSearch(searchInput.trim()); }}
        >
          <label htmlFor="countdown-origin" className="text-xs text-muted-foreground">Asal</label>
          <CompactSelect
            id="countdown-origin"
            value={String(state.filters.find((filter) => filter.field === "taskCategory")?.value ?? "")}
            onChange={(event) => gridState.setFilter("taskCategory", event.target.value)}
            disabled={gridState.isPending}
            className="w-auto min-w-40"
          >
            {countdownOrigins.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </CompactSelect>
          <label htmlFor="countdown-search" className="sr-only">Cari semua data countdown</label>
          <CompactInput
            id="countdown-search"
            type="search"
            name="search"
            maxLength={100}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder={activeUnitId ? "Cari komponen, panel/part, jobdesc, divisi, PIC..." : "Cari unit, komponen, panel/part, jobdesc, PIC..."}
            className="min-w-0 flex-1 basis-64"
          />
          <ActionButton type="submit" disabled={gridState.isPending}>
            <Search className="h-3.5 w-3.5" aria-hidden="true" />Cari
          </ActionButton>
          {searchInput || state.search ? (
            <ActionButton
              disabled={gridState.isPending}
              title="Hapus pencarian"
              onClick={() => { setSearchInput(""); gridState.setSearch(""); }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">Hapus pencarian</span>
            </ActionButton>
          ) : null}
        </form>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <p className="text-[12px] font-mono uppercase tracking-[0.14em] text-muted-foreground">Daftar Countdown</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {useLazyLoading ? `${lazyTotal} data · Gulir untuk memuat berikutnya` : `${meta.total} data · halaman ${meta.page}/${meta.totalPages}`}
            </p>
          </div>
          <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <Link
              aria-disabled={useLazyLoading || !meta.hasPrev}
              href={!useLazyLoading && meta.hasPrev ? pageHref(meta.page - 1) : "#"}
              onClick={(event) => { if (useLazyLoading || !meta.hasPrev) event.preventDefault(); }}
              tabIndex={useLazyLoading || !meta.hasPrev ? -1 : undefined}
              className={`border border-border px-2 py-1 ${!useLazyLoading && meta.hasPrev ? "hover:text-foreground" : "pointer-events-none opacity-40"}`}
            >
              Prev
            </Link>
            <Link
              aria-disabled={useLazyLoading || !meta.hasNext}
              href={!useLazyLoading && meta.hasNext ? pageHref(meta.page + 1) : "#"}
              onClick={(event) => { if (useLazyLoading || !meta.hasNext) event.preventDefault(); }}
              tabIndex={useLazyLoading || !meta.hasNext ? -1 : undefined}
              className={`border border-border px-2 py-1 ${!useLazyLoading && meta.hasNext ? "hover:text-foreground" : "pointer-events-none opacity-40"}`}
            >
              Next
            </Link>
          </div>
        </div>
        {loadError ? <p role="alert" className="border-b border-border px-4 py-2 text-sm text-destructive">{loadError}</p> : null}
        <SmsAgGrid<CountdownBoardRow>
          key={useLazyLoading ? "lazy" : "paged"}
          heightClassName="h-[calc(100vh-310px)] min-h-[28rem]"
          className="[&_.ag-row]:cursor-pointer"
          {...(useLazyLoading ? { rowModelType: "infinite" as const, datasource, cacheBlockSize: COUNTDOWN_BLOCK_SIZE, maxBlocksInCache: 5, maxConcurrentDatasourceRequests: 1 } : { rowData: rows })}
          columnDefs={columns}
          getFilterValues={getFilterValues}
          defaultColDef={{ filter: "agTextColumnFilter", floatingFilter: true, filterParams: { filterOptions: ["contains"], maxNumConditions: 1, trimInput: true, debounceMs: 300 } }}
          initialState={{ filter: { filterModel: columnState.filterModel }, sort: { sortModel: columnState.sortModel } }}
          suppressMultiSort
          onGridReady={({ api }) => setGridApi(api)}
          onFilterChanged={({ api }) => rememberGridState(api)}
          onSortChanged={({ api }) => rememberGridState(api)}
          getRowId={(params) => params.data.countdownId}
          onRowClicked={({ data }) => {
            if (data) router.push(`/countdown/${encodeURIComponent(data.countdownId)}`);
          }}
          emptyMessage="Belum ada countdown yang sesuai pencarian saat ini."
        />
      </section>
    </div>
  );
}
