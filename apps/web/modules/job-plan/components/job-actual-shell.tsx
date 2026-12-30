"use client";

import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import type { JobPlanMode, JobPlanRecord } from "@smsystem/contracts/job-plan";
import type { QcInspectionRecord } from "@smsystem/contracts/qc";
import type { MonitoringHistoryEntry } from "@smsystem/contracts/monitoring";
import type { ColDef, GridApi, ICellRendererParams, RowSelectionOptions } from "ag-grid-community";
import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { Check, ChevronDown, ClipboardCheck, Download, MoreVertical, Pencil, Printer } from "lucide-react";
import {
  createJobPlanCommandId,
  fetchJobPlanRuntimeList,
  manualExecuteJobPlan,
  monitorJobPlan,
} from "@/shared/api/job-plan/job-plan-runtime";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { readableCellTextStyle } from "@/shared/datagrid/cell-text-style";
import { DataGridStatusBadge } from "@/shared/datagrid/status-badge";
import { fetchQcDetail, passQc, rejectQc } from "@/shared/api/qc/qc";
import { fetchJobActualRows } from "@/shared/api/job-plan/job-plan";
import { fetchMonitoringHistory } from "@/shared/api/monitoring/history";
import { submitActualRecap } from "@/shared/api/monitoring/recap";
import { notifyWorkHoursChanged } from "@/shared/api/monitoring/work-hours";
import { ActionButton, CompactDateInput, PageHeader } from "@/shared/ui/compact";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { normalizeSmsDurationText, normalizeSmsTimeText } from "@/shared/datagrid/parsers";
import { buildJobActualPrintHtml, collectJobPlanGridReport, downloadJobPlanReport } from "../job-plan-report";
import { buildReplanJobPlanHref, canReplanJob } from "../job-plan-replan";
import { canRecapActual } from "../job-actual-recap";
import { JobPlanListFilters } from "./job-plan-list-filters";
import {
  applyClockTimeToDraftValue,
  buildMonitoringClockPayload,
  canEditMonitoringClock,
  canOpenMonitoringReview,
  createMonitoringClockDraft,
  formatActualClockDisplay,
  getClockTimeFromDraftValue,
  hasMonitoringClockChanged,
  monitoringClockSummary,
  validateMonitoringClockDraft,
  type MonitoringClockDraft,
} from "../job-plan-monitoring-time";
import {
  buildManualExecutionJobPlanRuntimePayload,
  createManualExecutionDraft,
  manualExecutionDraftActualMinutes,
  liveJobPlanActualMinutes,
  liveJobPlanUnverifiedMinutes,
  matchesJobPlanListFilters,
  jobPlanRequestKind,
  jobActualQcStatus as qcStatus,
  jobActualWorkStatus as actualWorkStatus,
  jobActualWorkLabel as actualWorkLabel,
  minutesToDuration,
  toJobPlanRuntimeDisplayRows,
  compareJobPlanRows,
  canPerformJobPlanAction,
  toLocalDateValue,
  timeFromDateTime,
  validateManualExecutionDraft,
  type JobPlanCountdownOption,
  type JobPlanEmployeeOption,
  type JobPlanRuntimeDisplayRow,
  type JobPlanRuntimeManualExecutionDraft,
  type JobPlanRequestKind,
} from "../job-plan-planner";

interface JobActualShellProps {
  userId: string;
  canInput: boolean;
  canEditActual?: boolean;
  canRecap?: boolean;
  canMonitor: boolean;
  canValidate: boolean;
  canRequestJobdesc?: boolean;
  canCreatePlan?: boolean;
  initialDate: string | null;
  countdowns: JobPlanCountdownOption[];
  employees: JobPlanEmployeeOption[];
  actualRows: JobPlanRecord[];
}

type ActualProgressStatus = JobPlanRuntimeManualExecutionDraft["status"];
type ReviewAction = "monitor" | "qc";
type QcResultDraft = "lolos" | "tidak_lolos";

interface JobActualReviewDraft {
  action: ReviewAction;
  commandId: string;
  planId: string;
  coreId: string;
  expectedVersion: number;
  unitName: string;
  panelName: string;
  jobDescription: string;
  verifiedMinutes: number;
  actualTimeSummary: string;
  canEditClock: boolean;
  editingClock: boolean;
  editingClockDate: boolean;
  clockDraft: MonitoringClockDraft;
  status: ActualProgressStatus;
  canChangeStatus: boolean;
  progressText: string;
  noteText: string;
  qcResult: QcResultDraft;
  qcDurationMinutesText: string;
  qcPhotoBeforeUrl: string;
  qcEvidencePhotoUrl: string;
  reworkDate: string;
  reworkAssignedUser: string;
  reworkDailyHours: string;
  reworkStartTime: string;
  reworkFinishTime: string;
  reworkDescription: string;
  reworkIsOvertime: boolean;
  reworkIsPriority: boolean;
  error: string | null;
}

interface JobActualMonitoringDetail {
  row: JobPlanRuntimeDisplayRow;
  history: MonitoringHistoryEntry[];
  loading: boolean;
  error: string | null;
}

const progressStatusLabels: Record<ActualProgressStatus, string> = {
  pending: "Pending",
  on_progress: "On Progress",
  done: "Selesai",
};

function monitoringStatus(row: JobPlanRuntimeDisplayRow, hasHistory = false) {
  if (hasHistory || row.hasMonitoring === true || row.monitoringHistory.length > 0) return "Sudah monitoring";
  if (row.persistedWorkMinutes > 0 || row.unverifiedWorkMinutes > 0 || row.accumulatedWorkMinutes > 0) return "Lihat monitoring";
  return "Belum ada aktual";
}

function actualProgressText(row: JobPlanRuntimeDisplayRow, actual?: JobPlanRecord) {
  const progress = row.progressPercent ?? actual?.actualProgressPercent ?? actual?.actualValidationProgress ?? row.monitoringHistory.at(-1)?.progress;
  if (progress != null) return `${progress}%`;
  return "-";
}

function actualProgressValue(row: JobPlanRuntimeDisplayRow, actual?: JobPlanRecord) {
  const progress = row.progressPercent ?? actual?.actualProgressPercent ?? actual?.actualValidationProgress;
  if (progress != null) return Number(progress);
  if (row.monitoringHistory.length > 0) return row.monitoringHistory.at(-1)?.progress ?? 0;
  return row.persistedWorkMinutes > 0 ? 100 : 0;
}

function uniqueByValue(options: Array<{ value: string; label: string }>) {
  const seen = new Set<string>();
  return options.filter((option) => {
    if (!option.value || seen.has(option.value)) return false;
    seen.add(option.value);
    return true;
  }).sort((left, right) => left.label.localeCompare(right.label));
}

function timeOnly(value: string | null | undefined) {
  return formatActualClockDisplay(value) || "-";
}

function timeFromDate(value: Date) {
  return `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
}

function actualTimeText(row: JobPlanRuntimeDisplayRow | undefined, actual: JobPlanRecord | undefined, kind: "start" | "finish") {
  const runtimeValue = kind === "start" ? row?.actualStartAt ?? row?.activeSegmentStartedAt : row?.actualFinishAt;
  const legacyValue = kind === "start" ? actual?.actualStartTime : actual?.actualFinishTime;
  const value = runtimeValue ?? legacyValue ?? "";
  return formatActualClockDisplay(value) || "-";
}

function setDateTimeClock(value: string, clock: string) {
  const date = value.includes("T") ? value.split("T")[0] : toLocalDateValue();
  return `${date}T${clock}`;
}

function normalizeDateTimeClock(value: string, label: string) {
  const normalized = normalizeSmsTimeText(timeFromDateTime(value), label);
  if (!normalized.value) return null;
  return setDateTimeClock(value, normalized.value);
}

function normalizeActualDraftTimes(draft: JobPlanRuntimeManualExecutionDraft): JobPlanRuntimeManualExecutionDraft {
  const actualStart = normalizeDateTimeClock(draft.actualStart, "Jam mulai aktual") ?? draft.actualStart;
  const actualFinish = normalizeDateTimeClock(draft.actualFinish, "Jam selesai") ?? draft.actualFinish;
  const breakText = normalizeSmsDurationText(draft.breakMinutesText.trim() || "00:00", "Jam istirahat").value ?? draft.breakMinutesText;
  return {
    ...draft,
    actualStart,
    actualFinish,
    breakMinutesText: breakText,
  };
}

function localDateTime(value: string) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}T${timeFromDate(date)}`;
}

function createActualCorrectionDraft(row: JobPlanRuntimeDisplayRow): JobPlanRuntimeManualExecutionDraft {
  return {
    ...createManualExecutionDraft(row),
    correctActual: true,
    commandId: createJobPlanCommandId("web-actual-correction"),
    actualStart: row.actualStartAt ? localDateTime(row.actualStartAt) : "",
    actualFinish: row.actualFinishAt ? localDateTime(row.actualFinishAt) : "",
    status: row.executionStatus === "done" ? "done" : row.executionStatus === "cancel" ? "pending" : "on_progress",
    progressText: String(row.progressPercent ?? 0),
    noteText: "",
  };
}

function createActualDraft(row: JobPlanRuntimeDisplayRow): JobPlanRuntimeManualExecutionDraft {
  return {
    ...createManualExecutionDraft(row),
    actualStart: `${row.taskDate}T${row.startTime}`,
    actualFinish: `${row.taskDate}T${row.finishTime}`,
  };
}

function createReviewDraft(action: ReviewAction, row: JobPlanRuntimeDisplayRow, actual?: JobPlanRecord, canMonitor = false): JobActualReviewDraft {
  const progress = row.progressPercent ?? actual?.actualProgressPercent ?? actual?.actualValidationProgress ?? (row.persistedWorkMinutes > 0 ? 100 : 0);
  return {
    action,
    commandId: createJobPlanCommandId(action === "monitor" ? "web-monitor" : "web-qc"),
    planId: String(row.planId),
    coreId: row.coreId,
    expectedVersion: Number(row.version ?? 0),
    unitName: row.unitName,
    panelName: row.panelName,
    jobDescription: row.jobDescription,
    verifiedMinutes: row.accumulatedWorkMinutes,
    actualTimeSummary: monitoringClockSummary(row),
    canEditClock: action === "monitor" && canEditMonitoringClock(row, canMonitor, actual),
    editingClock: false,
    editingClockDate: false,
    clockDraft: createMonitoringClockDraft(row),
    status: row.executionStatus === "done" ? "done" : row.executionStatus === "cancel" ? "pending" : "on_progress",
    canChangeStatus: ["FINISHED_PENDING_VALIDATION", "VALIDATED"].includes(row.executionState),
    progressText: String(progress),
    noteText: action === "qc" ? "Pekerjaan selesai dan siap ditutup final." : "",
    qcResult: "lolos",
    qcDurationMinutesText: "",
    qcPhotoBeforeUrl: "",
    qcEvidencePhotoUrl: "",
    reworkDate: row.taskDate || toLocalDateValue(),
    reworkAssignedUser: row.employeeId,
    reworkDailyHours: row.durationText || "01:00",
    reworkStartTime: row.startTime,
    reworkFinishTime: row.finishTime,
    reworkDescription: `QC Rework - ${row.jobDescription || row.panelName || row.unitName}`,
    reworkIsOvertime: row.workMode === "overtime",
    reworkIsPriority: false,
    error: null,
  };
}

function validateProgress(progressText: string) {
  const progress = Number(progressText);
  if (!Number.isInteger(progress) || progress < 0 || progress > 100) return "Persentase harus 0 sampai 100.";
  return null;
}

function optionalPositiveInteger(value: string, label: string) {
  const trimmed = value.trim();
  if (!trimmed) return { value: null, error: null };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 1440) {
    return { value: null, error: `${label} harus angka menit 1 sampai 1440.` };
  }
  return { value: parsed, error: null };
}

function optionalUrl(value: string, label: string) {
  const trimmed = value.trim();
  if (!trimmed) return { value: null, error: null };
  try {
    const url = new URL(trimmed);
    if (!["https:", "http:"].includes(url.protocol)) throw new Error("INVALID_PROTOCOL");
    return { value: url.toString(), error: null };
  } catch {
    return { value: null, error: `${label} harus URL yang valid.` };
  }
}

function validateClockOrEmpty(value: string, label: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return normalizeSmsTimeText(trimmed, label).error ?? null;
}

function validateQcDraft(draft: JobActualReviewDraft) {
  if (!draft.coreId.trim()) return "Core countdown wajib ada untuk input QC.";

  const duration = optionalPositiveInteger(draft.qcDurationMinutesText, "Durasi QC");
  if (duration.error) return duration.error;

  const photoBefore = optionalUrl(draft.qcPhotoBeforeUrl, "Foto QC 1");
  if (photoBefore.error) return photoBefore.error;

  const evidencePhoto = optionalUrl(draft.qcEvidencePhotoUrl, "Foto QC 2");
  if (evidencePhoto.error) return evidencePhoto.error;

  if (draft.qcResult === "tidak_lolos") {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(draft.reworkDate.trim())) return "Tanggal pengerjaan ulang wajib diisi.";
    if (!draft.reworkAssignedUser.trim()) return "PIC rework wajib diisi.";
    if (!/^\d{2}:\d{2}$/u.test(draft.reworkDailyHours.trim())) return "Jam rework harian harus format HH:MM.";
    const startError = validateClockOrEmpty(draft.reworkStartTime, "Jam mulai rework");
    if (startError) return startError;
    const finishError = validateClockOrEmpty(draft.reworkFinishTime, "Jam selesai rework");
    if (finishError) return finishError;
  }

  return null;
}

function humanNote(value: string | null | undefined) {
  const raw = value?.trim();
  if (!raw) return "";
  if (!raw.startsWith("{")) return raw;
  try {
    const parsed = JSON.parse(raw) as { note?: unknown };
    return typeof parsed.note === "string" ? parsed.note.trim() : "";
  } catch {
    return raw;
  }
}

const noteCellClass = "whitespace-normal break-words py-2 leading-5";

function fieldClassName() {
  return "mt-1 h-9 w-full border border-border bg-background px-2 text-[12px] text-foreground outline-none focus:border-app-accent";
}

export function JobActualShell({
  userId,
  canInput,
  canEditActual = false,
  canRecap = false,
  canMonitor,
  canValidate,
  canRequestJobdesc = false,
  canCreatePlan = false,
  initialDate,
  countdowns,
  employees,
  actualRows,
}: JobActualShellProps) {
  const router = useRouter();
  const [showAllColumns, setShowAllColumns] = useState(false);
  const [items, setItems] = useState<JobPlanRuntimeReadItem[]>([]);
  const [currentActualRows, setCurrentActualRows] = useState(actualRows);
  const loadRequest = useRef(0);
  const qcRequest = useRef(0);
  const monitoringRequest = useRef(0);
  const monitoringDialog = useRef<HTMLDialogElement>(null);
  const [dateFilter, setDateFilter] = useState(initialDate ?? toLocalDateValue());
  const [workModeFilter, setWorkModeFilter] = useState<JobPlanMode>("all");
  const [requestKindFilter, setRequestKindFilter] = useState<JobPlanRequestKind | "all">("all");
  const [kpFilter, setKpFilter] = useState("");
  const [qaFilter, setQaFilter] = useState("");
  const [divisionFilter, setDivisionFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [searchFilter, setSearchFilter] = useState("");
  const [draft, setDraft] = useState<JobPlanRuntimeManualExecutionDraft | null>(null);
  const [reviewDraft, setReviewDraft] = useState<JobActualReviewDraft | null>(null);
  const [monitoringDetail, setMonitoringDetail] = useState<JobActualMonitoringDetail | null>(null);
  const [monitoredPlans, setMonitoredPlans] = useState<Set<string>>(() => new Set());
  const [qcDetail, setQcDetail] = useState<{
    row: JobPlanRuntimeDisplayRow; history: QcInspectionRecord[]; loading: boolean; error: string | null;
  } | null>(null);
  const [photoPreview, setPhotoPreview] = useState<{ url: string; label: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [recapProgress, setRecapProgress] = useState<{ completed: number; total: number } | null>(null);
  const [selectedRows, setSelectedRows] = useState<JobPlanRuntimeDisplayRow[]>([]);
  const [recapFailures, setRecapFailures] = useState<Array<{ planId: string; label: string; message: string }>>([]);
  const [recappedPlans, setRecappedPlans] = useState<Set<string>>(() => new Set());
  const recapCommands = useRef(new Map<string, { userId: string; commandId: string; expectedVersion: number }>());
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenu = useRef<HTMLDivElement>(null);
  const [gridApi, setGridApi] = useState<GridApi<JobPlanRuntimeDisplayRow> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => new Date());
  const sweetAlert = useSweetAlert();

  async function load() {
    const request = ++loadRequest.current;
    setIsLoading(true);
    const [result, actual] = await Promise.all([
      fetchJobPlanRuntimeList({ userId, view: "execution", date: dateFilter, workMode: "all" }),
      fetchJobActualRows(dateFilter),
    ]);
    if (request !== loadRequest.current) return;
    if (!result.success || !actual.rows) {
      setError(!result.success ? result.message : "Data aktual dan QC belum bisa dimuat. Coba muat ulang.");
      setIsLoading(false);
      return;
    }
    setItems(result.result.items);
    setCurrentActualRows(actual.rows);
    setError(null);
    setIsLoading(false);
  }

  useEffect(() => {
    void load();
    const refresh = () => { void load(); };
    window.addEventListener("focus", refresh);
    return () => {
      loadRequest.current += 1;
      qcRequest.current += 1;
      monitoringRequest.current += 1;
      window.removeEventListener("focus", refresh);
    };
  }, [userId, dateFilter]);

  useEffect(() => {
    if (monitoringDetail && !monitoringDialog.current?.open) monitoringDialog.current?.showModal();
    else if (!monitoringDetail) monitoringDialog.current?.close();
  }, [monitoringDetail]);

  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!draft && !reviewDraft && !recapProgress) return;
      event.preventDefault();
      event.returnValue = "Ada perubahan yang belum disimpan.";
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [draft, reviewDraft, recapProgress]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const close = (event: PointerEvent) => {
      if (!exportMenu.current?.contains(event.target as Node)) setExportMenuOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [exportMenuOpen]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const actualByPlanId = useMemo(() => new Map(currentActualRows.map((row) => [row.planId, row])), [currentActualRows]);
  const baseRows = useMemo(() => toJobPlanRuntimeDisplayRows(items, countdowns, employees), [countdowns, employees, items]);
  const rows = useMemo(() => baseRows.map((row) => {
    const accumulatedWorkMinutes = liveJobPlanActualMinutes(row, nowTick);
    const unverifiedWorkMinutes = liveJobPlanUnverifiedMinutes(row, nowTick);
    if (accumulatedWorkMinutes === row.accumulatedWorkMinutes && unverifiedWorkMinutes === row.unverifiedWorkMinutes) return row;
    return { ...row, accumulatedWorkMinutes, unverifiedWorkMinutes, isLiveProjected: true };
  }).sort((left, right) => {
    const leftStart = actualTimeText(left, actualByPlanId.get(left.planId ?? ""), "start");
    const rightStart = actualTimeText(right, actualByPlanId.get(right.planId ?? ""), "start");
    return compareJobPlanRows(
      { employeeName: left.employeeName, startTime: leftStart === "-" ? left.startTime : leftStart },
      { employeeName: right.employeeName, startTime: rightStart === "-" ? right.startTime : rightStart },
    );
  }), [actualByPlanId, baseRows, nowTick]);
  const runtimeByPlanId = useMemo(() => new Map(items.map((item) => [item.plan_id, item])), [items]);

  function updateSelection(api: GridApi<JobPlanRuntimeDisplayRow>) {
    const selected: JobPlanRuntimeDisplayRow[] = [];
    api.forEachNodeAfterFilter((node) => {
      if (node.isSelected() && node.data) selected.push(node.data);
    });
    setSelectedRows(selected);
  }

  async function recapSelectedActuals() {
    if (!canRecap || recapProgress || !gridApi || isLoading || isSaving || draft || reviewDraft) return;
    const selected: JobPlanRuntimeDisplayRow[] = [];
    gridApi.forEachNodeAfterFilter((node) => {
      const row = node.data;
      if (node.isSelected() && row?.planId && !recappedPlans.has(row.planId) && canRecapActual(row, actualByPlanId.get(row.planId))) selected.push(row);
    });
    if (selected.length === 0) return;
    setRecapProgress({ completed: 0, total: selected.length });
    try {
      const confirmed = await sweetAlert.confirm({
        title: `Rekap ${selected.length} pekerjaan?`,
        description: `${selected.length} pekerjaan terpilih dengan total ${minutesToDuration(selected.reduce((total, row) => total + row.accumulatedWorkMinutes, 0))} jam aktual akan masuk report dan dikunci.`,
        confirmLabel: "Masukkan ke rekap",
      });
      if (!confirmed) return;
      setRecapFailures([]);
      const failures: typeof recapFailures = [];
      let succeeded = 0;
      for (const [index, row] of selected.entries()) {
        const planId = row.planId!;
        try {
          const actual = actualByPlanId.get(planId);
          const runtime = items.find((item) => item.plan_id === planId);
          let prepare;
          if (runtime?.source === "V2_REDIS") {
            if (!row.version) throw new Error("Versi aktual belum tersedia. Muat ulang lalu coba lagi.");
            prepare = recapCommands.current.get(planId);
            if (!prepare || prepare.expectedVersion !== row.version) {
              prepare = { userId, commandId: createJobPlanCommandId("web-recap"), expectedVersion: row.version };
              recapCommands.current.set(planId, prepare);
            }
          }
          await submitActualRecap({ planId, actualId: actual?.actualId, prepare });
          succeeded++;
          setRecappedPlans((current) => new Set(current).add(planId));
          recapCommands.current.delete(planId);
          if (!gridApi.isDestroyed()) gridApi.getRowNode(row.clientId)?.setSelected(false);
        } catch (failure) {
          failures.push({ planId, label: `${row.employeeName} · ${row.jobDescription}`, message: failure instanceof Error ? failure.message : "Rekap belum terkonfirmasi. Coba lagi." });
        }
        setRecapProgress({ completed: index + 1, total: selected.length });
      }
      setRecapFailures(failures);
      if (succeeded > 0) {
        notifyWorkHoursChanged();
        sweetAlert.notifySuccess(`${succeeded} pekerjaan sudah direkap`, "Aktual sudah masuk report. Jam Karyawan tetap dihitung satu kali.");
      }
      if (failures.length > 0) sweetAlert.notifyWarning(`${failures.length} pekerjaan belum direkap`, "Periksa rinciannya lalu coba lagi untuk pekerjaan yang masih dipilih.");
      await load();
    } catch (failure) {
      sweetAlert.notifyError("Rekap belum terkonfirmasi", failure instanceof Error ? failure.message : "Coba lagi dengan data yang sama.");
    } finally { setRecapProgress(null); }
  }

  const rowSelection = useMemo<RowSelectionOptions<JobPlanRuntimeDisplayRow>>(() => ({
    mode: "multiRow",
    selectAll: "filtered",
    enableClickSelection: false,
    isRowSelectable: ({ data }) => Boolean(canRecap && data?.planId && !recappedPlans.has(data.planId)
      && canRecapActual(data, actualByPlanId.get(data.planId))),
  }), [canRecap, actualByPlanId, recappedPlans]);

  function closeExportMenu() {
    setExportMenuOpen(false);
    exportMenu.current?.querySelector("button")?.focus();
  }

  async function openMonitoringDetail(row: JobPlanRuntimeDisplayRow) {
    const request = ++monitoringRequest.current;
    setDraft(null);
    setReviewDraft(null);
    qcRequest.current += 1;
    setQcDetail(null);
    setMonitoringDetail({ row, history: [], loading: true, error: null });
    try {
      if (!row.planId) throw new Error("Rencana pekerjaan belum tersedia untuk membuka riwayat monitoring.");
      const history = await fetchMonitoringHistory(row.planId);
      if (request === monitoringRequest.current && history.length > 0) setMonitoredPlans((current) => new Set(current).add(row.planId!));
      if (request === monitoringRequest.current) setMonitoringDetail((current) => current?.row.planId === row.planId
        ? { row, history, loading: false, error: null } : current);
    } catch (failure) {
      if (request === monitoringRequest.current) setMonitoringDetail((current) => current?.row.planId === row.planId
        ? { row, history: [], loading: false, error: failure instanceof Error ? failure.message : "Riwayat monitoring belum bisa dimuat. Coba lagi." } : current);
    }
  }

  async function openQcDetail(row: JobPlanRuntimeDisplayRow) {
    const request = ++qcRequest.current;
    setDraft(null);
    setReviewDraft(null);
    setMonitoringDetail(null);
    setQcDetail({ row, history: [], loading: true, error: null });
    try {
      const result = await fetchQcDetail("", row.coreId);
      if (request !== qcRequest.current) return;
      setQcDetail({ row, history: result.payload?.data.history ?? [], loading: false,
        error: result.payload ? null : "Riwayat QC belum bisa dimuat. Coba lagi." });
    } catch {
      if (request === qcRequest.current) setQcDetail({ row, history: [], loading: false,
        error: "Riwayat QC belum bisa dimuat. Coba lagi." });
    }
  }
  const filteredRows = useMemo(() => rows.filter((row) => {
    if (dateFilter && row.taskDate !== dateFilter) return false;
    const search = searchFilter.trim().toLocaleLowerCase("id-ID");
    if (search && ![row.unitName, row.employeeName, row.panelName, row.jobDescription, row.instructionText].some((value) => value?.toLocaleLowerCase("id-ID").includes(search))) return false;
    if (!matchesJobPlanListFilters(row, workModeFilter, requestKindFilter)) return false;
    if (kpFilter && row.kpId !== kpFilter) return false;
    if (qaFilter && !row.qaIds.includes(qaFilter)) return false;
    if (divisionFilter && row.divisionName !== divisionFilter) return false;
    if (statusFilter && actualWorkStatus(row) !== statusFilter) return false;
    return true;
  }), [dateFilter, divisionFilter, kpFilter, qaFilter, rows, statusFilter, workModeFilter, requestKindFilter, searchFilter]);

  const kpOptions = useMemo(() => uniqueByValue(countdowns.map((item) => ({
    value: item.kpId ?? "",
    label: item.kpName ?? item.kpId ?? "",
  }))), [countdowns]);
  const qaOptions = useMemo(() => uniqueByValue(countdowns.flatMap((item) => (item.qaIds ?? []).map((value, index) => ({
    value,
    label: item.qaNames?.[index] ?? value,
  })))), [countdowns]);
  const divisionOptions = useMemo(() => uniqueByValue(rows.map((row) => ({
    value: row.divisionName,
    label: row.divisionName,
  }))), [rows]);
  const statusOptions = [
    ["PLAN", "Rencana"], ["ONPROGRESS", "Sedang dikerjakan / On Progress"],
    ["JEDA", "Jeda"], ["PENDING", "Pending"], ["CANCEL", "Dibatalkan"], ["DONE", "Selesai"],
  ] as const;
  const summaryItems = useMemo(() => [
    { label: "Siap Input", value: filteredRows.filter((row) => row.approvalState === "APPROVED" && row.executionState === "NOT_STARTED").length },
    { label: "Menunggu QC / QA", value: filteredRows.filter((row) => ["Menunggu QC", "QC_KD · Menunggu QA"].includes(qcStatus(row, row.planId ? actualByPlanId.get(row.planId) : undefined))).length, tone: "warn" as const },
    { label: "Lolos QC", value: filteredRows.filter((row) => qcStatus(row, row.planId ? actualByPlanId.get(row.planId) : undefined) === "Lolos QC").length, tone: "up" as const },
  ], [filteredRows, actualByPlanId]);

  const columnDefs = useMemo<ColDef<JobPlanRuntimeDisplayRow>[]>(() => {
    const columns: ColDef<JobPlanRuntimeDisplayRow>[] = [
    { headerName: "DIVISI", field: "divisionName", minWidth: 115, wrapText: true, autoHeight: true, cellClass: noteCellClass },
    { headerName: "UNIT", field: "unitName", minWidth: 155, flex: 1, wrapText: true, autoHeight: true, cellClass: noteCellClass },
    { headerName: "NAMA", field: "employeeName", minWidth: 140, wrapText: true, autoHeight: true, cellClass: noteCellClass },
    { headerName: "PANEL / PART", field: "panelName", minWidth: 170, flex: 1, wrapText: true, autoHeight: true, cellClass: noteCellClass },
    { headerName: "JOBDESC", field: "jobDescription", minWidth: 230, flex: 1.4, wrapText: true, autoHeight: true, cellClass: noteCellClass },
    { headerName: "JENIS TUGAS", colId: "requestKind", minWidth: 135, valueGetter: ({ data }) => data ? ({ planned: "Rencana awal", additional: "Tambahan", replacement: "Penggantian", transfer: "Peralihan" })[jobPlanRequestKind(data)] : "" },
    { headerName: "KETERANGAN", field: "instructionText", minWidth: 230, flex: 1.2, wrapText: true, autoHeight: true, cellClass: noteCellClass },
    { headerName: "MULAI", colId: "actualStart", minWidth: 90, valueGetter: ({ data }) => actualTimeText(data, data?.planId ? actualByPlanId.get(data.planId) : undefined, "start") },
    { headerName: "ISTIRAHAT", colId: "actualBreakMinutes", minWidth: 105, valueGetter: ({ data }) => {
      if (!data?.planId) return "-";
      const segments = runtimeByPlanId.get(data.planId)?.execution_segments;
      const minutes = segments?.length ? segments.reduce((sum, segment) => sum + segment.break_minutes, 0) : actualByPlanId.get(data.planId)?.actualBreakMinutes;
      return minutes == null ? "-" : minutesToDuration(minutes);
    } },
    { headerName: "SELESAI", colId: "actualFinish", minWidth: 90, valueGetter: ({ data }) => actualTimeText(data, data?.planId ? actualByPlanId.get(data.planId) : undefined, "finish") },
    { headerName: "PERSENTASE", colId: "actualProgress", minWidth: 115, valueGetter: ({ data }) => data ? actualProgressText(data, data.planId ? actualByPlanId.get(data.planId) : undefined) : "" },
    {
      headerName: "TOTAL JAM KERJA",
      field: "accumulatedWorkMinutes",
      minWidth: 120,
      valueFormatter: ({ value }) => minutesToDuration(Number(value ?? 0)),
    },
    { headerName: "SISA JAM KERJA", field: "remainingText", minWidth: 120, valueGetter: ({ data }) => {
      if (!data) return "-";
      const hours = (data.planId ? actualByPlanId.get(data.planId)?.remainingHours : null) ?? countdowns.find(item => item.value === data.coreId)?.remainingHours;
      return hours == null ? "-" : minutesToDuration(Math.round(hours * 60));
    } },
    {
      headerName: "MONITORING",
      colId: "monitoring",
      minWidth: 155,
      valueGetter: ({ data }) => data ? monitoringStatus(data, monitoredPlans.has(data.planId ?? "")) : "",
      cellRenderer: ({ data }: ICellRendererParams<JobPlanRuntimeDisplayRow>) => data ? (
        <button
          type="button"
          className="inline-flex h-full items-center"
          aria-label={`Lihat hasil monitoring ${data.jobDescription}`}
          onClick={() => void openMonitoringDetail(data)}
        >
          <DataGridStatusBadge value={monitoringStatus(data, monitoredPlans.has(data.planId ?? ""))} />
        </button>
      ) : null,
    },
    {
      headerName: "QC", colId: "qc", minWidth: 245,
      valueGetter: ({ data }) => data ? qcStatus(data, data.planId ? actualByPlanId.get(data.planId) : undefined) : "",
      cellRenderer: ({ data }: ICellRendererParams<JobPlanRuntimeDisplayRow>) => {
        if (!data) return null;
        const status = qcStatus(data, data.planId ? actualByPlanId.get(data.planId) : undefined);
        if (status === "-") return <span className="text-muted-foreground">-</span>;
        return <button type="button" className="inline-flex h-full items-center" aria-label={`Lihat riwayat QC ${data.jobDescription}`} onClick={() => void openQcDetail(data)}>
          <DataGridStatusBadge value={status} />
        </button>;
      },
    },

    {
      headerName: "CATATAN AKTUAL",
      colId: "actualNote",
      minWidth: 180,
      flex: 0.8,
      wrapText: true,
      autoHeight: true,
      cellClass: noteCellClass,
      valueGetter: ({ data }) => data?.planId ? humanNote(actualByPlanId.get(data.planId)?.actualNote) : "",
    },
    {
      headerName: "CATATAN MONITORING",
      colId: "monitoringNote",
      minWidth: 190,
      flex: 0.9,
      wrapText: true,
      autoHeight: true,
      cellClass: noteCellClass,
      valueGetter: ({ data }) => data?.planId ? humanNote(actualByPlanId.get(data.planId)?.actualMonitoringNote) : "",
    },
    {
      headerName: "CATATAN QC",
      colId: "qcNote",
      minWidth: 170,
      flex: 0.8,
      wrapText: true,
      autoHeight: true,
      cellClass: noteCellClass,
      valueGetter: ({ data }) => data?.planId ? humanNote(actualByPlanId.get(data.planId)?.actualQcNote) : "",
    },
    {
      headerName: "STATUS",
      colId: "actualStatus",
      width: 185,
      minWidth: 185,
      pinned: "right",
      autoHeight: true,
      cellClass: "py-1",
      valueGetter: ({ data }) => data ? actualWorkLabel(data) : "",
      cellRenderer: ({ data }: ICellRendererParams<JobPlanRuntimeDisplayRow>) => {
        if (!data) return null;
        if (data.planId && (actualByPlanId.get(data.planId)?.actualSubmittedToLedger || recappedPlans.has(data.planId))) return <div className="space-y-1 py-1"><DataGridStatusBadge value={actualWorkStatus(data)} label={actualWorkLabel(data)} /><span className="flex items-center gap-1 text-xs text-muted-foreground"><Check className="h-3.5 w-3.5" aria-hidden="true" />Sudah direkap</span></div>;
        const selectAction = (action: string) => {
          if (action === "input" && canInput && data.planId && data.version && data.executionStatus !== "cancel" && canPerformJobPlanAction(data, "manual_execution")) {
            setReviewDraft(null); setMonitoringDetail(null); setDraft(createActualDraft(data));
          } else if (action === "monitor" && canOpenMonitoringReview(data, canMonitor, data.planId ? actualByPlanId.get(data.planId) : undefined)) {
            setDraft(null); setMonitoringDetail(null); setReviewDraft(createReviewDraft("monitor", data, data.planId ? actualByPlanId.get(data.planId) : undefined, canMonitor));
          } else if (action === "qc" && canValidate && data.planId && data.version && data.accumulatedWorkMinutes > 0 && actualWorkStatus(data) === "DONE") {
            setDraft(null); setMonitoringDetail(null); setReviewDraft(createReviewDraft("qc", data, data.planId ? actualByPlanId.get(data.planId) : undefined));
          } else if (action === "history") void openMonitoringDetail(data);
          else if (action === "qc-history") void openQcDetail(data);
          else if (action === "replace" && canRequestJobdesc && data.planId && data.approvalState === "APPROVED" && ["NOT_STARTED", "RUNNING", "HOLD"].includes(data.executionState) && data.executionStatus !== "cancel") {
            router.push(`/monitoring/employee?${new URLSearchParams({ supplemental: "1", date: data.taskDate, employeeId: data.employeeId, divisionId: String(data.divisionId ?? ""), unitId: data.carId, replacesPlanId: data.planId, replacedJobDescription: data.jobDescription })}`);
          } else if (action === "replan" && canCreatePlan && canReplanJob(data, countdowns.find(item => item.value === data.coreId))) router.push(buildReplanJobPlanHref(data));
          else if (action === "correct" && canEditActual && data.availableActions?.includes("correct_actual") && data.planId && data.version) {
            setReviewDraft(null); setMonitoringDetail(null); setDraft(createActualCorrectionDraft(data));
          }
        };
        return <div className="flex min-h-11 items-center justify-between gap-2">
          <DataGridStatusBadge value={actualWorkStatus(data)} label={actualWorkLabel(data)} />
          <Dialog.Root>
            <Dialog.Trigger aria-label={`Tindakan pekerjaan ${data.employeeName}: ${data.jobDescription}`} title="Pilihan tindakan" disabled={isSaving || Boolean(recapProgress)} className="inline-flex h-11 w-11 shrink-0 items-center justify-center border border-border hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"><MoreVertical className="h-4 w-4" aria-hidden="true" /></Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55" />
              <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90svh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-border bg-popover p-4 text-foreground shadow-xl">
                <div className="flex items-start justify-between gap-3">
                  <div><Dialog.Title className="text-lg font-semibold">Pilihan tindakan</Dialog.Title>
                    <Dialog.Description className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{data.employeeName} · {data.panelName}<br />{data.jobDescription}</Dialog.Description></div>
                  <Dialog.Close aria-label="Tutup pilihan tindakan" className="h-11 w-11 shrink-0 border border-border hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary">×</Dialog.Close>
                </div>
                <div className="mt-4 grid gap-2">
                  {[
                    { value: "input", label: "Input aktual", disabled: !canInput || !canPerformJobPlanAction(data, "manual_execution") || !data.planId || !data.version || data.executionStatus === "cancel" },
                    { value: "monitor", label: "Monitoring / koreksi jam", disabled: !canOpenMonitoringReview(data, canMonitor, data.planId ? actualByPlanId.get(data.planId) : undefined) },
                    { value: "qc", label: "Pemeriksaan QC", disabled: !canValidate || !data.planId || !data.version || data.accumulatedWorkMinutes <= 0 || actualWorkStatus(data) !== "DONE" },
                    { value: "history", label: "Riwayat monitoring" },
                    { value: "qc-history", label: "Riwayat QC" },
                    { value: "replace", label: "Ganti tugas", visible: Boolean(canRequestJobdesc && data.planId && data.approvalState === "APPROVED" && ["NOT_STARTED", "RUNNING", "HOLD"].includes(data.executionState) && data.executionStatus !== "cancel") },
                    { value: "replan", label: "Rencanakan lagi", visible: canCreatePlan && canReplanJob(data, countdowns.find(item => item.value === data.coreId)) },
                    { value: "correct", label: "Edit aktual", visible: Boolean(canEditActual && data.availableActions?.includes("correct_actual")), disabled: !data.planId || !data.version },
                  ].filter(action => action.visible !== false).map(action => <Dialog.Close asChild key={action.value}>
                    <button type="button" onClick={() => selectAction(action.value)} disabled={action.disabled} className="min-h-11 border border-border px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40">{action.label}</button>
                  </Dialog.Close>)}
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>;
      },
    },
    ];
    return columns.map(column => ({ ...column, width: column.width ?? column.minWidth, wrapHeaderText: true, autoHeaderHeight: true, cellStyle: column.wrapText ? readableCellTextStyle : { fontSize: "14px" }, hide: !showAllColumns && ["requestKind", "monitoring", "qc", "actualNote", "monitoringNote", "qcNote"].includes(column.colId ?? "") }));
  }, [actualByPlanId, runtimeByPlanId, canInput, canEditActual, canCreatePlan, canRequestJobdesc, canMonitor, canValidate, countdowns, monitoredPlans, recappedPlans, showAllColumns, isSaving, recapProgress, router]);

  async function saveActual() {
    if (!draft || isSaving || (draft.correctActual ? !canEditActual : !canInput)) return;
    const row = rows.find(item => item.planId === draft.planId);
    if (!row || !canPerformJobPlanAction(row, draft.correctActual ? "correct_actual" : "manual_execution")) return;
    const normalizedDraft = normalizeActualDraftTimes(draft);
    const message = normalizedDraft.correctActual && !normalizedDraft.noteText?.trim() ? "Catatan koreksi wajib diisi." : validateManualExecutionDraft(normalizedDraft);
    if (message) {
      setDraft({ ...normalizedDraft, error: message });
      return;
    }
    setIsSaving(true);
    try {
      const result = normalizedDraft.correctActual
        ? await monitorJobPlan(normalizedDraft.planId, {
          userId, commandId: normalizedDraft.commandId ?? createJobPlanCommandId("web-actual-correction"), expectedVersion: normalizedDraft.expectedVersion,
          correctActual: true, actualStart: new Date(normalizedDraft.actualStart).toISOString(), actualFinish: new Date(normalizedDraft.actualFinish).toISOString(),
          progressSeen: Number(normalizedDraft.progressText), status: normalizedDraft.status === "pending" ? "cancel" : normalizedDraft.status === "on_progress" ? "onprogress" : "done",
          note: normalizedDraft.noteText!.trim(),
        })
        : await manualExecuteJobPlan(normalizedDraft.planId, buildManualExecutionJobPlanRuntimePayload(normalizedDraft, userId, createJobPlanCommandId("web-actual")));
      if (!result.success) {
        setDraft({ ...normalizedDraft, error: result.message });
        setError(result.message);
      } else {
        setDraft(null);
        setMonitoringDetail(null);
        notifyWorkHoursChanged();
        await load();
      }
    } catch {
      setDraft({ ...normalizedDraft, error: "Penyimpanan belum terkonfirmasi. Coba lagi dengan data yang sama." });
    } finally {
      setIsSaving(false);
    }
  }

  async function saveReview() {
    if (!reviewDraft || isSaving) return;
    if (reviewDraft.action === "monitor") {
      if (!canMonitor) return;
      const row = rows.find((item) => item.planId === reviewDraft.planId);
      const actual = row?.planId ? actualByPlanId.get(row.planId) : undefined;
      if (!row || !canOpenMonitoringReview(row, canMonitor, actual)) {
        setReviewDraft({ ...reviewDraft, error: "Monitoring sudah lengkap. Ubah data existing jika perlu koreksi." });
        return;
      }
    }
    if (reviewDraft.action === "qc" && !canValidate) return;
    const message = reviewDraft.action === "monitor"
      ? validateProgress(reviewDraft.progressText) ?? (reviewDraft.editingClock ? validateMonitoringClockDraft(reviewDraft.clockDraft, reviewDraft.noteText) : null)
      : validateQcDraft(reviewDraft);
    if (message) {
      setReviewDraft({ ...reviewDraft, error: message });
      return;
    }
    const progress = Number(reviewDraft.progressText);
    const note = reviewDraft.noteText.trim() || null;
    const clockPayload = reviewDraft.action === "monitor" && reviewDraft.editingClock
      ? buildMonitoringClockPayload(reviewDraft.clockDraft)
      : { changed: false as const };
    setIsSaving(true);
    const input = {
      userId,
      commandId: reviewDraft.commandId,
      expectedVersion: reviewDraft.expectedVersion,
      note,
    };
    let result: Awaited<ReturnType<typeof monitorJobPlan>> | Awaited<ReturnType<typeof passQc>> | Awaited<ReturnType<typeof rejectQc>>;
    if (reviewDraft.action === "monitor") {
      result = await monitorJobPlan(reviewDraft.planId, {
        ...input,
        ...(clockPayload.changed
          ? {
            actualStart: clockPayload.actualStart,
            ...(clockPayload.actualFinish ? { actualFinish: clockPayload.actualFinish } : {}),
          }
          : reviewDraft.canChangeStatus ? { verifiedTotalMinutes: reviewDraft.verifiedMinutes } : {}),
        progressSeen: progress,
        ...(reviewDraft.canChangeStatus ? { status: reviewDraft.status === "pending" ? "cancel" : reviewDraft.status === "on_progress" ? "onprogress" : "done" } : {}),
      });
    } else {
      const duration = optionalPositiveInteger(reviewDraft.qcDurationMinutesText, "Durasi QC").value;
      const photoBeforeUrl = optionalUrl(reviewDraft.qcPhotoBeforeUrl, "Foto QC 1").value;
      const evidencePhotoUrl = optionalUrl(reviewDraft.qcEvidencePhotoUrl, "Foto QC 2").value;
      const qcInput = {
        notes: reviewDraft.noteText.trim() || null,
        inspectionDurationMinutes: duration,
        photoBeforeUrl,
        evidencePhotoUrl,
      };
      if (reviewDraft.qcResult === "lolos") {
        result = await passQc(reviewDraft.coreId, qcInput);
      } else {
        result = await rejectQc(reviewDraft.coreId, {
          ...qcInput,
          reworkDate: reviewDraft.reworkDate.trim(),
          reworkAssignedUser: reviewDraft.reworkAssignedUser.trim(),
          reworkDailyHours: reviewDraft.reworkDailyHours.trim(),
          reworkStartTime: reviewDraft.reworkStartTime.trim() || null,
          reworkFinishTime: reviewDraft.reworkFinishTime.trim() || null,
          reworkDescription: reviewDraft.reworkDescription.trim() || note,
          reworkIsOvertime: reviewDraft.reworkIsOvertime,
          reworkIsPriority: reviewDraft.reworkIsPriority,
        });
      }
    }
    if (!result.success) {
      setReviewDraft({ ...reviewDraft, error: result.message });
      setError(result.message);
    } else {
      setReviewDraft(null);
      setMonitoringDetail(null);
      notifyWorkHoursChanged();
    }
    await load();
    setIsSaving(false);
  }

  async function downloadReport() {
    if (!gridApi || isLoading || isDownloading) return;
    setIsDownloading(true);
    try {
      await downloadJobPlanReport(collectJobPlanGridReport(gridApi, "Hasil Kerja Operasional", dateFilter), `job-actual-${workModeFilter}-${dateFilter}.xlsx`);
    } catch (error) { setError(error instanceof Error ? error.message : "Data belum bisa diunduh. Coba lagi."); }
    finally { setIsDownloading(false); }
  }

  function openReportPrint() {
    if (!gridApi || isLoading || gridApi.isDestroyed()) return;
    try {
      const report = collectJobPlanGridReport(gridApi, "Hasil Kerja Operasional", dateFilter);
      const iframe = document.createElement("iframe");
      iframe.title = "Cetak aktual";
      iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
      iframe.onload = () => {
        try {
          const target = iframe.contentWindow;
          if (!target) throw new Error("Halaman cetak belum tersedia.");
          target.onafterprint = () => iframe.remove();
          target.focus(); target.print();
        } catch { iframe.remove(); setError("Halaman cetak belum bisa dibuka. Coba lagi."); }
      };
      iframe.srcdoc = buildJobActualPrintHtml(report);
      document.body.appendChild(iframe);
    } catch (error) { setError(error instanceof Error ? error.message : "Data cetak belum bisa dimuat."); }
  }
  return (
    <div className="space-y-3">
      {sweetAlert.alertElement}
      <div className="border border-border bg-card px-3 py-2 shadow-sm">
        <PageHeader
          eyebrow="JOB ACTUAL"
          title="Hasil Kerja Operasional"
          actions={<div className="flex flex-wrap items-center gap-3">
            <p className="text-[11px] text-muted-foreground">{filteredRows.length} dari {rows.length} baris</p>
            {canRequestJobdesc ? <Link href={`/monitoring/employee?supplemental=1&date=${encodeURIComponent(dateFilter)}`} className="inline-flex min-h-11 items-center border border-primary/40 px-3 text-[12px] font-medium text-app-accent-ink hover:bg-primary/10">Tambah / ganti jobdesc</Link> : null}
          </div>}
        />
        <div className="mt-2 flex flex-wrap gap-1.5">
          {summaryItems.map((item) => {
            const toneClass = item.tone === "warn"
              ? "text-app-accent-ink"
              : item.tone === "up"
                ? "text-success"
                : "text-foreground";
            return (
              <span key={item.label} className="border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground">
                {item.label}: <strong className={`font-mono ${toneClass}`}>{item.value}</strong>
              </span>
            );
          })}
        </div>
      </div>

      <div className="relative z-40 space-y-3 border border-border bg-card px-3 py-2">
        <div aria-label="Filter Job Aktual" className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <CompactDateInput value={dateFilter} onChange={setDateFilter} className="[&>div:first-child>button]:h-11 [&>div:first-child>button]:text-sm" panelAlign="left" />
            <button type="button" onClick={() => setDateFilter(toLocalDateValue())} className="h-11 border border-border bg-background px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary">Hari ini</button>
          </div>
          <input aria-label="Cari Job Aktual" type="search" value={searchFilter} onChange={(event) => setSearchFilter(event.target.value)} placeholder="Cari unit, nama, panel, jobdesc" className="h-11 min-w-0 basis-full border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary sm:basis-64 sm:grow" />
          <label className="min-w-[7rem] flex-1"><span className="sr-only">Divisi</span>
            <select aria-label="Divisi" value={divisionFilter} onChange={(event) => setDivisionFilter(event.target.value)} className="h-11 w-full border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary">
              <option value="">Divisi: Semua</option>
              {divisionOptions.map((option) => <option key={option.value} value={option.value}>Divisi: {option.label}</option>)}
            </select>
          </label>
          <label className="min-w-[7rem] flex-1"><span className="sr-only">KP</span>
            <select aria-label="KP" value={kpFilter} onChange={(event) => setKpFilter(event.target.value)} className="h-11 w-full border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary">
              <option value="">KP: Semua</option>
              {kpOptions.map((option) => <option key={option.value} value={option.value}>KP: {option.label}</option>)}
            </select>
          </label>
          <label className="min-w-[7rem] flex-1"><span className="sr-only">QA</span>
            <select aria-label="QA" value={qaFilter} onChange={(event) => setQaFilter(event.target.value)} className="h-11 w-full border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary">
              <option value="">QA: Semua</option>
              {qaOptions.map((option) => <option key={option.value} value={option.value}>QA: {option.label}</option>)}
            </select>
          </label>
          <label className="min-w-[8rem] flex-1"><span className="sr-only">Status</span>
            <select aria-label="Status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="h-11 w-full border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary">
              <option value="">Status: Semua</option>
              {statusOptions.map(([value, label]) => <option key={value} value={value}>Status: {label}</option>)}
            </select>
          </label>
          <JobPlanListFilters workMode={workModeFilter} requestKind={requestKindFilter} disabled={isSaving} onWorkModeChange={setWorkModeFilter} onRequestKindChange={setRequestKindFilter} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
        {canRecap ? <ActionButton variant="primary" disabled={selectedRows.length === 0 || isLoading || isSaving || Boolean(draft || reviewDraft) || recapProgress !== null} onClick={() => void recapSelectedActuals()}>
          <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />{recapProgress ? `Memproses ${recapProgress.completed}/${recapProgress.total}` : `Masukkan ke rekap${selectedRows.length ? ` (${selectedRows.length})` : ""}`}
        </ActionButton> : null}
        <div ref={exportMenu} className="relative" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setExportMenuOpen(false);
        }} onKeyDown={(event) => {
          if (event.key === "Escape" && exportMenuOpen) { event.preventDefault(); closeExportMenu(); }
        }}>
          <ActionButton disabled={!gridApi || isLoading} aria-expanded={exportMenuOpen} aria-controls="actual-export-options" onClick={() => setExportMenuOpen((open) => !open)}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />Unduh / Cetak<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </ActionButton>
          {exportMenuOpen ? <div id="actual-export-options" aria-label="Pilihan unduh dan cetak" className="absolute right-0 top-full z-50 mt-1 w-44 border border-border bg-card p-1 shadow-sm">
            <button type="button" disabled={!gridApi || isLoading || isDownloading} className="flex min-h-9 w-full items-center gap-2 px-2 text-left text-[12px] hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50" onClick={() => { closeExportMenu(); void downloadReport(); }}><Download className="h-3.5 w-3.5" aria-hidden="true" />{isDownloading ? "Mengunduh..." : "Unduh Excel"}</button>
            <button type="button" disabled={!gridApi || isLoading} className="flex min-h-9 w-full items-center gap-2 px-2 text-left text-[12px] hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50" onClick={() => { closeExportMenu(); openReportPrint(); }}><Printer className="h-3.5 w-3.5" aria-hidden="true" />Cetak</button>
          </div> : null}
        </div>

        <ActionButton onClick={() => {
          setDateFilter(initialDate ?? toLocalDateValue());
          setKpFilter("");
          setQaFilter("");
          setDivisionFilter("");
          setStatusFilter("");
          setWorkModeFilter("all");
          setRequestKindFilter("all");
          setSearchFilter("");
        }}>Reset</ActionButton>
        <label className="flex min-h-11 items-center gap-2 text-sm text-foreground"><input type="checkbox" checked={showAllColumns} onChange={event => setShowAllColumns(event.target.checked)} />Kolom tambahan</label>

        </div>
      </div>

      <p className="text-xs text-muted-foreground">Geser tabel ke samping untuk melihat semua kolom. Jam dalam format HH:mm; total jam kerja sudah dikurangi istirahat.</p>

      {error ? <p className="border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p> : null}
      {recapFailures.length > 0 ? <div role="alert" className="border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm">
        <p className="font-medium">{recapFailures.length} pekerjaan belum direkap. Pilihan tetap disimpan untuk dicoba lagi.</p>
        <ul className="mt-1 max-h-40 space-y-1 overflow-auto text-[12px] text-muted-foreground">{recapFailures.map((failure) => <li key={failure.planId}>{failure.label}: {failure.message}</li>)}</ul>
      </div> : null}

      <dialog ref={monitoringDialog} aria-labelledby="actual-monitoring-title" onCancel={() => setMonitoringDetail(null)} onClose={() => setMonitoringDetail(null)} className="m-auto max-h-[90vh] w-[min(94vw,760px)] overflow-auto border border-border bg-card p-0 text-foreground backdrop:bg-black/50">
      {monitoringDetail ? (
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 id="actual-monitoring-title" className="text-base font-semibold text-foreground">Hasil monitoring</h2>
              <p className="mt-1 text-[13px] text-muted-foreground">{monitoringDetail.row.unitName} · {monitoringDetail.row.jobDescription}</p>
            </div>
            <ActionButton onClick={() => setMonitoringDetail(null)}>Tutup</ActionButton>
          </div>
          {monitoringDetail.loading ? <p role="status" className="text-sm text-muted-foreground">Memuat hasil monitoring...</p>
            : monitoringDetail.error ? <div className="space-y-3"><p role="alert" className="text-sm text-destructive">{monitoringDetail.error}</p><ActionButton onClick={() => void openMonitoringDetail(monitoringDetail.row)}>Coba lagi</ActionButton></div>
            : monitoringDetail.history.length === 0 ? <p className="text-sm text-muted-foreground">Belum ada hasil monitoring untuk pekerjaan ini.</p>
            : <ul className="divide-y divide-border border border-border">{monitoringDetail.history.map((entry) => (
              <li key={entry.id} className="space-y-3 p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2"><p className="text-sm font-semibold">{entry.reviewerName || entry.reviewerId || "Pemeriksa belum tercatat"}</p><p className="text-xs text-muted-foreground">{entry.reviewerRole ? `${entry.reviewerRole} · ` : ""}Sesi {entry.sequence}</p></div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
                  <dt className="text-muted-foreground">Waktu</dt><dd>{entry.startedAt ? `${timeOnly(entry.startedAt)} - ` : ""}{timeOnly(entry.finishedAt)}</dd>
                  <dt className="text-muted-foreground">Durasi monitoring</dt><dd className="font-mono">{entry.workedMinutes == null ? "-" : minutesToDuration(entry.workedMinutes)}</dd>
                  <dt className="text-muted-foreground">Status</dt><dd>{entry.status ? <DataGridStatusBadge value={entry.status} /> : "-"}</dd>
                  <dt className="text-muted-foreground">Progres</dt><dd>{entry.progress == null ? "-" : `${entry.progress}%`}</dd>
                  <dt className="text-muted-foreground">Catatan</dt><dd className="whitespace-pre-wrap break-words">{entry.note || "-"}</dd>
                </dl>
              </li>
            ))}</ul>}
        </div>
      ) : null}
      </dialog>

      {qcDetail ? (
        <section className="space-y-3 border border-border bg-card p-3" aria-label="Riwayat QC">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-mono text-[11px] uppercase text-muted-foreground">Riwayat QC</p>
              <h2 className="text-sm font-semibold text-foreground">{qcDetail.row.unitName} · {qcDetail.row.jobDescription}</h2>
              <p className="mt-1 text-[12px] text-muted-foreground">{qcStatus(qcDetail.row, actualByPlanId.get(qcDetail.row.planId ?? ""))}</p>
            </div>
            <ActionButton onClick={() => { qcRequest.current += 1; setQcDetail(null); }}>Tutup</ActionButton>
          </div>
          {qcDetail.loading ? <p role="status" className="text-sm text-muted-foreground">Memuat riwayat QC...</p>
            : qcDetail.error ? <p role="alert" className="text-sm text-destructive">{qcDetail.error}</p>
            : qcDetail.history.length === 0 ? <p className="text-sm text-muted-foreground">Belum ada pemeriksaan QC.</p>
            : <div className="flex gap-3 overflow-x-auto pb-1" aria-label="Daftar pemeriksaan QC">
              {qcDetail.history.map((entry) => (
                <article key={entry.qcId} className="w-[min(22rem,calc(100vw-3rem))] shrink-0 space-y-3 border border-border bg-background p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{entry.qcLevel === "QC_KD" ? "QC KD" : ["QC_QA", "QC_ADVISOR"].includes(entry.qcLevel ?? "") ? "QC QA" : entry.qcLevel ?? "QC"}</span>
                    <DataGridStatusBadge value={entry.resultStatus === "LOLOS" ? "Lolos" : "Tidak lolos"} />
                  </div>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
                    <dt className="text-muted-foreground">Waktu</dt>
                    <dd className="text-foreground">{timeOnly(entry.inspectionDate)}</dd>
                    <dt className="text-muted-foreground">Pemeriksa</dt>
                    <dd className="truncate text-foreground">{entry.inspectorName ?? entry.inspectorId ?? "Tidak tercatat"}</dd>
                    <dt className="text-muted-foreground">Durasi</dt>
                    <dd className="text-foreground">{entry.inspectionDurationMinutes == null ? "Tidak tercatat" : `${entry.inspectionDurationMinutes} menit`}</dd>
                  </dl>
                  {entry.notes ? <p className="border-t border-border pt-2 text-sm text-muted-foreground whitespace-pre-wrap break-words">{entry.notes}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    {[entry.photoBeforeUrl, entry.evidencePhotoUrl].map((photo, index) => {
                      const url = optionalUrl(photo ?? "", "Foto QC").value;
                      const label = `Foto QC ${index + 1}`;
                      return url ? (
                        <button key={index} type="button" onClick={() => setPhotoPreview({ url, label })} className="block text-left text-[12px] text-app-accent" title={`Lihat ${label}`}>
                          <Image src={url} alt={label} width={120} height={80} unoptimized className="h-20 w-28 border border-border object-contain" />
                          <span className="mt-1 block">Foto {index + 1}</span>
                        </button>
                      ) : null;
                    })}
                  </div>
                </article>
              ))}
            </div>}
        </section>
      ) : null}

      {photoPreview ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label={photoPreview.label}>
          <div className="max-h-[90vh] w-full max-w-4xl border border-border bg-card p-3">
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-foreground">{photoPreview.label}</p>
              <div className="flex gap-2">
                <a href={photoPreview.url} download target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center border border-primary/40 px-3 font-mono text-[12px] uppercase text-app-accent-ink hover:bg-primary/10">
                  Download
                </a>
                <ActionButton onClick={() => setPhotoPreview(null)}>Tutup</ActionButton>
              </div>
            </div>
            <div className="flex max-h-[78vh] items-center justify-center overflow-auto bg-background">
              <Image src={photoPreview.url} alt={photoPreview.label} width={1200} height={800} unoptimized className="max-h-[78vh] w-auto max-w-full object-contain" />
            </div>
          </div>
        </div>
      ) : null}

      {draft ? (
        <div className="space-y-3 border border-border bg-card p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">{draft.correctActual ? "Edit Aktual" : "Input Hasil"}</p>
              <h2 className="text-sm font-semibold text-foreground">{draft.correctActual ? "Jam aktual, status, progres, dan catatan" : "Jam kerja aktual, istirahat, status, dan persentase"}</h2>
              <p className="mt-1 text-[12px] text-muted-foreground">
                {draft.correctActual ? "Sesi jeda tetap dikecualikan dari durasi kerja." : <>Durasi kerja: <span className="font-mono text-foreground">{minutesToDuration(manualExecutionDraftActualMinutes(draft).value ?? 0)}</span></>}
              </p>
            </div>
            <div className="flex gap-2">
              <ActionButton onClick={() => setDraft(null)}>Batal</ActionButton>
              <ActionButton variant="primary" disabled={isSaving} onClick={() => void saveActual()}>{isSaving ? "Menyimpan..." : "Simpan Hasil"}</ActionButton>
            </div>
          </div>
          {draft.error ? <p className="border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive">{draft.error}</p> : null}
          <div className={`grid gap-2 ${draft.correctActual ? "md:grid-cols-4" : "md:grid-cols-5"}`}>
            <label className="text-[11px] text-muted-foreground">
              Jam mulai aktual
              <input
                type={draft.correctActual ? "datetime-local" : "text"}
                inputMode="numeric"
                placeholder="Contoh: 8 atau 08:30"
                value={draft.correctActual ? draft.actualStart : timeFromDateTime(draft.actualStart)}
                onChange={(event) => setDraft({ ...draft, actualStart: draft.correctActual ? event.target.value : setDateTimeClock(draft.actualStart, event.target.value), error: null })}
                onBlur={() => {
                  if (draft.correctActual) return;
                  const normalized = normalizeDateTimeClock(draft.actualStart, "Jam mulai aktual");
                  if (normalized) setDraft({ ...draft, actualStart: normalized, error: null });
                }}
                className={fieldClassName()}
              />
            </label>
            {!draft.correctActual ? <label className="text-[11px] text-muted-foreground">
              Jam istirahat
              <input
                type="text"
                placeholder="00:00"
                value={draft.breakMinutesText}
                onChange={(event) => setDraft({ ...draft, breakMinutesText: event.target.value, error: null })}
                onBlur={(event) => {
                  const normalized = normalizeSmsDurationText(event.target.value, "Jam istirahat");
                  if (normalized.value) setDraft({ ...draft, breakMinutesText: normalized.value, error: null });
                }}
                className={fieldClassName()}
              />
            </label> : null}
            <label className="text-[11px] text-muted-foreground">
              Jam selesai
              <input
                type={draft.correctActual ? "datetime-local" : "text"}
                inputMode="numeric"
                placeholder="Contoh: 17 atau 17:00"
                value={draft.correctActual ? draft.actualFinish : timeFromDateTime(draft.actualFinish)}
                onChange={(event) => setDraft({ ...draft, actualFinish: draft.correctActual ? event.target.value : setDateTimeClock(draft.actualFinish, event.target.value), error: null })}
                onBlur={() => {
                  if (draft.correctActual) return;
                  const normalized = normalizeDateTimeClock(draft.actualFinish, "Jam selesai");
                  if (normalized) setDraft({ ...draft, actualFinish: normalized, error: null });
                }}
                className={fieldClassName()}
              />
            </label>
            <label className="text-[11px] text-muted-foreground">
              Status
              <select
                value={draft.status}
                onChange={(event) => {
                  const status = event.target.value as ActualProgressStatus;
                  setDraft({
                    ...draft,
                    status,
                    progressText: status === "done" ? "100" : draft.progressText,
                    error: null,
                  });
                }}
                className={fieldClassName()}
              >
                {Object.entries(progressStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="text-[11px] text-muted-foreground">
              Persentase
              <input
                type="number"
                min={0}
                max={100}
                value={draft.progressText}
                onChange={(event) => setDraft({
                  ...draft,
                  progressText: event.target.value,
                  status: event.target.value !== "100" && draft.status === "done" ? "on_progress" : draft.status,
                  error: null,
                })}
                className={fieldClassName()}
              />
            </label>
          </div>
          {draft.correctActual ? <label className="block text-[11px] text-muted-foreground">Catatan koreksi
            <textarea required maxLength={2000} value={draft.noteText ?? ""} onChange={(event) => setDraft({ ...draft, noteText: event.target.value, error: null })} className="mt-1 min-h-20 w-full border border-border bg-background p-2 text-sm text-foreground" />
          </label> : null}
        </div>
      ) : null}

      {reviewDraft ? (
        <div className="space-y-3 border border-border bg-card p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
                {reviewDraft.action === "monitor" ? "Monitoring Progres" : "Validasi Final Task"}
              </p>
              <h2 className="text-sm font-semibold text-foreground">{reviewDraft.unitName} · {reviewDraft.jobDescription}</h2>
              {reviewDraft.action === "monitor" ? (
                <>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
                    <span>
                      Aktual terakhir: <span className="font-mono text-foreground">{reviewDraft.actualTimeSummary}</span>
                    </span>
                    {reviewDraft.canEditClock && !reviewDraft.editingClock && !isSaving ? (
                      <button
                        type="button"
                        title="Koreksi jam aktual"
                        aria-label="Koreksi jam aktual"
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center border border-border text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                        onClick={() => setReviewDraft({ ...reviewDraft, editingClock: true, error: null })}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    {reviewDraft.editingClock && reviewDraft.clockDraft.mode === "open"
                      ? "Durasi dihitung otomatis dari jam mulai"
                      : <>Jam kerja terverifikasi: <span className="font-mono text-foreground">{minutesToDuration(reviewDraft.verifiedMinutes)}</span></>}
                  </p>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    Jam monitoring dicatat otomatis saat disimpan: <span className="font-mono text-foreground">{timeFromDate(nowTick)}</span>
                  </p>
                </>
              ) : (
                <p className="mt-1 max-w-2xl text-[12px] text-muted-foreground">
                  Isi hasil pengecekan. Jika tidak lolos, sistem menyiapkan draft rework di Job Plan.
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <ActionButton onClick={() => setReviewDraft(null)}>Batal</ActionButton>
              <ActionButton variant="primary" disabled={isSaving} onClick={() => void saveReview()}>
                {isSaving ? "Menyimpan..." : reviewDraft.action === "monitor" ? "Simpan Monitoring" : "Kirim Hasil QC"}
              </ActionButton>
            </div>
          </div>
          {reviewDraft.error ? <p className="border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive">{reviewDraft.error}</p> : null}
          {reviewDraft.action === "monitor" ? (
            <div className="space-y-3">
              {reviewDraft.editingClock ? (
                <div className="grid gap-2 md:grid-cols-2">
                  <label className="text-[11px] text-muted-foreground">
                    Mulai aktual
                    <input
                      type="time"
                      aria-describedby="monitoring-start-date"
                      value={getClockTimeFromDraftValue(reviewDraft.clockDraft.actualStart)}
                      disabled={isSaving}
                      onChange={(event) => {
                        const actualStart = applyClockTimeToDraftValue(reviewDraft.clockDraft.actualStart, event.target.value);
                        if (actualStart) setReviewDraft({ ...reviewDraft, clockDraft: { ...reviewDraft.clockDraft, actualStart }, error: null });
                      }}
                      className={`${fieldClassName()} min-h-11`}
                    />
                    <span id="monitoring-start-date" className="mt-1 block">{reviewDraft.clockDraft.actualStart.slice(0, 10).split("-").reverse().join("/")}</span>
                  </label>
                  {reviewDraft.clockDraft.mode === "closed" ? (
                    <label className="text-[11px] text-muted-foreground">
                      Selesai aktual
                      <input
                        type="time"
                        aria-describedby="monitoring-finish-date"
                        value={getClockTimeFromDraftValue(reviewDraft.clockDraft.actualFinish)}
                        disabled={isSaving}
                        onChange={(event) => {
                          const actualFinish = applyClockTimeToDraftValue(reviewDraft.clockDraft.actualFinish, event.target.value);
                          if (actualFinish) setReviewDraft({ ...reviewDraft, clockDraft: { ...reviewDraft.clockDraft, actualFinish }, error: null });
                        }}
                        className={`${fieldClassName()} min-h-11`}
                      />
                      <span id="monitoring-finish-date" className="mt-1 block">{reviewDraft.clockDraft.actualFinish.slice(0, 10).split("-").reverse().join("/")}</span>
                    </label>
                  ) : reviewDraft.clockDraft.lastFinishAt ? (
                    <label className="text-[11px] text-muted-foreground">
                      Akhir sesi terakhir
                      <input
                        type="text"
                        value={reviewDraft.clockDraft.lastFinishAt.replace("T", " ")}
                        readOnly
                        disabled
                        className={fieldClassName()}
                      />
                    </label>
                  ) : null}
                  <div className="md:col-span-2">
                    <button type="button" disabled={isSaving} aria-expanded={reviewDraft.editingClockDate} aria-controls="monitoring-date-fields" aria-describedby="monitoring-date-hint" className="min-h-11 text-[12px] text-app-accent-ink underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-primary" onClick={() => setReviewDraft({ ...reviewDraft, editingClockDate: !reviewDraft.editingClockDate })}>
                      {reviewDraft.editingClockDate ? "Tutup pilihan tanggal" : "Ubah tanggal"}
                    </button>
                    <span id="monitoring-date-hint" className="ml-2 text-[12px] text-muted-foreground">Untuk pekerjaan lintas hari</span>
                  </div>
                  {reviewDraft.editingClockDate ? <div id="monitoring-date-fields" className="grid gap-2 md:col-span-2 md:grid-cols-2">
                    <label className="text-[11px] text-muted-foreground">Tanggal mulai
                      <input type="date" value={reviewDraft.clockDraft.actualStart.slice(0, 10)} disabled={isSaving} className={`${fieldClassName()} min-h-11`} onChange={(event) => {
                        if (!event.target.value) return;
                        setReviewDraft({ ...reviewDraft, clockDraft: { ...reviewDraft.clockDraft, actualStart: `${event.target.value}${reviewDraft.clockDraft.actualStart.slice(10)}` }, error: null });
                      }} />
                    </label>
                    {reviewDraft.clockDraft.mode === "closed" ? <label className="text-[11px] text-muted-foreground">Tanggal selesai
                      <input type="date" value={reviewDraft.clockDraft.actualFinish.slice(0, 10)} disabled={isSaving} className={`${fieldClassName()} min-h-11`} onChange={(event) => {
                        if (!event.target.value) return;
                        setReviewDraft({ ...reviewDraft, clockDraft: { ...reviewDraft.clockDraft, actualFinish: `${event.target.value}${reviewDraft.clockDraft.actualFinish.slice(10)}` }, error: null });
                      }} />
                    </label> : null}
                  </div> : null}
                </div>
              ) : null}
              <div className="grid gap-2 md:grid-cols-2">
                <label className="text-[11px] text-muted-foreground">
                  Progres saat diperiksa (%)
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={reviewDraft.progressText}
                    onChange={(event) => setReviewDraft({
                      ...reviewDraft,
                      progressText: event.target.value,
                      status: event.target.value !== "100" && reviewDraft.status === "done" ? "on_progress" : reviewDraft.status,
                      error: null,
                    })}
                    className={fieldClassName()}
                  />
                </label>
                {reviewDraft.canChangeStatus ? <label className="text-[11px] text-muted-foreground">Status hasil monitoring
                  <select value={reviewDraft.status} onChange={(event) => {
                    const status = event.target.value as ActualProgressStatus;
                    setReviewDraft({ ...reviewDraft, status, progressText: status === "done" ? "100" : reviewDraft.progressText, error: null });
                  }} className={fieldClassName()}>
                    {Object.entries(progressStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label> : null}
                <label className="text-[11px] text-muted-foreground">
                  {hasMonitoringClockChanged(reviewDraft.clockDraft) ? "Catatan koreksi (wajib)" : "Keterangan opsional"}
                  <input
                    type="text"
                    value={reviewDraft.noteText}
                    onChange={(event) => setReviewDraft({ ...reviewDraft, noteText: event.target.value, error: null })}
                    placeholder="Contoh: hasil sesuai pantauan"
                    className={fieldClassName()}
                  />
                </label>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid gap-2 md:grid-cols-3">
                <label className="text-[11px] text-muted-foreground">
                  Hasil QC
                  <select
                    value={reviewDraft.qcResult}
                    onChange={(event) => setReviewDraft({
                      ...reviewDraft,
                      qcResult: event.target.value as QcResultDraft,
                      error: null,
                    })}
                    className={fieldClassName()}
                  >
                    <option value="lolos">Lolos QC</option>
                    <option value="tidak_lolos">Tidak Lolos QC</option>
                  </select>
                </label>
                <label className="text-[11px] text-muted-foreground">
                  Durasi QC (menit)
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={reviewDraft.qcDurationMinutesText}
                    onChange={(event) => setReviewDraft({ ...reviewDraft, qcDurationMinutesText: event.target.value, error: null })}
                    className={fieldClassName()}
                  />
                </label>
                <label className="text-[11px] text-muted-foreground">
                  Panel
                  <input
                    type="text"
                    value={reviewDraft.panelName || "-"}
                    disabled
                    className="mt-1 h-9 w-full border border-border bg-muted/40 px-2 text-[12px] text-muted-foreground outline-none"
                  />
                </label>
              </div>

              <label className="block text-[11px] text-muted-foreground">
                Catatan QC
                <textarea
                  value={reviewDraft.noteText}
                  onChange={(event) => setReviewDraft({ ...reviewDraft, noteText: event.target.value, error: null })}
                  rows={3}
                  className="mt-1 w-full resize-none border border-border bg-background px-2 py-2 text-[12px] text-foreground outline-none focus:border-app-accent"
                />
              </label>

              <div className="grid gap-2 md:grid-cols-2">
                <label className="text-[11px] text-muted-foreground">
                  Foto QC 1
                  <input
                    type="url"
                    value={reviewDraft.qcPhotoBeforeUrl}
                    onChange={(event) => setReviewDraft({ ...reviewDraft, qcPhotoBeforeUrl: event.target.value, error: null })}
                    placeholder="https://..."
                    className={fieldClassName()}
                  />
                </label>
                <label className="text-[11px] text-muted-foreground">
                  Foto QC 2
                  <input
                    type="url"
                    value={reviewDraft.qcEvidencePhotoUrl}
                    onChange={(event) => setReviewDraft({ ...reviewDraft, qcEvidencePhotoUrl: event.target.value, error: null })}
                    placeholder="https://..."
                    className={fieldClassName()}
                  />
                </label>
              </div>

              {reviewDraft.qcResult === "tidak_lolos" ? (
                <div className="space-y-3 border border-destructive/20 bg-destructive/5 p-3">
                  <p className="text-[12px] font-semibold text-destructive">Jadwal Pengerjaan Ulang</p>
                  <div className="grid gap-2 md:grid-cols-3">
                    <label className="text-[11px] text-muted-foreground">
                      Tanggal
                      <input
                        type="date"
                        value={reviewDraft.reworkDate}
                        onChange={(event) => setReviewDraft({ ...reviewDraft, reworkDate: event.target.value, error: null })}
                        className={fieldClassName()}
                      />
                    </label>
                    <label className="text-[11px] text-muted-foreground">
                      PIC Rework
                      <select
                        value={reviewDraft.reworkAssignedUser}
                        onChange={(event) => setReviewDraft({ ...reviewDraft, reworkAssignedUser: event.target.value, error: null })}
                        className={fieldClassName()}
                      >
                        <option value="">Pilih anggota</option>
                        {employees.map((employee) => (
                          <option key={employee.value} value={employee.value}>{employee.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="text-[11px] text-muted-foreground">
                      Jam Rework Harian
                      <input
                        type="text"
                        value={reviewDraft.reworkDailyHours}
                        onChange={(event) => setReviewDraft({ ...reviewDraft, reworkDailyHours: event.target.value, error: null })}
                        onBlur={(event) => {
                          const normalized = normalizeSmsDurationText(event.target.value, "Jam rework harian");
                          if (normalized.value) setReviewDraft({ ...reviewDraft, reworkDailyHours: normalized.value, error: null });
                        }}
                        placeholder="Contoh: 8 atau 08:00"
                        className={fieldClassName()}
                      />
                    </label>
                  </div>
                  <div className="grid gap-2 md:grid-cols-3">
                    <label className="text-[11px] text-muted-foreground">
                      Jam Mulai
                      <input
                        type="text"
                        inputMode="numeric"
                        value={reviewDraft.reworkStartTime}
                        onChange={(event) => setReviewDraft({ ...reviewDraft, reworkStartTime: event.target.value, error: null })}
                        onBlur={(event) => {
                          const normalized = normalizeSmsTimeText(event.target.value, "Jam mulai rework");
                          if (normalized.value) setReviewDraft({ ...reviewDraft, reworkStartTime: normalized.value, error: null });
                        }}
                        placeholder="Contoh: 8 atau 08:30"
                        className={fieldClassName()}
                      />
                    </label>
                    <label className="text-[11px] text-muted-foreground">
                      Jam Selesai
                      <input
                        type="text"
                        inputMode="numeric"
                        value={reviewDraft.reworkFinishTime}
                        onChange={(event) => setReviewDraft({ ...reviewDraft, reworkFinishTime: event.target.value, error: null })}
                        onBlur={(event) => {
                          const normalized = normalizeSmsTimeText(event.target.value, "Jam selesai rework");
                          if (normalized.value) setReviewDraft({ ...reviewDraft, reworkFinishTime: normalized.value, error: null });
                        }}
                        placeholder="Contoh: 17 atau 17:00"
                        className={fieldClassName()}
                      />
                    </label>
                    <div className="flex items-end gap-4 pb-2">
                      <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={reviewDraft.reworkIsPriority}
                          onChange={(event) => setReviewDraft({ ...reviewDraft, reworkIsPriority: event.target.checked, error: null })}
                        />
                        Prioritas
                      </label>
                      <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={reviewDraft.reworkIsOvertime}
                          onChange={(event) => setReviewDraft({ ...reviewDraft, reworkIsOvertime: event.target.checked, error: null })}
                        />
                        Lembur
                      </label>
                    </div>
                  </div>
                  <label className="block text-[11px] text-muted-foreground">
                    Deskripsi rework
                    <textarea
                      value={reviewDraft.reworkDescription}
                      onChange={(event) => setReviewDraft({ ...reviewDraft, reworkDescription: event.target.value, error: null })}
                      rows={2}
                      className="mt-1 w-full resize-none border border-border bg-background px-2 py-2 text-[12px] text-foreground outline-none focus:border-app-accent"
                    />
                  </label>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      <SmsAgGrid<JobPlanRuntimeDisplayRow>
        heightClassName="h-[calc(100dvh-20rem)] min-h-[20rem]"
        rowHeight={88}
        rowData={filteredRows}
        columnDefs={columnDefs}
        onGridReady={({ api }) => setGridApi(api)}
        rowSelection={canRecap ? rowSelection : undefined}
        selectionColumnDef={{ pinned: "left", width: 42, minWidth: 42, maxWidth: 42, resizable: false }}
        onSelectionChanged={({ api }) => updateSelection(api)}
        onFilterChanged={({ api }) => updateSelection(api)}
        onRowDataUpdated={({ api }) => updateSelection(api)}
        getRowId={(params) => params.data.clientId}
        loading={isLoading}
        defaultColDef={{ floatingFilter: true, filter: "agTextColumnFilter", filterParams: { trimInput: true, debounceMs: 150 } }}
        emptyMessage="Belum ada Job Actual."
      />
    </div>
  );
}
