"use client";

import type { CountdownDetail } from "@smsystem/contracts/countdown";
import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import type { JobPlanMode, JobPlanRecord } from "@smsystem/contracts/job-plan";
import type { CellKeyDownEvent, CellValueChangedEvent, ColDef, GridApi, GridReadyEvent, ICellRendererParams, SelectionChangedEvent, TabToNextCellParams, ValueSetterParams } from "ag-grid-community";
import { readableCellTextStyle } from "@/shared/datagrid/cell-text-style";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ContextMenu, Dialog, DropdownMenu } from "radix-ui";
import { MoreVertical } from "lucide-react";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { catalogComponentCodeSchema } from "@smsystem/contracts/unit-catalog";
import { buildUnitPanelCreateInput, panelParentChain } from "@/modules/units/components/master-panel-create-form";
import { fetchCountdownDetail } from "@/shared/api/countdown/countdown";
import { createUnitPanel, fetchUnitPanels } from "@/shared/api/units/units";
import { createCommandIntent } from "@/shared/api/command-intent";
import { CountdownTargetReductionDialog } from "@/modules/countdown/components/countdown-target-reduction-dialog";
import { CountdownRevisionRequestDialog } from "@/modules/countdown/components/countdown-revision-request-dialog";
import { canReduceTargetFromPlanRow } from "@/modules/countdown/countdown-target-reduction";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  createJobPlanCommandId,
  issueOwnNonTechnicalJobPlan,
  fetchJobPlanRuntimeList,
  mutateJobPlanApproval,
  mutateJobPlanExecution,
  submitSharedJobPlanDraft,
  cancelSharedJobPlanDraft,
} from "@/shared/api/job-plan/job-plan-runtime";
import { createJobPlanAdditionalCountdown, fetchJobActualRows, fetchJobPlanGrid, fetchJobPlanOptions, fetchJobPlanUnitJobs, saveJobPlanDraft } from "@/shared/api/job-plan/job-plan";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { DataGridStatusBadge } from "@/shared/datagrid/status-badge";
import { ActionButton, CompactDateInput, PageHeader } from "@/shared/ui/compact";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { SmartSelectCellEditor, type SmartSelectOption } from "@/modules/units/components/master-panel-smart-select-editor";
import {
  applyJobPlanDraftCascade,
  buildAdditionalJobCountdownPayload,
  buildCountdownPanelOptions,
  buildCreateJobPlanRuntimePayload,
  buildJobPlanDraftRecord,
  buildEditDraftJobPlanRuntimePayload,
  changeJobPlanDraftTime,
  compareJobPlanRows,
  createJobPlanRuntimeDraft,
  createEditDraftFromRow,
  isJobPlanCountdownPlannable,
  jobPlanBreakMinutesForWindow,
  jobPlanEmployeeName,
  jobPlanDraftFinishTime,
  jobPlanWindowMinutes,
  minutesToDuration,
  minutesToTime,
  mergeJobPlanDraftDisplayRows,
  partitionJobPlanDeleteTargets,
  reconcileJobPlanSelectedRows,
  resolveAdditionalJobTargetMinutes,
  resolveJobPlanDivisionName,
  isBlankJobPlanRuntimeDraft,
  splitJobPlanRuntimeDraftForSchedule,
  toLocalDateValue,
  toJobPlanRuntimeDisplayRows,
  canPerformJobPlanAction,
  toJobPlanDraftDisplayRows,
  validateJobPlanRuntimeDraft,
  type JobPlanRuntimeDisplayRow,
  type JobPlanCountdownOption,
  type JobPlanEmployeeOption,
  type JobPlanJobTypeOption,
  type JobPlanPanelOption,
  type JobPlanRuntimePlannerDraft,
} from "../job-plan-planner";
import { parseClipboardTsv } from "@/shared/datagrid/clipboard";
import { normalizeSmsDurationText, normalizeSmsTimeText, parseSmsDate, parseSmsDurationMinutes, parseSmsReference } from "@/shared/datagrid/parsers";
import { collectJobPlanGridReport, downloadJobPlanReport } from "../job-plan-report";
import { createReplanJobPlanDraft } from "../job-plan-replan";
import { JobPlanInstructionSuggestions } from "./job-plan-instruction-suggestions";
import { JobPlanHoursTree } from "./job-plan-hours-tree";
import { JobPlanPanelPicker, jobPlanPanelPath } from "./job-plan-panel-picker";
import { fetchJobPlanHoursRows } from "../job-plan-hours";
import { restoreLocalJobPlanDrafts } from "../job-plan-local-drafts";

type PlannerMode = "planner" | "approval" | "hours";
type WorkMode = "normal" | "overtime";
const emptyDraftRows: JobPlanRecord[] = [];
type PlannerRow = JobPlanRuntimeDisplayRow | (JobPlanRuntimeDisplayRow & JobPlanRuntimePlannerDraft & { editPlanId?: string; editVersion?: number });
const planTextCellClass = "whitespace-normal break-words py-2 leading-5";

export function canStartIssuedTask(plan: JobPlanRuntimeReadItem, userId: string) {
  return plan.employee_id === userId && plan.is_technical === false
    && plan.approval_state === "APPROVED" && plan.execution_state === "NOT_STARTED"
    && Boolean(plan.version) && plan.available_actions?.includes("start") === true;
}

export function IssuedNonTechnicalTaskActions({ items, userId, disabled, onStart }: {
  items: JobPlanRuntimeReadItem[]; userId: string; disabled: boolean; onStart: (plan: JobPlanRuntimeReadItem) => void;
}) {
  const ready = items.filter((plan) => canStartIssuedTask(plan, userId));
  if (!ready.length) return null;
  return <div className="space-y-2 border border-border bg-card p-3">{ready.map((plan) => <div key={plan.plan_id} className="flex flex-wrap items-center justify-between gap-2">
    <p role="status" className="text-sm">Tugas terbit: {plan.jobdescription}</p>
    <ActionButton variant="primary" disabled={disabled} onClick={() => onStart(plan)}>Mulai tugas</ActionButton>
  </div>)}</div>;
}

interface AdditionalJobFormState {
  source: "existing" | "new";
  coreId: string;
  isNonTechnicalJob: boolean;
  divisionId: string;
  carId: string;
  componentName: string;
  panelName: string;
  partName: string;
  panelId: string;
  panelCustomNote: string;
  jobTypeText: string;
  employeeId: string;
  jobDescription: string;
  targetText: string;
  deadlineDate: string;
  breakText: string;
  startTime: string;
  finishTime: string;
  initialFinding: string;
  note: string;
}

interface JobPlanDivisionOption {
  value: string;
  label: string;
  code?: string | null;
  isTeknis?: boolean | null;
  isTechnical?: boolean | null;
}

interface JobPlanPlannerShellProps {
  userId: string;
  canCreate: boolean;
  canCreateNonTechnical?: boolean;
  canApprove: boolean;
  canReduceTarget?: boolean;
  canRequestRevision?: boolean;
  supplemental?: boolean;
  ownRequestsOnly?: boolean;
  initialCoreId: string | null;
  initialReplan?: boolean;
  initialCreate?: boolean;
  initialEmployeeId?: string | null;
  initialCarId?: string | null;
  initialDivisionId?: string | null;
  replacesPlanId?: string | null;
  replacedJobDescription?: string | null;
  canCreatePanel?: boolean;
  initialDate: string | null;
  initialMode: string | null;
  initialWorkMode: string | null;
  initialDraftRows?: JobPlanRecord[];
  defaultDivisionName?: string | null;
  countdowns: JobPlanCountdownOption[];
  employees: JobPlanEmployeeOption[];
  divisions: JobPlanDivisionOption[];
  panels: JobPlanPanelOption[];
  jobTypes: JobPlanJobTypeOption[];
}

function toOptions(items: Array<{ value: string; label: string; code?: string | null }>): SmartSelectOption[] {
  return items.map((item) => ({
    value: item.value,
    label: item.label,
    code: item.code,
  }));
}

function contextForCore(countdowns: JobPlanCountdownOption[], coreId: string | null) {
  return countdowns.find((item) => item.value === coreId) ?? null;
}

function contextForDraft(countdowns: JobPlanCountdownOption[], draft: Pick<JobPlanRuntimePlannerDraft, "coreId" | "divisionId" | "carId" | "panelId">) {
  return contextForCore(countdowns, draft.coreId)
    ?? countdowns.find((item) =>
      item.divisionId === draft.divisionId
      && item.carId === draft.carId
      && item.panelId === draft.panelId
    )
    ?? null;
}

function additionalJobValue(jobTypeId: string) {
  return `additional:${jobTypeId}`;
}

function parseAdditionalJobValue(value: string) {
  return value.startsWith("additional:") ? value.slice("additional:".length) : "";
}

function startTimeForWorkMode(workMode: WorkMode) {
  if (workMode === "overtime") return "17:00";
  return "08:00";
}

function isOvertimeMode(workMode: WorkMode) {
  return workMode !== "normal";
}

function draftToDisplay(
  draft: JobPlanRuntimePlannerDraft,
  countdowns: JobPlanCountdownOption[],
  employees: JobPlanEmployeeOption[],
  divisions: JobPlanDivisionOption[],
  panels: JobPlanPanelOption[],
  jobTypes: JobPlanJobTypeOption[],
): PlannerRow {
  const countdown = draft.isNonTechnicalJob ? contextForCore(countdowns, draft.coreId) : contextForDraft(countdowns, draft);
  const employee = employees.find((item) => item.value === draft.employeeId);
  const panel = panels.find((item) => item.value === String(draft.panelId ?? "") && (!item.carId || item.carId === draft.carId));
  const jobType = jobTypes.find((item) => item.value === draft.jobTypeId);
  const duration = parseSmsDurationMinutes(draft.durationText, "Durasi").value ?? 0;

  return {
    ...draft,
    planId: null,
    workMode: draft.workMode,
    taskCategory: draft.sourceType === "additional" ? "ADDITIONAL" : countdown?.taskCategory,
    kpId: countdown?.kpId ?? null,
    kpName: countdown?.kpName ?? null,
    qaIds: countdown?.qaIds ?? [],
    qaNames: countdown?.qaNames ?? [],
    unitName: countdown?.unitName ?? (draft.carId || (draft.isNonTechnicalJob ? "Workshop" : "-")),
    panelName: draft.panelCustomNote || countdown?.panelName || draft.panelName || panel?.panelName || "-",
    instructionText: draft.jobDescription,
    masterJobName: countdown?.jobName ?? jobType?.jobName ?? draft.jobTypeName,
    employeeName: jobPlanEmployeeName(employee?.label ?? "", draft.employeeId),
    divisionName: resolveJobPlanDivisionName(draft.divisionId, divisions, employees, countdowns, countdown?.divisionName ?? jobType?.divisionName),
    jobDescription: draft.jobDescription || jobType?.jobName || draft.jobDescription,
    finishTime: jobPlanDraftFinishTime(draft),
    durationText: draft.durationText,
    targetTotalText: countdown?.targetTotalHours != null
      ? minutesToDuration(Math.round(countdown.targetTotalHours * 60))
      : draft.targetTotalText?.trim() || minutesToDuration(duration),
    remainingText: minutesToDuration(Math.round((countdown?.remainingHours ?? 0) * 60)),
    approval: "Belum Disimpan",
    approvalState: "DRAFT",
    execution: "Belum Mulai",
    executionState: "NOT_STARTED",
    ledger: "Belum Diproses",
    ledgerState: "UNMATERIALIZED",
    sync: "Draft",
    createdBy: null,
    version: null,
    accumulatedWorkMinutes: 0,
    persistedWorkMinutes: 0,
    unverifiedWorkMinutes: 0,
    monitoringHistory: [],
    actualStartAt: null,
    actualFinishAt: null,
    activeSegmentStartedAt: null,
    isPriority: draft.isPriority,
  };
}

function resolveOption(value: string, options: SmartSelectOption[], label: string) {
  const exact = parseSmsReference(value, options, label);
  if (!exact.error) return exact;
  const query = value.trim().toLowerCase();
  if (!query) return exact;
  const matches = options.filter((option) => `${option.label} ${option.code ?? ""} ${option.value}`.toLowerCase().includes(query));
  if (matches.length === 1) return { value: matches[0].value } as const;
  if (matches.length > 1) return { value: null, error: `${label} "${value}" cocok ke beberapa pilihan.` } as const;
  return exact;
}

function viewForMode(mode: PlannerMode) {
  if (mode === "approval") return "approval_queue";
  return "browse";
}

function initialPlannerMode(value: string | null): PlannerMode {
  if (value === "approval") return "approval";
  return "planner";
}

function initialWorkModeFilter(value: string | null): JobPlanMode {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "normal") return "normal";
  if (normalized === "overtime" || normalized === "lembur") return "overtime";
  return "all";
}

function isReviewState(value: string) {
  return value === "DIVISION_REVIEW" || value === "UNIT_REVIEW" || value === "MANAGEMENT_REVIEW";
}

function formatReportDate(value: string) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(`${value}T00:00:00`));
}

function uniqueByValue<T extends { value: string; label: string }>(options: T[]): T[] {
  const seen = new Set<string>();
  return options.filter((option) => {
    if (!option.value || seen.has(option.value)) return false;
    seen.add(option.value);
    return true;
  }).sort((left, right) => left.label.localeCompare(right.label));
}

function isOperationalDivisionLabel(label: string) {
  const normalized = label.trim().toUpperCase();
  if (!normalized || /^\d+$/.test(normalized)) return false;
  return !["QA", "MP", "MANAGEMENT", "ADMIN", "MIS"].includes(normalized);
}

function numberValue(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function statusLabel(row: PlannerRow) {
  if (row.isNew || row.editPlanId) return "Belum Disimpan";
  if (row.executionStatus === "cancel") return "Dibatalkan";
  if (row.executionStatus && ["FINISHED_PENDING_VALIDATION", "VALIDATED"].includes(row.executionState)) return row.execution;
  if (row.executionState === "RUNNING") return "Berjalan";
  if (row.executionState === "HOLD") return "Jeda";
  if (row.executionState === "FINISHED_PENDING_VALIDATION") return "Selesai";
  if (row.executionState === "VALIDATED") return "Tervalidasi";
  return row.approval;
}

function joinDistinct(values: Array<string | null | undefined>) {
  return [...new Set(values.map((value) => value?.trim()).filter(Boolean) as string[])].join(" · ");
}

function isTextEditingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement && ["checkbox", "radio"].includes(target.type)) return false;
  const tagName = target.tagName.toLowerCase();
  return target.isContentEditable || tagName === "input" || tagName === "textarea" || tagName === "select";
}

function optionDisplayName(option: SmartSelectOption | undefined) {
  if (!option) return "";
  const parts = option.label.split(" · ");
  if (parts[0] === "Normal" || parts[0] === "Lembur") return parts[1] ?? option.label;
  if (parts[0] === "Tambahan") return parts[1] ?? option.label;
  return option.label;
}

function reportMonthTitle(value: string) {
  const date = value ? new Date(`${value}T00:00:00`) : new Date();
  return new Intl.DateTimeFormat("id-ID", {
    month: "long",
    year: "numeric",
  }).format(Number.isNaN(date.getTime()) ? new Date() : date).toUpperCase();
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function printTeamColor(team: string) {
  const normalized = team.toUpperCase();
  if (normalized.includes("BODY WORK")) return { background: "#f47c2c", color: "#111827" };
  if (normalized.includes("BODY PAINT")) return { background: "#d98795", color: "#111827" };
  if (normalized.includes("MECHANIC")) return { background: "#ef7373", color: "#111827" };
  if (normalized.includes("INTERIOR")) return { background: "#f5c95c", color: "#111827" };
  if (normalized.includes("CHROME")) return { background: "#9fb7c9", color: "#111827" };
  return { background: "#73c7df", color: "#111827" };
}

function buildReportTableHtml(rows: PlannerRow[], meta: { date: string; kp: string; qa: string }) {
  const title = `MONITORING PLAN & ACTUAL KINERJA HARIAN ALL TEAM ( ${reportMonthTitle(meta.date)} ) - Google Spreadsheet`;
  const sortedRows = [...rows].sort(compareJobPlanRows);
  const body = sortedRows.map((row) => {
    const color = printTeamColor(row.divisionName);
    return `
    <tr>
      <td class="team-cell" style="background:${color.background};color:${color.color}">${escapeHtml(row.divisionName)}</td>
      <td>${escapeHtml(row.employeeName)}</td>
      <td>${escapeHtml(row.unitName)}</td>
      <td>${escapeHtml(row.panelName)}</td>
      <td>${escapeHtml(row.jobDescription)}</td>
      <td>${escapeHtml(row.instructionText || "")}</td>
      <td>${escapeHtml(row.targetTotalText)}</td>
      <td>${escapeHtml(row.remainingText)}</td>
      <td>${escapeHtml(row.startTime)}</td>
      <td>${escapeHtml(row.finishTime)}</td>
      <td>${escapeHtml(row.durationText)}</td>
    </tr>
    `;
  }).join("");

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: A4 landscape; margin: 8mm; }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    body { font-family: Arial, sans-serif; color: #111827; font-size: 8.5px; }
    .titlebar {
      position: relative;
      margin-bottom: 5px;
      background: #075f75;
      color: #fff;
      padding: 8px 44px;
      text-align: center;
      font-size: 14px;
      font-weight: 800;
      letter-spacing: .02em;
    }
    .titlebar img { position: absolute; left: 10px; top: 5px; width: 24px; height: 24px; object-fit: contain; }
    .date-title { margin: 0 0 6px; color: #ff0000; text-align: center; font-size: 13px; font-weight: 800; }
    .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 6px; font-size: 9px; }
    table { width: 100%; border-collapse: collapse; }
    th { border: 1px solid #13aee0; background: #75c9dd; color: #000; padding: 5px 4px; text-align: center; font-size: 8px; font-weight: 800; }
    th.plan-group { background: #75c9dd; }
    th.target-today { background: #339638; color: #fff; }
    td { border: 1px solid #62c4e8; padding: 4px 3px; vertical-align: middle; }
    td:nth-child(8) { background: #0878bd; color: #fff; font-weight: 800; text-align: center; }
    td:nth-child(9), td:nth-child(10), td:nth-child(11) { text-align: center; font-weight: 700; }
    td:nth-child(11) { background: #339638; color: #fff; }
    .team-cell { font-weight: 800; text-align: center; }
  </style>
</head>
<body>
  <div class="titlebar">
    <img src="/favicon.ico" alt="" />
    MONITORING LAPORAN PLAN & ACTUAL KINERJA HARIAN ALL TEAM
  </div>
  <p class="date-title">JOB DESCRIPTIONS : ${escapeHtml(formatReportDate(meta.date))}</p>
  <div class="meta">
    <div><strong>Tanggal:</strong> ${escapeHtml(formatReportDate(meta.date))}</div>
    <div><strong>KP:</strong> ${escapeHtml(meta.kp || "Semua KP")}</div>
    <div><strong>QA:</strong> ${escapeHtml(meta.qa || "Semua QA")}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th rowspan="2">TEAM</th>
        <th rowspan="2">PERSONIL</th>
        <th rowspan="2">NAMA UNIT</th>
        <th rowspan="2">NAMA PANEL / PART</th>
        <th rowspan="2">JOB DESCRIPTION</th>
        <th rowspan="2">INSTRUKSI / SPOK</th>
        <th colspan="4" class="plan-group">PLAN</th>
        <th rowspan="2" class="target-today">TARGET</th>
      </tr>
      <tr>
        <th>TARGET AWAL</th>
        <th>SISA TARGET AWAL</th>
        <th>START</th>
        <th>FINISH</th>
      </tr>
    </thead>
    <tbody>${body || `<tr><td colspan="12">Belum ada data.</td></tr>`}</tbody>
  </table>
</body>
</html>`;
}

function sameApprovalStage(rows: PlannerRow[]) {
  const first = rows[0]?.approvalState;
  return Boolean(first) && rows.every((row) => row.approvalState === first);
}

const lastDraftEntryFields = new Set(["durationText"]);

function RejectReasonDialog({
  count,
  stage,
  isSaving,
  onCancel,
  onSubmit,
}: {
  count: number;
  stage: string;
  isSaving: boolean;
  onCancel: () => void;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const trimmedReason = reason.trim();

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-4 backdrop-blur-[1px]">
      <div role="dialog" aria-modal="true" aria-labelledby="job-plan-reject-title" className="w-full max-w-md border border-border bg-card p-4 shadow-2xl">
        <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">Tolak Approval</p>
        <h2 id="job-plan-reject-title" className="mt-1 text-[16px] font-semibold text-foreground">Tolak {count} rencana?</h2>
        <p className="mt-2 text-[13px] text-muted-foreground">Tahap: {stage}. Alasan wajib diisi.</p>
        <textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          className="mt-3 min-h-28 w-full border border-border bg-background p-3 text-[13px] text-foreground outline-none focus:border-primary/50"
          placeholder="Tulis alasan reject"
          autoFocus
        />
        <div className="mt-4 flex justify-end gap-2 border-t border-border pt-3">
          <ActionButton onClick={onCancel} disabled={isSaving}>Batal</ActionButton>
          <ActionButton variant="danger" onClick={() => onSubmit(trimmedReason)} disabled={!trimmedReason || isSaving}>
            {isSaving ? "Menyimpan..." : "Tolak"}
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

function SearchSelectField({
  label,
  value,
  options,
  placeholder,
  onChange,
  allowCustom = false,
  disabled = false,
  className = "",
}: {
  label: string;
  value: string;
  options: SmartSelectOption[];
  placeholder: string;
  onChange: (value: string) => void;
  allowCustom?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const inputId = useId();
  const selectedLabel = allowCustom ? value : options.find((option) => option.value === value)?.label ?? "";
  const [query, setQuery] = useState(selectedLabel);
  const [open, setOpen] = useState(false);
  const [isFiltering, setIsFiltering] = useState(false);
  const blurTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery(selectedLabel);
      setIsFiltering(false);
    }
  }, [open, selectedLabel]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
  }, []);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleOptions = (isFiltering && normalizedQuery
    ? options.filter((option) =>
      option.label.toLowerCase().includes(normalizedQuery)
      || option.value.toLowerCase().includes(normalizedQuery)
      || (option.code ?? "").toLowerCase().includes(normalizedQuery)
    )
    : options
  ).slice(0, 12);

  const selectOption = (option: SmartSelectOption) => {
    onChange(allowCustom ? option.label : option.value);
    setQuery(option.label);
    setIsFiltering(false);
    setOpen(false);
  };

  return (
    <div className={`relative block text-[11px] text-muted-foreground ${className}`}>
      <label htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        value={open ? query : selectedLabel}
        disabled={disabled}
        onFocus={(event) => {
          if (disabled) return;
          if (blurTimerRef.current !== null) {
            window.clearTimeout(blurTimerRef.current);
            blurTimerRef.current = null;
          }
          setOpen(true);
          setIsFiltering(false);
          setQuery(selectedLabel);
          event.currentTarget.select();
        }}
        onBlur={() => {
          blurTimerRef.current = window.setTimeout(() => {
            setOpen(false);
            setIsFiltering(false);
          }, 120);
        }}
        onChange={(event) => {
          if (disabled) return;
          const nextValue = event.target.value;
          setIsFiltering(true);
          setQuery(nextValue);
          if (allowCustom) {
            onChange(nextValue);
          } else if (nextValue.trim() === "") {
            onChange("");
          }
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "Escape") {
            if (open) { event.preventDefault(); event.stopPropagation(); }
            setOpen(false);
            setIsFiltering(false);
            setQuery(selectedLabel);
            return;
          }
          if (event.key === "Enter" && open) {
            event.preventDefault();
            if (isFiltering && normalizedQuery && visibleOptions[0]) {
              selectOption(visibleOptions[0]);
            } else if (allowCustom || !normalizedQuery) {
              setOpen(false);
              setIsFiltering(false);
            }
            return;
          }
          if (event.key === "Tab" && open && isFiltering && normalizedQuery && visibleOptions[0]) {
            selectOption(visibleOptions[0]);
          }
        }}
        className="mt-1 min-h-11 w-full border border-border bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-40"
        placeholder={placeholder}
      />
      {open && !disabled ? (
        <div className="absolute left-0 right-0 top-full z-[95] mt-1 max-h-56 overflow-y-auto border border-border bg-card shadow-xl">
          {visibleOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectOption(option)}
              className="block min-h-11 w-full border-b border-border px-3 py-2 text-left text-sm text-foreground last:border-b-0 hover:bg-muted"
            >
              {option.label}
            </button>
          ))}
          {visibleOptions.length === 0 ? <div className="px-2 py-2 text-[12px] text-muted-foreground">{allowCustom ? "Nama baru akan dibuat saat disimpan." : "Tidak ada pilihan."}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

export function AdditionalJobDialog({
  value, divisionOptions, unitOptions, panelOptions, jobTypeOptions, employeeOptions,
  countdowns, supplemental, requestKind, requestReason, replacesPlanId, replacedJobDescription,
  canCreatePanel, ownRequestsOnly, error, onRetryOptions, onReasonChange, onKindChange, onChange,
  nonTechnicalOnly = false,
  onDivisionChange, onUnitChange, onTimeChange, onPanelCreated, onCancel, onSubmit,
}: {
  value: AdditionalJobFormState;
  divisionOptions: SmartSelectOption[]; unitOptions: SmartSelectOption[];
  panelOptions: JobPlanPanelOption[]; jobTypeOptions: SmartSelectOption[]; employeeOptions: SmartSelectOption[];
  countdowns: JobPlanCountdownOption[]; supplemental: boolean; requestKind: string; requestReason: string;
  replacesPlanId?: string | null; replacedJobDescription?: string | null;
  canCreatePanel: boolean; ownRequestsOnly: boolean; error: string | null;
  nonTechnicalOnly?: boolean;
  onRetryOptions?: () => void;
  onReasonChange: (value: string) => void; onKindChange: (value: string) => void;
  onChange: (value: Partial<AdditionalJobFormState>) => void;
  onDivisionChange: (value: string) => void; onUnitChange: (value: string) => void;
  onTimeChange: (patch: { startTime?: string; finishTime?: string }) => void;
  onPanelCreated: (record: UnitPanelRecord, path?: string) => void; onCancel: () => void; onSubmit: () => void;
}) {
  const [addingPart, setAddingPart] = useState(false);
  const [partName, setPartName] = useState("");
  const [partNotes, setPartNotes] = useState("");
  const [partComponent, setPartComponent] = useState(value.componentName);
  const [partSection, setPartSection] = useState("");
  const [partNewSection, setPartNewSection] = useState(false);
  const [partNumber, setPartNumber] = useState("");
  const [partPlacement, setPartPlacement] = useState<"new" | "child">("new");
  const [parentId, setParentId] = useState("");
  const [records, setRecords] = useState<UnitPanelRecord[] | null>(null);
  const [partError, setPartError] = useState<string | null>(null);
  const [partBusy, setPartBusy] = useState(false);
  const [createdPart, setCreatedPart] = useState<UnitPanelRecord | null>(null);
  const partLoadSequence = useRef(0);
  const partIntent = useRef(createCommandIntent());
  const selected = countdowns.find((item) => item.value === value.coreId);
  const fromCountdown = supplemental && !value.isNonTechnicalJob && value.source === "existing";
  const windowMinutes = jobPlanWindowMinutes(value.startTime, value.finishTime);
  const rest = parseSmsDurationMinutes(value.breakText || "00:00", "Istirahat");
  const daily = windowMinutes !== null && rest.value !== null ? windowMinutes - rest.value : null;
  const field = "mt-1 min-h-11 w-full border border-border bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/50";
  const partParent = partPlacement === "child" ? records?.find(item => String(item.id) === parentId) ?? null : null;
  const partSections = uniqueByValue((records ?? []).filter(item => item.category === partComponent).map(item => ({ value: item.section, label: item.section })));
  const partComponents = uniqueByValue([...catalogComponentCodeSchema.options, ...(records ?? []).map(item => item.category).filter((category): category is string => Boolean(category))].map(category => ({ value: category, label: category })));

  useEffect(() => {
    partLoadSequence.current++;
    setAddingPart(false); setRecords(null); setPartBusy(false); setPartError(null); setCreatedPart(null);
    return () => { partLoadSequence.current++; };
  }, [value.carId]);

  async function openPart() {
    const sequence = ++partLoadSequence.current;
    if (!addingPart) {
      setParentId(value.panelId); setPartComponent(value.componentName);
      setPartPlacement("new"); setPartSection(""); setPartNewSection(false); setPartName(""); setPartNumber(""); setPartNotes("");
    }
    setRecords(null);
    setAddingPart(true); setPartBusy(true); setPartError(null);
    try {
      const result = await fetchUnitPanels("", value.carId);
      if (sequence !== partLoadSequence.current) return;
      if (!result.payload) throw new Error("Daftar induk belum dimuat. Coba lagi.");
      const flatten = (rows: UnitPanelRecord[]): UnitPanelRecord[] => rows.flatMap((row) => [row, ...flatten(row.children ?? [])]);
      const flat = flatten(result.payload.data.tree);
      setRecords(flat);
      const selectedPanel = flat.find(item => String(item.id) === value.panelId);
      setPartComponent(current => current || selectedPanel?.category || "");
      setPartSection(current => current || selectedPanel?.section || "");
    } catch (cause) { if (sequence === partLoadSequence.current) setPartError(cause instanceof Error ? cause.message : "Daftar panel/part belum dimuat."); }
    finally { if (sequence === partLoadSequence.current) setPartBusy(false); }
  }

  async function savePart() {
    if (partBusy || records === null) return;
    if (partPlacement === "child" && !partParent) { setPartError("Pilih panel/part induk terlebih dahulu."); return; }
    if (partPlacement === "new" && (!partComponent.trim() || !partSection.trim())) { setPartError("Pilih komponen dan isi bagian terlebih dahulu."); return; }
    let input;
    try {
      input = buildUnitPanelCreateInput({ name: partName.trim(), parentId: partParent?.id ?? null,
        category: partComponent, section: partSection, partNumber, qty: "1", initialCondition: "BEKAS", currentStatus: "UNKNOWN", notes: partNotes }, partParent);
    } catch { setPartError("Isi nama panel/part (maksimal 100 karakter), bagian (maksimal 50), dan nomor part (maksimal 100)."); return; }
    const key = partIntent.current.key({ unitId: value.carId, ...input });
    setPartBusy(true); setPartError(null);
    try {
      const result = await createUnitPanel(value.carId, { ...input, operationKey: key, businessEventKey: key });
      if (!result.success) throw new Error(result.message);
      onPanelCreated(result.result, jobPlanPanelPath([...records, result.result], result.result));
      setCreatedPart(result.result);
      if (!value.initialFinding.trim() && partNotes.trim()) onChange({ initialFinding: partNotes.trim() });
      setAddingPart(false); setPartName(""); setPartNotes(""); setParentId(""); partIntent.current.reset();
    } catch (cause) { setPartError(cause instanceof Error ? cause.message : "Part belum tersimpan. Coba lagi."); }
    finally { setPartBusy(false); }
  }

  return <Dialog.Root open onOpenChange={(open) => { if (!open && !partBusy) onCancel(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/55" />
      <Dialog.Content onEscapeKeyDown={(event) => { if (partBusy || (event.target instanceof Element && event.target.closest("[data-panel-picker-open]"))) event.preventDefault(); }} onInteractOutside={(event) => event.preventDefault()}
        className="fixed left-1/2 top-1/2 z-[81] flex max-h-[92dvh] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col border border-border bg-background shadow-xl">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div><Dialog.Title className="text-base font-semibold">{!supplemental ? "Jobdesc tambahan" : replacesPlanId ? "Ganti tugas" : "Tambah tugas"}</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm text-muted-foreground">{!supplemental ? "Isi pekerjaan baru untuk Countdown, lalu tambahkan ke Plan. Countdown dibuat saat rencana disimpan." : replacesPlanId ? `Mengganti: ${replacedJobDescription || "tugas yang dipilih"}` : "Pilih pekerjaan, isi instruksi, lalu tentukan jamnya."}</Dialog.Description></div>
          <Dialog.Close disabled={partBusy} aria-label="Tutup form" className="h-11 w-11 shrink-0 border border-border">×</Dialog.Close>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto p-4">
          {error ? <div><p role="alert" className="text-sm text-destructive">{error}</p>{onRetryOptions ? <ActionButton onClick={onRetryOptions}>Muat ulang pilihan</ActionButton> : null}</div> : null}
          <fieldset disabled={partBusy} className="space-y-4">
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={value.isNonTechnicalJob} disabled={nonTechnicalOnly} onChange={(event) => { setAddingPart(false); onChange({ isNonTechnicalJob: event.target.checked, source: event.target.checked || !supplemental ? "new" : "existing", coreId: "", jobTypeText: "" }); }} />Pekerjaan non-produksi (nonteknis)</label>
          <div className="grid gap-3 sm:grid-cols-2">
            <SearchSelectField label="Divisi" value={value.divisionId} options={divisionOptions} placeholder="Pilih divisi" onChange={onDivisionChange} disabled={ownRequestsOnly || Boolean(replacesPlanId)} />
            <SearchSelectField label="Pekerja" value={value.employeeId} options={employeeOptions} placeholder="Cari nama pekerja" onChange={(employeeId) => onChange({ employeeId })} disabled={ownRequestsOnly || Boolean(replacesPlanId)} />
          </div>
          <SearchSelectField label={value.isNonTechnicalJob ? "Unit (opsional)" : "Unit"} value={value.carId} options={value.isNonTechnicalJob ? [{ value: "", label: "Workshop" }, ...unitOptions] : unitOptions} placeholder={value.isNonTechnicalJob ? "Workshop" : "Cari nama unit"} onChange={(carId) => { onUnitChange(carId); setAddingPart(false); setRecords(null); setPartNotes(""); }} />
          {value.isNonTechnicalJob ? <p className="text-sm text-muted-foreground">Kosongkan unit untuk kegiatan di Workshop.</p> : null}
          {supplemental && !value.isNonTechnicalJob ? <div className="grid grid-cols-2 gap-2" role="group" aria-label="Pilih pekerjaan">
            {([['existing', 'Pekerjaan yang sudah ada'], ['new', 'Pekerjaan baru']] as const).map(([source, label]) => <button key={source} type="button" aria-pressed={value.source === source} onClick={() => { setAddingPart(false); onChange({ source }); }} className={`min-h-11 border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-primary ${value.source === source ? "border-primary bg-primary/10 text-app-accent-ink" : "border-border"}`}>{label}</button>)}
          </div> : null}
          {fromCountdown ? <>
            <SearchSelectField label="Cari pekerjaan / panel / part" value={value.coreId} options={countdowns.map((item) => ({ value: item.value, label: `${item.jobName || item.label} · ${item.panelName || "-"}` }))} placeholder={value.carId ? "Cari pekerjaan yang akan dikerjakan" : "Pilih unit dulu"} disabled={!value.carId} onChange={(coreId) => onChange({ coreId })} />
            {selected ? <p className="border-l-2 border-primary pl-3 text-sm">{selected.panelName} · Sisa {minutesToDuration(Math.round(selected.remainingHours * 60))} jam</p> : <p className="text-sm text-muted-foreground">Belum ada pekerjaan yang cocok? Pilih Pekerjaan baru.</p>}
          </> : <>
            {value.isNonTechnicalJob ? <SearchSelectField label="Panel / part yang sudah ada (opsional)" value={value.panelId} options={panelOptions.map(item => ({ value: item.value, label: [item.componentName, item.panelName, item.partName].filter((name, index, names) => name && names.indexOf(name) === index).join(" / ") }))} placeholder="Cari panel atau part" disabled={!value.carId} onChange={panelId => { const panel = panelOptions.find(item => item.value === panelId); onChange({ panelId, panelName: panel?.panelName ?? "", partName: panel?.partName ?? "", componentName: panel?.componentName ?? "" }); }} /> : !addingPart ? <JobPlanPanelPicker key={value.carId} unitId={value.carId} value={value.panelId} selectedLabel={panelOptions.find(item => item.value === value.panelId)?.label || [value.componentName, value.panelName, value.partName].filter((name, index, names) => name && names.indexOf(name) === index).join(" / ")}
            fallbackOptions={panelOptions.map(item => ({ value: item.value, label: item.label }))} onFallbackSelect={panelId => { const panel = panelOptions.find(item => item.value === panelId); if (panel) onChange({ panelId, panelName: panel.panelName ?? "", partName: panel.partName ?? "", componentName: panel.componentName ?? "" }); }} onSelect={(record, path) => {
              onPanelCreated(record, path);
              onChange({ panelId: String(record.id), panelName: record.section, partName: record.name, componentName: record.category ?? "" });
            }} /> : null}
            {value.isNonTechnicalJob ? <label className="block text-sm">Keterangan panel / lokasi (opsional)<input value={value.panelCustomNote} maxLength={150} onChange={(event) => onChange({ panelCustomNote: event.target.value })} className={field} placeholder="Contoh: ruang training" /></label> : null}
            {!value.isNonTechnicalJob && canCreatePanel && value.carId && !addingPart ? <button type="button" onClick={() => void openPart()} className="min-h-11 text-sm text-app-accent-ink underline underline-offset-4">+ Tambah panel / part yang belum ada</button> : null}
            {addingPart ? <div className="space-y-3 border border-border p-3">
              <p className="text-sm font-medium">Panel / part baru · {unitOptions.find(item => item.value === value.carId)?.label}</p>
              <p className="text-sm text-muted-foreground">Disimpan langsung ke Panel/Part unit ini, lalu dipilih untuk pekerjaan.</p>
              {partError ? <p role="alert" className="text-sm text-destructive">{partError}</p> : null}
              {partBusy ? <p role="status" className="text-sm text-muted-foreground">{records === null ? "Memuat susunan panel/part..." : "Menyimpan panel/part..."}</p> : null}
              <div className="grid min-w-0 items-start gap-3 sm:grid-cols-3">
                <label className="min-w-0 text-sm">Komponen<select aria-label="Komponen panel/part baru" className={field} value={partParent ? partParent.category ?? "" : partComponent} disabled={partPlacement === "child"} onChange={event => { setPartComponent(event.target.value); setPartSection(""); setPartNewSection(false); }}><option value="">Pilih komponen</option>{partComponents.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
                {partPlacement === "child" ? <label className="min-w-0 text-sm">Bagian<input aria-label="Bagian panel/part baru" readOnly value={partParent?.section ?? ""} className={field} placeholder="Mengikuti induk" /></label> : partSections.length > 5 && !partNewSection ? <SearchSelectField label="Bagian" value={partSection} options={partSections} allowCustom disabled={!partComponent} placeholder="Cari atau ketik bagian" onChange={setPartSection} /> : <label className="min-w-0 text-sm">Bagian
                  {partSections.length && !partNewSection ? <select aria-label="Bagian panel/part baru" value={partSections.some(item => item.value === partSection) ? partSection : ""} className={field} disabled={!partComponent} onChange={event => { if (event.target.value === "__new__") { setPartNewSection(true); setPartSection(""); } else setPartSection(event.target.value); }}><option value="">Pilih bagian</option>{partSections.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}<option value="__new__">+ Bagian baru</option></select> : <input aria-label="Bagian panel/part baru" value={partSection} maxLength={50} disabled={!partComponent} onChange={event => setPartSection(event.target.value)} className={field} placeholder="Ketik nama bagian" />}
                  {partNewSection && partSections.length ? <button type="button" className="min-h-11 text-sm underline" onClick={() => { setPartNewSection(false); setPartSection(""); }}>Pilih bagian yang ada</button> : null}
                </label>}
                <label className="min-w-0 text-sm">{partPlacement === "child" ? "Nama anak part/item" : "Nama panel/part/item"}<input aria-label="Nama panel/part/item" value={partName} maxLength={100} onChange={event => setPartName(event.target.value)} className={field} placeholder={partPlacement === "child" ? "Contoh: RH, LH, atau baut" : "Contoh: DOORTRIM"} /></label>
              </div>
              <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={partPlacement === "child"} onChange={event => setPartPlacement(event.target.checked ? "child" : "new")} />Jadikan anak dari panel/part yang sudah ada</label>
              {partPlacement === "child" ? <><JobPlanPanelPicker unitId={value.carId} value={parentId} label="Panel/part induk" records={records ?? undefined} selectedLabel={partParent ? jobPlanPanelPath(records ?? [], partParent) : ""} disabled={records === null} onSelect={record => setParentId(String(record.id))} /><p className="text-sm text-muted-foreground">Komponen dan bagian mengikuti induk. Isi nama anak part/item di atas.</p></> : null}
              <details><summary className="min-h-11 cursor-pointer py-3 text-sm">Nomor part (opsional)</summary><label className="block text-sm">Nomor part<input maxLength={100} value={partNumber} onChange={event => setPartNumber(event.target.value)} className={field} /></label></details>
              <label className="block text-sm">Hasil pendataan / keterangan (opsional)<textarea value={partNotes} maxLength={1000} disabled={partBusy} onChange={event => setPartNotes(event.target.value)} className={`${field} min-h-24 py-2`} placeholder="Tulis temuan dan langkah perbaikan yang perlu dibahas dengan KD." /></label>
              <div className="flex flex-wrap gap-2"><ActionButton disabled={partBusy} onClick={() => setAddingPart(false)}>Batal tambah part</ActionButton><ActionButton disabled={partBusy} onClick={() => records === null ? void openPart() : void savePart()}>{partBusy ? "Tunggu..." : records === null ? "Muat ulang panel/part" : "Simpan dan gunakan"}</ActionButton></div>
            </div> : null}
            {!addingPart && createdPart && String(createdPart.id) === value.panelId ? <p role="status" className="text-sm text-success">{createdPart.name} tersimpan di Panel/Part dan sudah dipilih untuk pekerjaan ini.</p> : null}
            {value.isNonTechnicalJob ? <label className="block text-sm">Aktivitas<input value={value.jobTypeText} maxLength={255} onChange={(event) => onChange({ jobTypeText: event.target.value })} className={field} placeholder="Contoh: training, pendataan, membuat plan" /></label> : <SearchSelectField label="Nama pekerjaan" value={value.jobTypeText} options={jobTypeOptions} allowCustom placeholder="Pilih atau ketik, contoh: Pemasangan" onChange={(jobTypeText) => onChange({ jobTypeText })} />}
          </>}
          <label className="block text-sm">Instruksi <textarea value={value.note} onChange={(event) => onChange({ note: event.target.value })} maxLength={1000} className={`${field} min-h-20 py-2`} placeholder="Apa yang perlu dikerjakan? Tulis rinciannya di sini." /></label>
          {!supplemental ? <>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">Target total pekerjaan (jam:menit)<input value={value.targetText} onChange={(event) => onChange({ targetText: event.target.value })} onBlur={(event) => { const parsed = normalizeSmsDurationText(event.target.value, "Target total"); if (parsed.value) onChange({ targetText: parsed.value }); }} className={field} placeholder="Kosong = target hari ini" /></label>
              <label className="text-sm">Batas penyelesaian<input type="date" value={value.deadlineDate} onChange={(event) => onChange({ deadlineDate: event.target.value })} className={field} /></label>
            </div>
            <label className="block text-sm">Temuan awal (opsional)<textarea value={value.initialFinding} maxLength={1000} onChange={(event) => onChange({ initialFinding: event.target.value })} className={`${field} min-h-16 py-2`} /></label>
          </> : null}
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm">Jam mulai <input type="time" value={value.startTime} onChange={(event) => onTimeChange({ startTime: event.target.value })} className={field} /></label>
            <label className="text-sm">Jam selesai <input type="time" value={value.finishTime} onChange={(event) => onTimeChange({ finishTime: event.target.value })} className={field} /></label>
          </div>
          <p role="status" className="text-sm font-medium">Target hari ini: {daily !== null && daily > 0 ? minutesToDuration(daily) : "-"} jam <span className="font-normal text-muted-foreground">(istirahat {value.breakText})</span></p>
          {supplemental ? <>
            {replacesPlanId ? <label className="block text-sm">Jenis perubahan<select value={requestKind} onChange={(event) => onKindChange(event.target.value)} className={field}><option>Penggantian</option><option>Peralihan</option></select></label> : null}
            <label className="block text-sm">Alasan {replacesPlanId ? "mengganti tugas" : "menambah tugas"}{value.isNonTechnicalJob && !replacesPlanId ? " (opsional)" : ""}<textarea value={requestReason} onChange={(event) => onReasonChange(event.target.value)} maxLength={350} className={`${field} min-h-16 py-2`} placeholder="Contoh: menunggu bahan, lanjut pekerjaan lain" /></label>
          </> : null}
          {supplemental ? <details><summary className="min-h-11 cursor-pointer py-3 text-sm text-muted-foreground">Pengaturan lain (opsional)</summary><div className="grid gap-3 sm:grid-cols-2">
            {value.source === "new" ? <label className="text-sm">Target total pekerjaan (jam:menit)<input value={value.targetText} onChange={(event) => onChange({ targetText: event.target.value })} onBlur={(event) => { const parsed = normalizeSmsDurationText(event.target.value, "Target total"); if (parsed.value) onChange({ targetText: parsed.value }); }} className={field} placeholder="Kosong = target hari ini" /></label> : null}

            <label className="text-sm">Batas penyelesaian<input type="date" value={value.deadlineDate} onChange={(event) => onChange({ deadlineDate: event.target.value })} className={field} /></label>
            {value.source === "new" && !value.isNonTechnicalJob ? <label className="text-sm sm:col-span-2">Temuan awal (opsional)<textarea value={value.initialFinding} maxLength={1000} onChange={event => onChange({ initialFinding: event.target.value })} className={`${field} min-h-16 py-2`} /></label> : null}
          </div></details> : null}
          </fieldset>
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-border px-4 py-3"><ActionButton disabled={partBusy} onClick={onCancel}>Batal</ActionButton><ActionButton variant="primary" disabled={partBusy || addingPart} onClick={onSubmit}>Tambah ke rencana</ActionButton></div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function JobPlanPlannerShell({
  userId,
  canCreate: canCreateTechnical,
  canCreateNonTechnical = false,
  canApprove,
  canReduceTarget = false,
  canRequestRevision = false,
  supplemental = false,
  ownRequestsOnly: suppliedOwnRequestsOnly = false,
  initialCoreId,
  initialReplan = false,
  initialCreate = false,
  initialEmployeeId = null,
  initialCarId = null,
  initialDivisionId = null,
  replacesPlanId = null,
  replacedJobDescription = null,
  canCreatePanel = false,
  initialDate,
  initialMode,
  initialWorkMode,
  initialDraftRows = emptyDraftRows,
  defaultDivisionName = null,
  countdowns,
  employees,
  divisions,
  panels,
  jobTypes,
}: JobPlanPlannerShellProps) {
  const canCreate = canCreateTechnical || canCreateNonTechnical;
  const selfNonTechnicalOnly = !supplemental && !canCreateTechnical && canCreateNonTechnical;
  const ownRequestsOnly = suppliedOwnRequestsOnly || selfNonTechnicalOnly;
  const router = useRouter();
  const [requestKind, setRequestKind] = useState(replacesPlanId ? "Penggantian" : "Tambahan");
  const [countdownOverrides, setCountdownOverrides] = useState<Record<string, { targetTotalHours: number; remainingHours: number; availablePlanHours: number }>>({});
  const [targetReductionDialog, setTargetReductionDialog] = useState<{
    countdown: CountdownDetail;
    plan?: { planId: string; expectedVersion: number; plannedMinutes: number | null };
  } | null>(null);
  const [extensionCountdown, setExtensionCountdown] = useState<CountdownDetail | null>(null);
  const countdownActionRequest = useRef(0);
  const [loadingReductionPlanId, setLoadingReductionPlanId] = useState<string | null>(null);
  const [requestReason, setRequestReason] = useState("");
  const [items, setItems] = useState<JobPlanRuntimeReadItem[]>([]);
  const [sharedDraftRows, setSharedDraftRows] = useState(initialDraftRows);
  const [loadedCountdowns, setLoadedCountdowns] = useState<JobPlanCountdownOption[]>([]);
  const [issuedPlanIds, setIssuedPlanIds] = useState<string[]>([]);
  const [localDraftsReady, setLocalDraftsReady] = useState(false);
  const localDraftKey = `job-plan-drafts:${userId}:${supplemental ? "additional" : "normal"}:${replacesPlanId ?? ""}`;
  const [drafts, setDrafts] = useState<JobPlanRuntimePlannerDraft[]>(() => {
    const context = countdowns.find((item) => item.value === initialCoreId);
    if (!canCreateTechnical || !initialReplan || !context || !isJobPlanCountdownPlannable(context)) return [];
    const employeeId = employees.some((item) => item.value === initialEmployeeId && item.divisionId === context.divisionId) ? initialEmployeeId! : "";
    return [createReplanJobPlanDraft(context, employeeId, initialDate ?? toLocalDateValue())];
  });
  const [instructionTarget, setInstructionTarget] = useState<{ clientId: string; coreId: string } | null>(() => drafts[0] ? { clientId: drafts[0].clientId, coreId: drafts[0].coreId } : null);
  const [editDrafts, setEditDrafts] = useState<Array<JobPlanRuntimePlannerDraft & { editPlanId: string; editVersion: number }>>([]);
  const [gridApi, setGridApi] = useState<GridApi<PlannerRow> | null>(null);
  const [isSheetOpen, setIsSheetOpen] = useState(() => canCreateTechnical && !supplemental && initialCreate && initialReplan && drafts.length > 0);
  const [sheetDate, setSheetDate] = useState(initialDate ?? toLocalDateValue());
  const plannerRootRef = useRef<HTMLDivElement>(null);
  const sheetHeadingRef = useRef<HTMLHeadingElement>(null);
  const sheetLaunchButtonRef = useRef<HTMLButtonElement>(null);
  const listFiltersRef = useRef<ReturnType<GridApi<PlannerRow>["getFilterModel"]> | null>(null);
  const [mode, setMode] = useState<PlannerMode>(() => initialPlannerMode(initialMode));
  const [isLoading, setIsLoading] = useState(true);
  const loadSequence = useRef(0);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelectedRows] = useState<PlannerRow[]>([]);
  const [contextRowId, setContextRowId] = useState<string | null>(null);
  const [removedSharedDraftIds, setRemovedSharedDraftIds] = useState<string[]>([]);
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [dateFilter, setDateFilter] = useState(initialDate ?? toLocalDateValue());
  const [kpFilter, setKpFilter] = useState("");
  const [qaFilter, setQaFilter] = useState("");
  const [divisionFilter, setDivisionFilter] = useState(defaultDivisionName ?? "");
  const [statusFilter, setStatusFilter] = useState("");
  const [workModeFilter, setWorkModeFilter] = useState<JobPlanMode>(() => initialWorkModeFilter(initialWorkMode));
  const [additionalJobOpen, setAdditionalJobOpen] = useState(supplemental && canCreate);
  const hasUnsavedChangesRef = useRef(false);
  const [additionalJobForm, setAdditionalJobForm] = useState<AdditionalJobFormState>({
    source: selfNonTechnicalOnly || !supplemental ? "new" : "existing",
    coreId: "",
    isNonTechnicalJob: selfNonTechnicalOnly,
    divisionId: initialDivisionId || String(employees.find((item) => item.value === (ownRequestsOnly ? userId : initialEmployeeId))?.divisionId ?? divisions.find((item) => item.label === defaultDivisionName)?.value ?? ""),
    carId: initialCarId ?? "",
    componentName: "",
    panelName: "",
    partName: "",
    panelId: "",
    panelCustomNote: "",
    jobTypeText: "",
    employeeId: ownRequestsOnly ? userId : initialEmployeeId ?? "",
    jobDescription: "",
    targetText: "",
    deadlineDate: "",
    breakText: minutesToDuration(jobPlanBreakMinutesForWindow(initialDate ?? toLocalDateValue(), "08:00", "17:00")),
    startTime: "08:00",
    finishTime: "17:00",
    initialFinding: "",
    note: "",
  });
  const [lazyEmployees, setLazyEmployees] = useState<Record<string, JobPlanEmployeeOption[]>>({});
  const [lazyUnitOptions, setLazyUnitOptions] = useState<Record<string, Array<{ value: string; label: string; unitName: string }>>>({});
  const [lazyPanels, setLazyPanels] = useState<Record<string, JobPlanPanelOption[]>>({});
  const [lazyJobs, setLazyJobs] = useState<Record<string, JobPlanCountdownOption[]>>({});
  const sweetAlert = useSweetAlert();
  const lastNotifiedErrorRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const inFlightOptionKeysRef = useRef(new Set<string>());
  const failedOptionKeysRef = useRef(new Set<string>());
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    try {
      const restored = restoreLocalJobPlanDrafts(window.localStorage.getItem(localDraftKey))
        .filter((row) => !selfNonTechnicalOnly || (row.isNonTechnicalJob && row.employeeId === userId));
      setDrafts((current) => current.length ? current : restored);
    } catch {
      setError("Isian lokal belum dapat dipulihkan. Isian baru tetap bisa disimpan ke server.");
    }
    setLocalDraftsReady(true);
  }, [localDraftKey, selfNonTechnicalOnly, userId]);
  useEffect(() => {
    if (!localDraftsReady) return;
    try {
      if (drafts.length) window.localStorage.setItem(localDraftKey, JSON.stringify(drafts));
      else window.localStorage.removeItem(localDraftKey);
    } catch {
      setError("Isian masih ada di layar, tetapi belum tersimpan di perangkat. Simpan sebelum menutup halaman.");
    }
  }, [drafts, localDraftKey, localDraftsReady]);
  useEffect(() => {
    if (!error) {
      lastNotifiedErrorRef.current = null;
      return;
    }
    if (lastNotifiedErrorRef.current === error) return;
    lastNotifiedErrorRef.current = error;
    sweetAlert.notifyWarning("Job Plan belum lengkap", error);
  }, [error, sweetAlert.notifyWarning]);
  useEffect(() => {
    if (!isSheetOpen || !plannerRootRef.current) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    const siblings: Array<{ element: HTMLElement; inert: boolean }> = [];
    let element: HTMLElement | null = plannerRootRef.current;
    while (element && element !== document.body) {
      for (const sibling of Array.from(element.parentElement?.children ?? [])) {
        if (sibling !== element && sibling instanceof HTMLElement) {
          siblings.push({ element: sibling, inert: sibling.inert });
          sibling.inert = true;
        }
      }
      element = element.parentElement;
    }
    document.body.style.overflow = "hidden";
    sheetHeadingRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      siblings.forEach(({ element, inert }) => { element.inert = inert; });
      const returnTarget = sheetLaunchButtonRef.current ?? opener;
      if (returnTarget?.isConnected) returnTarget.focus();
    };
  }, [isSheetOpen]);

  useEffect(() => {
    if (!isSheetOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || additionalJobOpen || isSaving) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') || gridApi?.getEditingCells().length) return;
      if (isTextEditingTarget(event.target)) return;
      event.preventDefault();
      setIsSheetOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [additionalJobOpen, gridApi, isSaving, isSheetOpen]);

  useEffect(() => {
    if (!gridApi) return;
    if (isSheetOpen) {
      if (listFiltersRef.current === null) listFiltersRef.current = gridApi.getFilterModel();
      gridApi.setFilterModel(null);
    } else if (listFiltersRef.current) {
      gridApi.setFilterModel(listFiltersRef.current);
      listFiltersRef.current = null;
    }
    gridApi.deselectAll();
  }, [gridApi, isSheetOpen]);

  const activeCountdowns = useMemo(
    () => uniqueByValue([...loadedCountdowns, ...countdowns, ...Object.values(lazyJobs).flat()]).map((item) => {
      const override = countdownOverrides[item.value];
      return override ? { ...item, ...override } : item;
    }),
    [countdownOverrides, countdowns, lazyJobs, loadedCountdowns],
  );
  const selectedContext = useMemo(() => contextForCore(activeCountdowns, initialCoreId), [activeCountdowns, initialCoreId]);
  const instructionDraft = [...drafts, ...editDrafts].find((draft) => draft.clientId === instructionTarget?.clientId && draft.coreId === instructionTarget.coreId);
  const planableCountdowns = useMemo(() => activeCountdowns.filter(isJobPlanCountdownPlannable), [activeCountdowns]);
  const technicalDivisionOptions = useMemo(() => {
    const fromReferences = divisions
      .filter((item) => item.isTechnical === true || item.isTeknis === true)
      .map((item) => ({ value: item.value, label: item.label }));
    const fallback = [
      ...employees.map((item) => ({ value: String(item.divisionId ?? ""), label: item.divisionName ?? "" })),
      ...activeCountdowns.map((item) => ({ value: String(item.divisionId ?? ""), label: item.divisionName })),
    ];
    return uniqueByValue([...fromReferences, ...fallback].filter((item) => item.value && isOperationalDivisionLabel(item.label)));
  }, [activeCountdowns, divisions, employees]);

  function teamOptions(nonTechnical = false) {
    return nonTechnical ? toOptions(divisions) : technicalDivisionOptions;
  }

  function updateAdditionalJobForm(patch: Partial<AdditionalJobFormState>) {
    setAdditionalJobForm((current) => ({ ...current, ...patch, ...(ownRequestsOnly ? { employeeId: userId } : {}) }));
  }

  function unitsForDivision(divisionId: number | null) {
    const cached = lazyUnitOptions[String(divisionId ?? "all")];
    if (cached) return cached;
    return uniqueByValue(
      activeCountdowns
        .filter((item) => divisionId === null || item.divisionId === divisionId)
        .map((item) => ({ value: item.carId, label: item.unitName, unitName: item.unitName })),
    );
  }

  function divisionsForUnit(carId: string) {
    const divisions = new Set<number>();
    for (const item of activeCountdowns) {
      if (item.carId === carId && item.divisionId) divisions.add(item.divisionId);
    }
    for (const [key, units] of Object.entries(lazyUnitOptions)) {
      if (key === "all" || !units.some((unit) => unit.value === carId)) continue;
      const divisionId = numberValue(key);
      if (divisionId) divisions.add(divisionId);
    }
    return [...divisions];
  }

  function rowDivisionId(row: Partial<PlannerRow> | Partial<JobPlanRuntimePlannerDraft> | null | undefined) {
    return numberValue(row?.divisionId);
  }

  function rowCarId(row: Partial<PlannerRow> | Partial<JobPlanRuntimePlannerDraft> | null | undefined) {
    return String(row?.carId ?? "");
  }

  function rowPanelId(row: Partial<PlannerRow> | Partial<JobPlanRuntimePlannerDraft> | null | undefined) {
    return numberValue(row?.panelId);
  }

  function personOptions(row: Partial<PlannerRow> | Partial<JobPlanRuntimePlannerDraft> | null | undefined) {
    const divisionId = rowDivisionId(row);
    const cached = lazyEmployees[String(divisionId ?? "all")];
    const source = ownRequestsOnly ? employees.filter((item) => item.value === userId)
      : cached ?? employees.filter((item) => divisionId === null || item.divisionId === divisionId);
    return toOptions(source.filter((item) => !ownRequestsOnly || item.value === userId))
      .map((option) => ({ ...option, label: jobPlanEmployeeName(option.label, option.value) }));
  }

  function unitOptions(row: Partial<PlannerRow> | Partial<JobPlanRuntimePlannerDraft> | null | undefined) {
    return unitsForDivision(rowDivisionId(row));
  }

  function panelOptions(row: Partial<PlannerRow> | Partial<JobPlanRuntimePlannerDraft> | null | undefined) {
    const divisionId = rowDivisionId(row);
    const carId = rowCarId(row);
    return buildCountdownPanelOptions(activeCountdowns, { divisionId, carId });
  }

  function additionalJobOptions(row: Partial<PlannerRow> | Partial<JobPlanRuntimePlannerDraft> | null | undefined) {
    const divisionId = rowDivisionId(row);
    return jobTypes
      .filter((item) =>
        divisionId === null
        || item.divisionId === null
        || item.divisionId === divisionId
        || item.divisionParentId === divisionId
      )
      .map((item) => ({
        value: additionalJobValue(item.value),
        label: item.jobName ?? item.label,
        code: item.value,
      }));
  }

  function jobOptions(row: Partial<PlannerRow> | Partial<JobPlanRuntimePlannerDraft> | null | undefined) {
    const divisionId = rowDivisionId(row);
    const carId = rowCarId(row);
    const panelId = rowPanelId(row);
    const workMode = String(row?.workMode ?? "normal") as WorkMode;
    const modeLabel = workMode === "normal" ? "Normal" : "Lembur";
    const cacheKey = `${divisionId ?? "all"}:${carId}:${panelId ?? "all"}`;
    const sourceCountdowns = lazyJobs[cacheKey] ?? activeCountdowns;
    const countdownOptions = sourceCountdowns
      .filter((item) =>
        isJobPlanCountdownPlannable(item)
        && (divisionId === null || item.divisionId === divisionId)
        && (!carId || item.carId === carId)
        && (panelId === null || item.panelId === panelId)
      )
      .map((item) => ({
        value: item.value,
        label: `${modeLabel} · ${item.jobName ?? item.label} · ${minutesToDuration(Math.round((item.availablePlanHours ?? item.remainingHours) * 60))}`,
      }));
    return [...countdownOptions, ...additionalJobOptions(row)];
  }

  function additionalDialogDivisionId() {
    return numberValue(additionalJobForm.divisionId);
  }

  function changeAdditionalTeam(divisionId: string) {
    if (additionalJobForm.isNonTechnicalJob) {
      updateAdditionalJobForm({ divisionId, employeeId: ownRequestsOnly ? userId : "" });
      return;
    }
    const nextDivisionId = numberValue(divisionId);
    const unit = additionalJobForm.carId;
    const unitDivisions = unit ? divisionsForUnit(unit) : [];
    const unitFits = !unit || unitDivisions.length === 0 || (nextDivisionId !== null && unitDivisions.includes(nextDivisionId));

    updateAdditionalJobForm(unitFits
      ? { divisionId, employeeId: ownRequestsOnly ? userId : "", jobTypeText: "", coreId: "" }
      : { divisionId, employeeId: ownRequestsOnly ? userId : "", jobTypeText: "", coreId: "", carId: "", componentName: "", panelName: "", partName: "", panelId: "" });
  }

  function changeAdditionalUnit(carId: string) {
    if (additionalJobForm.isNonTechnicalJob) {
      updateAdditionalJobForm({ carId, panelId: "", panelName: "", partName: "", componentName: "" });
      return;
    }
    const candidates = divisionsForUnit(carId)
      .filter((divisionId) => teamOptions().some((option) => option.value === String(divisionId)));
    const inferredDivision = !additionalJobForm.divisionId && candidates.length === 1 ? String(candidates[0]) : "";

    updateAdditionalJobForm({
      carId,
      coreId: "",
      componentName: "",
      panelName: "",
      partName: "",
      panelId: "",
      ...(inferredDivision ? { divisionId: inferredDivision, employeeId: "", jobTypeText: "" } : {}),
    });
  }

  function changeAdditionalTime(patch: { startTime?: string; finishTime?: string }) {
    const next = { ...additionalJobForm, ...patch };
    setAdditionalJobForm({
      ...next,
      breakText: minutesToDuration(jobPlanBreakMinutesForWindow(isSheetOpen ? sheetDate : dateFilter, next.startTime, next.finishTime)),
    });
  }

  const additionalDialogUnitOptions = useMemo(
    () => unitsForDivision(additionalDialogDivisionId()),
    [additionalJobForm.divisionId, activeCountdowns, lazyUnitOptions],
  );

  const additionalDialogJobOptions = useMemo(
    () => additionalJobOptions({ divisionId: additionalDialogDivisionId() }),
    [additionalJobForm.divisionId, jobTypes],
  );
  const additionalDialogEmployeeOptions = useMemo(
    () => personOptions({ divisionId: additionalDialogDivisionId() }),
    [additionalJobForm.divisionId, employees, lazyEmployees],
  );

  const workModeOptions = useMemo<SmartSelectOption[]>(() => [
    { value: "normal", label: "Normal 08:00-17:00" },
    { value: "overtime", label: "Lembur 17:00-22:00" },
  ], []);

  useEffect(() => {
    function loadOption(
      cacheKey: string,
      fetchFn: () => Promise<{ success: boolean; message?: string; data: unknown[] }>,
      apply: (data: unknown[]) => void,
    ) {
      if (inFlightOptionKeysRef.current.has(cacheKey) || failedOptionKeysRef.current.has(cacheKey)) return;
      inFlightOptionKeysRef.current.add(cacheKey);
      void fetchFn()
        .then((result) => {
          if (!mountedRef.current) return;
          if (result.success) {
            failedOptionKeysRef.current.delete(cacheKey);
            apply(result.data);
          } else {
            failedOptionKeysRef.current.add(cacheKey);
            setError((current) => current ?? result.message ?? "Referensi pilihan Job Plan belum bisa dimuat.");
          }
        })
        .catch(() => {
          if (!mountedRef.current) return;
          failedOptionKeysRef.current.add(cacheKey);
          setError((current) => current ?? "Referensi pilihan Job Plan belum bisa dimuat.");
        })
        .finally(() => {
          inFlightOptionKeysRef.current.delete(cacheKey);
        });
    }

    if (additionalJobOpen && !lazyUnitOptions.all) {
      loadOption("units:all", () => fetchJobPlanOptions("units", {}), (data) => {
        setLazyUnitOptions((current) => ({ ...current, all: data as Array<{ value: string; label: string; unitName: string }> }));
      });
    }
    if (additionalJobOpen && additionalJobForm.carId && !lazyPanels[`all:${additionalJobForm.carId}`]) {
      const carId = additionalJobForm.carId;
      loadOption(`panels:all:${carId}`, () => fetchJobPlanOptions("panels", { unitId: carId }), (data) => {
        setLazyPanels((current) => ({ ...current, [`all:${carId}`]: uniqueByValue([...(data as JobPlanPanelOption[]), ...(current[`all:${carId}`] ?? [])]) }));
      });
    }
    if (additionalJobOpen && !additionalJobForm.isNonTechnicalJob && additionalJobForm.carId && additionalJobForm.divisionId && lazyPanels[`all:${additionalJobForm.carId}`]) {
      const { carId, divisionId } = additionalJobForm;
      const key = `form:${divisionId}:${carId}`;
      if (!lazyJobs[key]) loadOption(key, () => fetchJobPlanUnitJobs({ unitId: carId, divisionId: Number(divisionId) }, lazyPanels[`all:${carId}`].map((item) => Number(item.value))), (data) => {
        setLazyJobs((current) => ({ ...current, [key]: data as JobPlanCountdownOption[] }));
      });
    }
    const componentPanelKey = `all:${additionalJobForm.carId}:${additionalJobForm.componentName}`;
    if (additionalJobOpen && additionalJobForm.carId && additionalJobForm.componentName && !lazyPanels[componentPanelKey]) {
      const carId = additionalJobForm.carId;
      const componentName = additionalJobForm.componentName;
      loadOption(`panels:${componentPanelKey}`, () => fetchJobPlanOptions("panels", { unitId: carId, componentName }), (data) => {
        setLazyPanels((current) => ({ ...current, [componentPanelKey]: uniqueByValue([...(data as JobPlanPanelOption[]), ...(current[componentPanelKey] ?? [])]) }));
      });
    }
    const rowsForOptions = [
      ...drafts,
      ...editDrafts,
      additionalJobForm,
    ];

    const divisionIds = uniqueByValue(rowsForOptions
      .map((row) => ({ value: String(numberValue(row.divisionId) ?? ""), label: String(numberValue(row.divisionId) ?? "") }))
      .filter((item) => item.value))
      .map((item) => Number(item.value));
    const panelKeys = uniqueByValue(rowsForOptions
      .map((row) => {
        const divisionId = numberValue(row.divisionId);
        const carId = "carId" in row ? String(row.carId ?? "") : "";
        return { value: carId ? `${divisionId ?? "all"}:${carId}` : "", label: carId };
      })
      .filter((item) => item.value));
    const jobKeys = uniqueByValue(rowsForOptions.filter((row) => !row.isNonTechnicalJob)
      .map((row) => {
        const divisionId = numberValue(row.divisionId);
        const carId = "carId" in row ? String(row.carId ?? "") : "";
        const panelId = numberValue(row.panelId);
        return { value: carId && panelId ? `${divisionId ?? "all"}:${carId}:${panelId}` : "", label: carId };
      })
      .filter((item) => item.value));

    for (const divisionId of divisionIds) {
      const key = String(divisionId);
      if (!lazyEmployees[key]) {
        loadOption(`employees:${key}`, () => fetchJobPlanOptions("employees", { divisionId }), (data) => {
          setLazyEmployees((current) => ({ ...current, [key]: data as JobPlanEmployeeOption[] }));
        });
      }
      if (!lazyUnitOptions[key]) {
        loadOption(`units:${key}`, () => fetchJobPlanOptions("units", { divisionId }), (data) => {
          setLazyUnitOptions((current) => ({ ...current, [key]: data as Array<{ value: string; label: string; unitName: string }> }));
        });
      }
    }

    for (const item of panelKeys) {
      if (lazyPanels[item.value]) continue;
      const [divisionText, unitId] = item.value.split(":");
      const divisionId = divisionText === "all" ? null : Number(divisionText);
      loadOption(`panels:${item.value}`, () => fetchJobPlanOptions("panels", { divisionId, unitId }), (data) => {
        setLazyPanels((current) => ({ ...current, [item.value]: uniqueByValue([...(data as JobPlanPanelOption[]), ...(current[item.value] ?? [])]) }));
      });
    }

    for (const item of jobKeys) {
      if (lazyJobs[item.value]) continue;
      const [divisionText, unitId, panelText] = item.value.split(":");
      const divisionId = divisionText === "all" ? null : Number(divisionText);
      const panelId = Number(panelText);
      loadOption(`jobdesc:${item.value}`, () => fetchJobPlanOptions("jobdesc", { divisionId, unitId, panelId }), (data) => {
        setLazyJobs((current) => ({ ...current, [item.value]: data as JobPlanCountdownOption[] }));
      });
    }
  }, [additionalJobForm, additionalJobOpen, drafts, editDrafts, lazyEmployees, lazyJobs, lazyPanels, lazyUnitOptions]);

  function normalizeDraftSelection(row: JobPlanRuntimePlannerDraft): JobPlanRuntimePlannerDraft {
    let next = {
      ...row,
      urgent: supplemental || row.urgent,
      note: supplemental && !row.note.trim() && requestReason.trim() ? `[${requestKind}] ${requestReason.trim()}` : row.note,
    };
    if (next.isNonTechnicalJob) {
      return {
        ...next,
        jobTypeId: "",
        ...(ownRequestsOnly ? { employeeId: userId } : {}),
        startTime: next.startTime || startTimeForWorkMode(next.workMode),
        isOvertime: isOvertimeMode(next.workMode),
      };
    }
    const divisionOptionsForRow = teamOptions();
    if (next.divisionId !== null && !divisionOptionsForRow.some((option) => option.value === String(next.divisionId))) {
      next = { ...next, divisionId: null, carId: "", panelId: null, coreId: "", employeeId: "", jobDescription: "", initialFinding: "" };
    }

    const availableEmployees = personOptions(next);
    if (next.employeeId && !availableEmployees.some((option) => option.value === next.employeeId)) next.employeeId = "";

    const availableUnits = unitOptions(next);
    if (next.carId && !availableUnits.some((option) => option.value === next.carId)) {
      next = { ...next, carId: "", panelId: null, coreId: "", jobDescription: "", initialFinding: "" };
    }

    const availablePanels = panelOptions(next);
    const masterPanel = next.panelId === null ? null : [
      ...panels,
      ...Object.values(lazyPanels).flat(),
    ].find((option) => option.value === String(next.panelId) && (!option.carId || option.carId === next.carId));
    if (
      next.sourceType !== "additional"
      && next.panelId !== null
      && !availablePanels.some((option) => option.value === String(next.panelId))
    ) {
      next = { ...next, panelId: null, coreId: "", jobDescription: "", initialFinding: "" };
    }
    if (next.sourceType === "additional" && masterPanel && !next.panelName?.trim()) {
      next.panelName = masterPanel.panelName;
    }

    const availableJobs = jobOptions(next);
    if (next.coreId && !availableJobs.some((option) => option.value === next.coreId)) {
      next = { ...next, sourceType: "countdown", coreId: "", jobTypeId: "", jobTypeName: "", jobDescription: "", initialFinding: "" };
    }

    const countdown = contextForCore(activeCountdowns, next.coreId);
    const additionalJobTypeId = parseAdditionalJobValue(next.coreId);
    if (additionalJobTypeId) {
      const jobType = jobTypes.find((item) => item.value === additionalJobTypeId);
      next = {
        ...next,
        sourceType: "additional",
        jobTypeId: additionalJobTypeId,
        jobTypeName: "",
        jobDescription: next.jobDescription.trim() || jobType?.jobName || jobType?.label || "",
      };
    }
    if (countdown) {
      next = {
        ...next,
        sourceType: "countdown",
        jobTypeId: "",
        jobTypeName: "",
        divisionId: countdown.divisionId,
        carId: countdown.carId,
        panelId: countdown.panelId ?? null,
        jobDescription: next.jobDescription.trim() || [countdown.panelName, countdown.jobName ?? countdown.label, countdown.workDescription].filter(Boolean).join(" · "),
        isNonTechnicalJob: countdown.isTechnical === false,
      };
    }
    return {
      ...next,
      startTime: next.startTime || startTimeForWorkMode(next.workMode),
      isOvertime: isOvertimeMode(next.workMode),
    };
  }

  async function load(preserveError = false) {
    const sequence = ++loadSequence.current;
    setIsLoading(true);
    try {
      const coreId = mode === "hours" ? undefined : initialCoreId ?? undefined;
      const [result, draftsResult] = await Promise.all([
        mode === "hours" ? fetchJobPlanHoursRows(userId, dateFilter) : fetchJobPlanRuntimeList({
          userId, view: viewForMode(mode), date: dateFilter,
          coreId, workMode: workModeFilter,
        }),
        fetchJobPlanGrid("", { date: dateFilter, ...(coreId ? { coreId } : {}) }, "all"),
      ]);
      if (mode === "hours" && draftsResult.payload?.meta.hasNext) {
        const allDrafts = await fetchJobActualRows(dateFilter);
        if (!allDrafts.rows) throw new Error("Draft belum termuat lengkap.");
        draftsResult.payload.data = allDrafts.rows;
      }
      if (sequence !== loadSequence.current) return;
      if (draftsResult.payload) {
        setSharedDraftRows(draftsResult.payload.data.filter((row) => row.status === "DRAFT"));
        setLoadedCountdowns(draftsResult.payload.references.countdowns);
      }
      if (!result.success) setError(result.message);
      else {
        setItems(result.result.items);
        if (!draftsResult.payload) setError("Draft belum dapat dimuat ulang. Coba muat ulang daftar.");
        else if (!preserveError) setError(null);
      }
    } catch {
      if (sequence === loadSequence.current) setError("Daftar belum dapat dimuat ulang. Draft tetap tersimpan; coba lagi.");
    } finally {
      if (sequence === loadSequence.current) setIsLoading(false);
    }
  }

  useEffect(() => {
    setTargetReductionDialog(null);
    setExtensionCountdown(null);
    setLoadingReductionPlanId(null);
    void load();
    return () => { countdownActionRequest.current += 1; };
  }, [userId, initialCoreId, dateFilter, mode, workModeFilter]);

  useEffect(() => {
    hasUnsavedChangesRef.current = drafts.length > 0 || editDrafts.length > 0;
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!hasUnsavedChangesRef.current) return;
      event.preventDefault();
      event.returnValue = "Ada perubahan yang belum disimpan.";
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [drafts.length, editDrafts.length]);

  const rows = useMemo<PlannerRow[]>(() => {
    const runtimeRows = toJobPlanRuntimeDisplayRows(items, activeCountdowns, employees).map((row) => {
      const draft = editDrafts.find((item) => item.editPlanId === row.planId);
      return draft ? { ...draftToDisplay(draft, activeCountdowns, employees, divisions, panels, jobTypes), editPlanId: draft.editPlanId, editVersion: draft.editVersion } : row;
    });
    const runtimePlanIds = new Set(runtimeRows.map((row) => row.planId).filter(Boolean));
    const legacyDraftRows = toJobPlanDraftDisplayRows(sharedDraftRows, activeCountdowns, employees)
      .filter((row) => !runtimePlanIds.has(row.planId) && !removedSharedDraftIds.includes(row.sharedDraftId ?? ""))
      .map((row) => {
        const draft = editDrafts.find((item) => item.sharedDraftId === row.sharedDraftId);
        return draft ? draftToDisplay(draft, activeCountdowns, employees, divisions, panels, jobTypes) : row;
      });

    return [
      ...mergeJobPlanDraftDisplayRows(runtimeRows, legacyDraftRows),
      ...drafts.map((draft) => draftToDisplay(draft, activeCountdowns, employees, divisions, panels, jobTypes)),
    ];
  }, [activeCountdowns, drafts, editDrafts, employees, divisions, sharedDraftRows, items, jobTypes, panels, removedSharedDraftIds]);

  const filteredRows = useMemo(() => rows.filter((row) => {
    if (supplemental && !row.urgent) return false;
    if (dateFilter && row.taskDate !== dateFilter) return false;
    if (kpFilter && row.kpId !== kpFilter) return false;
    if (qaFilter && !row.qaIds.includes(qaFilter)) return false;
    if (divisionFilter && row.divisionName !== divisionFilter) return false;
    if (statusFilter === "CANCEL") {
      if (row.executionStatus !== "cancel") return false;
    } else if (statusFilter && (row.executionStatus === "cancel" || (row.approvalState !== statusFilter && row.executionState !== statusFilter))) return false;
    if (workModeFilter !== "all" && row.workMode !== workModeFilter) return false;
    return true;
  }).sort(compareJobPlanRows), [dateFilter, divisionFilter, kpFilter, qaFilter, rows, statusFilter, workModeFilter, supplemental]);

  const displayedRows = useMemo(() => isSheetOpen
    ? rows.filter((row) => row.isNew || Boolean(row.editPlanId))
    : filteredRows, [filteredRows, isSheetOpen, rows]);

  const selectedRows = useMemo(() => reconcileJobPlanSelectedRows(selection, displayedRows), [selection, displayedRows]);

  const kpOptions = useMemo(() => uniqueByValue(activeCountdowns.map((item) => ({
    value: item.kpId ?? "",
    label: item.kpName ?? item.kpId ?? "",
  }))), [activeCountdowns]);

  const qaOptions = useMemo(() => uniqueByValue(activeCountdowns.flatMap((item) => (item.qaIds ?? []).map((value, index) => ({
    value,
    label: item.qaNames?.[index] ?? value,
  })))), [activeCountdowns]);

  const divisionOptions = useMemo(() => uniqueByValue([
    ...rows.map((row) => ({ value: row.divisionName, label: row.divisionName })),
    ...(mode === "hours" ? employees.map(employee => ({
      value: employee.divisionName || "Tanpa divisi", label: employee.divisionName || "Tanpa divisi",
    })) : []),
  ]), [rows, mode, employees]);

  const statusOptions = [
    ["DRAFT", "Draft"],
    ["DIVISION_REVIEW", "Review tahap 1"],
    ["UNIT_REVIEW", "Review tahap 2"],
    ["MANAGEMENT_REVIEW", "Review tahap 3"],
    ["APPROVED", "Disetujui"],
    ["REJECTED", "Ditolak"],
    ["RUNNING", "Berjalan"],
    ["HOLD", "Jeda / Pending"],
    ["CANCEL", "Dibatalkan"],
    ["FINISHED_PENDING_VALIDATION", "Selesai"],
    ["VALIDATED", "Tervalidasi"],
  ] as const;
  const defaultDraftWorkMode: WorkMode = workModeFilter === "overtime" ? "overtime" : "normal";

  const isRejectedOwnerRow = (row: PlannerRow) =>
    (!selfNonTechnicalOnly || (row.isNonTechnicalJob && row.employeeId === userId))
    &&
    !row.isNew
    && !row.editPlanId
    && row.approvalState === "REJECTED"
    && row.planId
    && row.version
    && canPerformJobPlanAction(row, "edit_draft");
  const isEditablePersistedRow = (row: PlannerRow) =>
    (!selfNonTechnicalOnly || (row.isNonTechnicalJob && row.employeeId === userId))
    &&
    !row.isNew
    && !row.editPlanId
    && row.planId
    && row.version
    && (row.sharedDraftId || canPerformJobPlanAction(row, "edit_draft"))
    && (row.approvalState === "DRAFT" || isRejectedOwnerRow(row));
  const isCancellablePlannerRow = (row: PlannerRow): boolean =>
    Boolean(
      (row.sharedDraftId || canPerformJobPlanAction(row, "cancel"))
      && (!selfNonTechnicalOnly || (row.isNonTechnicalJob && row.employeeId === userId))
      && ((row.approvalState === "DRAFT" && (row.planId || row.editPlanId) && (row.version || row.editVersion))
        || isRejectedOwnerRow(row))
    );

  const approvableSelectedRows = selectedRows.filter((row) => !row.isNew && !row.editPlanId && isReviewState(row.approvalState) && canPerformJobPlanAction(row, "approve"));
  const submittableSelectedRows = selectedRows.filter((row) => (!selfNonTechnicalOnly || (row.isNonTechnicalJob && row.employeeId === userId)) && !row.isNew && !row.editPlanId && row.approvalState === "DRAFT" && row.planId && row.version && (row.sharedDraftId || canPerformJobPlanAction(row, "submit")));
  const editableSelectedRows = selectedRows.filter(isEditablePersistedRow);
  const { localRows: localSelectedDraftRows, persistedRows: cancellableSelectedRows } = partitionJobPlanDeleteTargets(
    selectedRows,
    (row) => !row.isNew && !row.editPlanId && isCancellablePlannerRow(row),
  );
  const contextRow = displayedRows.find((row) => row.clientId === contextRowId);
  const contextRows = contextRow
    ? selectedRows.some((row) => row.clientId === contextRowId) ? selectedRows : [contextRow]
    : [];
  const contextDeleteTargets = partitionJobPlanDeleteTargets(contextRows, isCancellablePlannerRow);
  const contextDeleteCount = contextDeleteTargets.localRows.length + contextDeleteTargets.persistedRows.length;
  const rejectedOwnerSelectedRows = selectedRows.filter((row) =>
    isRejectedOwnerRow(row)
  );
  const canBulkReviewSelected = canApprove
    && approvableSelectedRows.length > 0
    && sameApprovalStage(approvableSelectedRows);

  const summaryItems = useMemo(() => {
    const persistedRows = rows.filter((row) => !row.isNew && !row.editPlanId);
    const draftCount = persistedRows.filter((row) => row.approvalState === "DRAFT").length;
    const reviewCount = persistedRows.filter((row) => isReviewState(row.approvalState)).length;
    const approvedCount = persistedRows.filter((row) => row.approvalState === "APPROVED").length;
    const actualInputCount = persistedRows.filter((row) => row.executionState === "FINISHED_PENDING_VALIDATION" || row.executionState === "VALIDATED").length;
    return [
      { label: "Draft", value: draftCount, tone: draftCount > 0 ? "warn" as const : undefined },
      { label: "Review", value: reviewCount, tone: reviewCount > 0 ? "warn" as const : undefined },
      { label: "Disetujui", value: approvedCount, tone: "up" as const },
      { label: "Hasil", value: actualInputCount, tone: "muted" as const },
    ];
  }, [rows]);

  const columnDefs = useMemo<ColDef<PlannerRow>[]>(() => [
    {
      headerName: "",
      width: 44,
      pinned: "left",
      sortable: false,
      filter: false,
      checkboxSelection: true,
      headerCheckboxSelection: true,
    },
    {
      headerName: "TEAM",
      field: "divisionId",
      wrapText: true,
      autoHeight: true,
      cellClass: planTextCellClass,
      cellStyle: readableCellTextStyle,
      editable: ({ data }) => Boolean(data?.isNew || data?.editPlanId) && teamOptions(data?.isNonTechnicalJob).length > 0,
      cellEditor: SmartSelectCellEditor,
      cellEditorParams: ({ data }: { data?: PlannerRow }) => ({ values: teamOptions(data?.isNonTechnicalJob), inline: true }),
      filterValueGetter: ({ data }) => data?.divisionName ?? "",
      valueFormatter: ({ data, value }) => data?.isNew || data?.editPlanId
        ? teamOptions(data?.isNonTechnicalJob).find((option) => option.value === String(value ?? ""))?.label ?? data?.divisionName ?? ""
        : data?.divisionName ?? "",
      minWidth: 125,
      pinned: "left",
    },
    {
      headerName: "PERSONIL",
      field: "employeeId",
      wrapText: true,
      autoHeight: true,
      cellClass: planTextCellClass,
      cellStyle: readableCellTextStyle,
      pinned: null,
      filterValueGetter: ({ data }) => data?.employeeName ?? "",
      editable: ({ data }) => !ownRequestsOnly && Boolean(data?.isNew || data?.editPlanId) && personOptions(data).length > 0,
      cellEditor: SmartSelectCellEditor,
      cellEditorParams: ({ data }: { data?: PlannerRow }) => ({ values: personOptions(data), inline: true }),
      valueFormatter: ({ value, data }) => data?.isNew || data?.editPlanId
        ? personOptions(data).find((option) => option.value === String(value ?? ""))?.label ?? ""
        : data?.employeeName ?? "",
      minWidth: 155,
      flex: 0.8,
    },
    {
      headerName: "NAMA UNIT",
      field: "carId",
      wrapText: true,
      autoHeight: true,
      cellClass: planTextCellClass,
      cellStyle: readableCellTextStyle,
      editable: ({ data }) => Boolean(data?.isNew || data?.editPlanId) && unitOptions(data).length > 0,
      cellEditor: SmartSelectCellEditor,
      cellEditorParams: ({ data }: { data?: PlannerRow }) => ({ values: unitOptions(data), inline: true }),
      filterValueGetter: ({ data }) => data?.unitName ?? "",
      valueFormatter: ({ value, data }) => data?.isNew || data?.editPlanId
        ? unitOptions(data).find((option) => option.value === String(value ?? ""))?.label ?? data?.unitName ?? ""
        : data?.unitName ?? "",
      minWidth: 120,
    },
    {
      headerName: "NAMA PANEL / PART",
      field: "panelId",
      wrapText: true,
      autoHeight: true,
      cellClass: planTextCellClass,
      cellStyle: readableCellTextStyle,
      editable: ({ data }) => Boolean(data?.isNew || data?.editPlanId) && panelOptions(data).length > 0,
      cellEditor: SmartSelectCellEditor,
      cellEditorParams: ({ data }: { data?: PlannerRow }) => ({ values: panelOptions(data), inline: true }),
      filterValueGetter: ({ data }) => data?.panelName ?? "",
      valueFormatter: ({ value, data }) => data?.isNew || data?.editPlanId
        ? panelOptions(data).find((option) => option.value === String(value ?? ""))?.label ?? data?.panelName ?? ""
        : data?.panelName ?? "",
      minWidth: 160,
      flex: 0.9,
    },
    {
      headerName: "JOB DESCRIPTION",
      field: "coreId",
      wrapText: true,
      autoHeight: true,
      cellClass: planTextCellClass,
      cellStyle: readableCellTextStyle,
      editable: ({ data }) => !data?.isNonTechnicalJob && Boolean(data?.isNew || data?.editPlanId) && jobOptions(data).length > 0,
      cellEditor: SmartSelectCellEditor,
      cellEditorParams: ({ data }: { data?: PlannerRow }) => ({ values: jobOptions(data), inline: true }),
      filterValueGetter: ({ data }) => data?.jobDescription ?? "",
      valueFormatter: ({ value, data }) => data?.isNew || data?.editPlanId
        ? optionDisplayName(jobOptions(data).find((option) => option.value === String(value ?? ""))) || data?.jobDescription || ""
        : data?.masterJobName ?? data?.jobDescription ?? "",
      minWidth: 220,
      flex: 1.15,
    },
    {
      headerName: "INSTRUKSI",
      field: "jobDescription",
      wrapText: true,
      autoHeight: true,
      cellClass: planTextCellClass,
      cellStyle: readableCellTextStyle,
      editable: ({ data }) => Boolean(data?.isNew || data?.editPlanId),
      minWidth: 180,
      flex: 0.9,
      filterValueGetter: ({ data }) => data ? data.instructionText || data.jobDescription : "",
      valueFormatter: ({ data }) => data ? data.instructionText || data.jobDescription : "",
    },
    { headerName: "TOTAL TARGET", field: "targetTotalText", editable: false, minWidth: 115 },
    { headerName: "SISA TARGET", field: "remainingText", editable: false, minWidth: 110 },
    { headerName: "TOTAL TARGET HARI INI", field: "durationText", pinned: null, editable: ({ data }) => Boolean(data?.isNew || data?.editPlanId), minWidth: 150 },
    {
      headerName: "START",
      field: "startTime",
      pinned: null,
      editable: ({ data }) => Boolean(data?.isNew || data?.editPlanId),
      valueSetter: (params) => setDraftTime(params, "startTime"),
      minWidth: 135,
      filterValueGetter: ({ data }) => data?.startTime ?? "",
      valueFormatter: ({ data }) => data?.startTime ?? "",
    },
    {
      headerName: "FINISH",
      field: "finishTime",
      pinned: null,
      editable: ({ data }) => Boolean(data?.isNew || data?.editPlanId),
      valueSetter: (params) => setDraftTime(params, "finishTime"),
      minWidth: 135,
      filterValueGetter: ({ data }) => data?.finishTime ?? "",
      valueFormatter: ({ data }) => data?.finishTime ?? "",
    },
    {
      headerName: "STATUS",
      field: "approval",
      valueFormatter: ({ data, value }) => data ? statusLabel(data) : String(value ?? ""),
      editable: false,
      minWidth: 185,
      width: 185,
      autoHeight: true,
      cellClass: "py-1",
      filterValueGetter: ({ data }) => data ? statusLabel(data) : "",
      cellRenderer: ({ data }: ICellRendererParams<PlannerRow>) => {
        if (!data) return null;
        const canAct = !supplemental && (canReduceTarget || canRequestRevision) && !data.isNew && !data.editPlanId && data.planId && data.coreId;
        return <div className="flex min-h-11 items-center justify-between gap-2">
          <DataGridStatusBadge value={statusLabel(data)} />
          {canAct ? <DropdownMenu.Root>
            <DropdownMenu.Trigger aria-label={`Tindakan Countdown ${data.jobDescription}`} title="Pilihan tindakan" disabled={Boolean(loadingReductionPlanId) || isSaving} className="inline-flex h-11 w-11 shrink-0 items-center justify-center border border-border hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"><MoreVertical className="h-4 w-4" aria-hidden="true" /></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className="z-50 min-w-52 max-w-[calc(100vw-16px)] border border-border bg-popover p-1 text-popover-foreground shadow-lg">
              {canReduceTarget ? <DropdownMenu.Item onSelect={() => void openCountdownTargetForRow(data, "reduce")} className="flex min-h-11 cursor-pointer items-center px-3 text-sm outline-none data-[highlighted]:bg-muted">Pangkas target</DropdownMenu.Item> : null}
              {canRequestRevision ? <DropdownMenu.Item onSelect={() => void openCountdownTargetForRow(data, "extend")} className="flex min-h-11 cursor-pointer items-center px-3 text-sm outline-none data-[highlighted]:bg-muted">Ajukan tambahan waktu</DropdownMenu.Item> : null}
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root> : null}
        </div>;
      },
      pinned: "right",
    },
  ], [activeCountdowns, canReduceTarget, canRequestRevision, employees, isSaving, jobTypes, lazyEmployees, lazyJobs, lazyPanels, lazyUnitOptions, loadingReductionPlanId, mode, panels, supplemental, technicalDivisionOptions]);

  const sheetColumnDefs = useMemo<ColDef<PlannerRow>[]>(() => {
    const fields = ["divisionId", "employeeId", "carId", "panelId", "coreId", "note", "durationText", "startTime", "finishTime", "remainingText", "targetTotalText", "approval"];
    const names: Record<string, string> = {
      divisionId: "Divisi", employeeId: "Personil", carId: "Unit", panelId: "Panel / part",
      coreId: "Pekerjaan", jobDescription: "Instruksi", note: "Alasan / catatan", durationText: "Jam hari ini", startTime: "Mulai",
      finishTime: "Selesai", remainingText: "Sisa Countdown", targetTotalText: "Target total", approval: "Status",
    };
    return [
      { ...columnDefs[0], width: 44, minWidth: 44, maxWidth: 44 },
      { headerName: "Tanggal", field: "taskDate", width: 135, minWidth: 135,
        editable: ({ data }) => !isSaving && Boolean(data?.isNew || data?.editPlanId),
        cellEditor: "agDateStringCellEditor",
        valueSetter: ({ data, newValue }) => {
          if (!data || isSaving || (!data.isNew && !data.editPlanId)) return false;
          const parsed = parseSmsDate(String(newValue ?? ""));
          const time = parsed.value ? Date.parse(`${parsed.value}T00:00:00Z`) : NaN;
          if (!parsed.value || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== parsed.value) { setError("Isi tanggal Plan yang valid."); return false; }
          if (data.taskDate === parsed.value) return false;
          data.taskDate = parsed.value;
          setError(null);
          return true;
        },
      },
      ...fields.map((field) => {
        const definition = columnDefs.find((column) => column.field === field)!;
        const pinned = field === "divisionId" || field === "employeeId" ? "left"
          : ["durationText", "startTime", "finishTime"].includes(field) ? "right" : null;
        const width = field === "divisionId" ? 110 : field === "employeeId" ? 145
          : field === "durationText" ? 115 : field === "startTime" || field === "finishTime" ? 90 : undefined;
        return { ...definition, headerName: names[field], pinned, ...(width ? { width, minWidth: width, flex: undefined } : {}) } as ColDef<PlannerRow>;
      }),
    ];
  }, [columnDefs, isSaving]);

  useEffect(() => {
    if (!gridApi || !isSheetOpen) return;
    const frame = window.requestAnimationFrame(() => {
      gridApi.applyColumnState({
        state: sheetColumnDefs.map((column) => ({
          colId: column.colId ?? column.field ?? "0", pinned: column.pinned ?? null,
          ...(column.width ? { width: column.width } : {}),
        })),
        applyOrder: true,
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [gridApi, isSheetOpen, sheetColumnDefs]);

  const defaultColDef = useMemo<ColDef<PlannerRow>>(() => ({
    floatingFilter: !isSheetOpen,
    wrapHeaderText: true,
    autoHeaderHeight: true,
    filter: "agTextColumnFilter",
    sortable: !isSheetOpen,
    suppressHeaderFilterButton: isSheetOpen,
    filterParams: { trimInput: true, debounceMs: 150 },
  }), [isSheetOpen]);

  function openPlanSheet() {
    gridApi?.stopEditing();
    const savedDrafts = filteredRows.filter((row) => row.approvalState === "DRAFT" && isEditablePersistedRow(row));
    if (savedDrafts.length) editRows(savedDrafts);
    setSheetDate(dateFilter || toLocalDateValue());
    setIsSheetOpen(true);
    if (drafts.length + editDrafts.length + savedDrafts.length === 0 && planableCountdowns.length > 0) addDraft();
  }

  function closePlanSheet() {
    gridApi?.stopEditing();
    setIsSheetOpen(false);
  }

  function addDraft() {
    if (selfNonTechnicalOnly) return;
    if (supplemental && !requestReason.trim()) {
      setError("Alasan tambahan, penggantian, atau peralihan wajib diisi.");
      return;
    }
    if (planableCountdowns.length === 0) {
      setError("Belum ada countdown yang bisa dibuat plan. Countdown DONE, CANCEL, REJECTED, atau butuh QC tidak ditampilkan.");
      return;
    }
    const draft = createJobPlanRuntimeDraft(selectedContext && isJobPlanCountdownPlannable(selectedContext) ? selectedContext : null);
    const nextDraft = {
      ...draft,
      urgent: supplemental,
      note: supplemental ? `[${requestKind}] ${requestReason.trim()}` : draft.note,
      employeeId: ownRequestsOnly ? userId : draft.employeeId,
      taskDate: (isSheetOpen ? sheetDate : dateFilter) || initialDate || draft.taskDate,
      workMode: defaultDraftWorkMode,
      startTime: startTimeForWorkMode(defaultDraftWorkMode),
      isOvertime: isOvertimeMode(defaultDraftWorkMode),
    };
    const normalized = normalizeDraftSelection(nextDraft);
    setDrafts((current) => [...current, normalized]);
    setSelectedRows([]);
    if (normalized.sourceType === "countdown" && normalized.coreId) setInstructionTarget({ clientId: normalized.clientId, coreId: normalized.coreId });
    window.setTimeout(() => gridApi?.deselectAll(), 0);
  }

  function removeLocalDraftRows(rowsToRemove: PlannerRow[]) {
    const clientIds = new Set(rowsToRemove.map((row) => row.clientId).filter(Boolean));
    if (clientIds.size === 0) return 0;
    setDrafts((current) => current.filter((draft) => !clientIds.has(draft.clientId)));
    setEditDrafts((current) => current.filter((draft) => !clientIds.has(draft.clientId)));
    setInstructionTarget((current) => current && clientIds.has(current.clientId) ? null : current);
    setSelectedRows((current) => current.filter((row) => !clientIds.has(row.clientId)));
    setError(null);
    window.setTimeout(() => gridApi?.deselectAll(), 0);
    return clientIds.size;
  }

  function deletePlannerRows(rowsToDelete: PlannerRow[]) {
    if (!canCreate || mode !== "planner" || isSaving) return false;
    const currentRows = rowsToDelete.flatMap((row) => displayedRows.find((item) => item.clientId === row.clientId) ?? []);
    const { localRows, persistedRows } = partitionJobPlanDeleteTargets(currentRows, isCancellablePlannerRow);
    if (localRows.length + persistedRows.length === 0) return false;
    if (localRows.length > 0) removeLocalDraftRows(localRows);
    if (persistedRows.length > 0) void cancelDraftRows(persistedRows);
    return true;
  }

  function addAdditionalJobDraft() {
    if (supplemental && (!additionalJobForm.isNonTechnicalJob || replacesPlanId) && !requestReason.trim()) {
      setError("Alasan tambahan, penggantian, atau peralihan wajib diisi.");
      return;
    }
    const divisionId = numberValue(additionalJobForm.divisionId);
    const panelId = numberValue(additionalJobForm.panelId);
    const jobText = additionalJobForm.jobTypeText.trim();
    const matchedJobType = !additionalJobForm.isNonTechnicalJob && additionalDialogJobOptions.find((option) =>
      option.label.toLowerCase() === jobText.toLowerCase()
      || option.code?.toLowerCase() === jobText.toLowerCase()
      || option.value.toLowerCase() === jobText.toLowerCase()
    );
    const jobName = matchedJobType ? optionDisplayName(matchedJobType) : jobText;
    const useExisting = supplemental && !additionalJobForm.isNonTechnicalJob && additionalJobForm.source === "existing";
    const existing = useExisting ? planableCountdowns.find((item) => item.value === additionalJobForm.coreId && item.carId === additionalJobForm.carId && item.divisionId === divisionId) : null;
    const description = existing?.jobName || existing?.label || jobName;
    if (additionalJobForm.isNonTechnicalJob && (!jobName || jobName.length > 255)) {
      setError("Isi aktivitas, maksimal 255 karakter.");
      return;
    }
    if (!divisionId || !additionalJobForm.employeeId || (!additionalJobForm.isNonTechnicalJob && (!additionalJobForm.carId || (useExisting ? !existing : !panelId || !jobName)))) {
      setError("Pilih divisi, pekerja, unit, dan pekerjaan. Untuk pekerjaan baru, pilih panel/part dan isi nama pekerjaan.");
      return;
    }
    const windowMinutes = jobPlanWindowMinutes(additionalJobForm.startTime, additionalJobForm.finishTime);
    if (windowMinutes === null) {
      setError("Jam selesai harus lebih besar dari jam mulai.");
      return;
    }
    const rest = parseSmsDurationMinutes(additionalJobForm.breakText.trim() || "00:00", "Jam istirahat");
    if (rest.error || rest.value === null) { setError(rest.error ?? "Periksa jam istirahat."); return; }
    const breakMinutes = rest.value;
    const dailyMinutes = windowMinutes - breakMinutes;
    if (dailyMinutes <= 0) {
      setError("Jam istirahat melebihi rentang jam kerja.");
      return;
    }
    const target = resolveAdditionalJobTargetMinutes(existing ? "" : additionalJobForm.targetText, dailyMinutes);
    if (target.error || !target.value) {
      setError(target.error ?? "Target awal tidak valid.");
      return;
    }
    const durationText = minutesToDuration(dailyMinutes);
    if (replacesPlanId && rows.some((item) => item.replacesPlanId === replacesPlanId && item.approvalState === "DRAFT")) { setError("Simpan atau hapus rencana pengganti sebelumnya terlebih dahulu."); return; }
    const draft = normalizeDraftSelection({
      ...createJobPlanRuntimeDraft(existing ?? null),
      sourceType: existing ? "countdown" : "additional",
      ...(replacesPlanId ? { replacesPlanId } : {}),
      workMode: defaultDraftWorkMode,
      divisionId,
      carId: additionalJobForm.carId,
      panelId: existing?.panelId ?? panelId,
      panelName: existing ? existing.panelName : additionalJobForm.panelName.trim() || additionalJobForm.partName.trim() || null,
      coreId: existing?.value ?? (matchedJobType ? matchedJobType.value : ""),
      jobTypeId: matchedJobType ? parseAdditionalJobValue(matchedJobType.value) : "",
      jobTypeName: matchedJobType ? "" : jobName,
      panelCustomNote: additionalJobForm.panelCustomNote.trim() || null,
      employeeId: additionalJobForm.employeeId,
      taskDate: isSheetOpen ? sheetDate : dateFilter,
      startTime: additionalJobForm.startTime,
      durationText,
      targetTotalText: minutesToDuration(target.value),
      deadlineDate: additionalJobForm.deadlineDate.trim() || null,
      jobDescription: additionalJobForm.note.trim() || description,
      initialFinding: additionalJobForm.initialFinding.trim(),
      urgent: supplemental,
      note: supplemental ? `[${requestKind}] ${requestReason.trim()}` : "",
      isOvertime: isOvertimeMode(defaultDraftWorkMode),
      isNonTechnicalJob: existing ? existing.isTechnical === false : additionalJobForm.isNonTechnicalJob,
    });
    setDrafts((current) => [...current, draft]);
    setAdditionalJobOpen(false);
    setAdditionalJobForm({
      source: selfNonTechnicalOnly || !supplemental ? "new" : "existing",
      coreId: "",
      isNonTechnicalJob: selfNonTechnicalOnly,
      divisionId: additionalJobForm.divisionId,
      carId: additionalJobForm.carId,
      componentName: "",
      panelName: "",
      partName: "",
      panelId: "",
      panelCustomNote: "",
      jobTypeText: "",
      employeeId: additionalJobForm.employeeId,
      jobDescription: "",
      targetText: "",
      deadlineDate: "",
      breakText: "00:00",
      startTime: "08:00",
      finishTime: "09:00",
      initialFinding: "",
      note: "",
    });
    setError(null);
    window.setTimeout(() => gridApi?.deselectAll(), 0);
  }

  function addDraftAfter(_row: PlannerRow, focusField = "divisionId") {
    if (selfNonTechnicalOnly) return;
    addDraft();
    window.setTimeout(() => {
      const rowCount = gridApi?.getDisplayedRowCount() ?? 0;
      if (rowCount <= 0) return;
      const nextIndex = rowCount - 1;
      gridApi?.setFocusedCell(nextIndex, focusField);
      gridApi?.startEditingCell({ rowIndex: nextIndex, colKey: focusField });
    }, 0);
  }

  function tabToNextCell(params: TabToNextCellParams<PlannerRow>) {
    const field = params.previousCellPosition.column.getColId();
    const row = gridApi?.getDisplayedRowAtIndex(params.previousCellPosition.rowIndex)?.data;
    if (!params.backwards && row?.isNew && field === "finishTime" && params.previousCellPosition.rowIndex === (gridApi?.getDisplayedRowCount() ?? 0) - 1) {
      addDraftAfter(row, "divisionId");
      return false;
    }
    return params.nextCellPosition ?? false;
  }

  function setDraftTime({ data, newValue }: ValueSetterParams<PlannerRow>, field: "startTime" | "finishTime") {
    if (!data || isSaving || (!data.isNew && !data.editPlanId)) return false;
    const result = changeJobPlanDraftTime({ ...data, isOvertime: data.workMode === "overtime" }, field, String(newValue ?? ""));
    if (result.error || !result.value) {
      setError(result.error ?? "Jam tidak valid.");
      return false;
    }
    const changed = data.startTime !== result.value.startTime || data.durationText !== result.value.durationText;
    Object.assign(data, result.value);
    data.finishTime = jobPlanDraftFinishTime({ ...data, isOvertime: data.workMode === "overtime" });
    setError(null);
    return changed;
  }

  function updateDraft(event: CellValueChangedEvent<PlannerRow>) {
    const row = event.data;
    if (selfNonTechnicalOnly && (!row.isNonTechnicalJob || (event.column.getColId() === "employeeId" && row.employeeId !== userId))) return;
    if (!row.isNew && !row.editPlanId) return;
    const field = event.column.getColId();
    const scheduleOnly = ["taskDate", "startTime", "finishTime", "durationText"].includes(field);
    const selectedCoreId = String(row.coreId ?? "");
    const selectedJobTypeId = parseAdditionalJobValue(selectedCoreId);
    const next = {
      sourceType: (row.isNonTechnicalJob && !row.coreId ? "additional" : selectedJobTypeId ? "additional" : "countdown") as JobPlanRuntimePlannerDraft["sourceType"],
      workMode: (String(row.workMode ?? "normal") as WorkMode),
      coreId: selectedCoreId,
      divisionId: numberValue(row.divisionId),
      carId: String(row.carId ?? ""),
      panelId: numberValue(row.panelId),
      panelName: String(row.panelName ?? ""),
      jobTypeId: selectedJobTypeId,
      jobTypeName: row.isNonTechnicalJob ? row.jobDescription : "",
      employeeId: String(row.employeeId ?? ""),
      taskDate: String(row.taskDate ?? ""),
      startTime: String(row.startTime ?? ""),
      durationText: String(row.durationText ?? ""),
      targetTotalText: String(row.targetTotalText ?? ""),
      jobDescription: String(row.jobDescription ?? ""),
      initialFinding: String(row.initialFinding ?? ""),
      note: String(row.note ?? ""),
      isOvertime: isOvertimeMode(String(row.workMode ?? "normal") as WorkMode),
      isRework: Boolean(row.isRework),
      isPriority: Boolean(row.isPriority),
      isNonTechnicalJob: Boolean(row.isNonTechnicalJob),
      error: null,
    };
    const panelLabel = field === "panelId" && next.panelId
      ? (panelOptions(row).find((option) => option.value === String(next.panelId))?.label ?? "")
      : "";
    if (row.editPlanId) {
      const currentDraft = editDrafts.find((draft) => draft.clientId === row.clientId);
      const cascaded = applyJobPlanDraftCascade({
        ...(currentDraft ?? createJobPlanRuntimeDraft(contextForCore(activeCountdowns, row.coreId))),
        ...next,
      }, field, panelLabel);
      const normalized = scheduleOnly ? cascaded : normalizeDraftSelection(field === "coreId" ? { ...cascaded, jobDescription: "" } : cascaded);
      setEditDrafts((current) => current.map((draft) => draft.clientId === row.clientId ? { ...draft, ...normalized } : draft));
      selectInstructionDraft(normalized);
      return;
    }
    const currentDraft = drafts.find((draft) => draft.clientId === row.clientId);
    const cascaded = applyJobPlanDraftCascade({
      ...(currentDraft ?? createJobPlanRuntimeDraft(contextForCore(activeCountdowns, row.coreId))),
      ...next,
    }, field, panelLabel);
    const normalized = scheduleOnly ? cascaded : normalizeDraftSelection(field === "coreId" ? { ...cascaded, jobDescription: "" } : cascaded);
    setDrafts((current) => current.map((draft) => draft.clientId === row.clientId ? {
      ...draft,
      ...normalized,
    } : draft));
    selectInstructionDraft(normalized);
  }

  function selectInstructionDraft(row: Pick<JobPlanRuntimePlannerDraft, "clientId" | "coreId"> | null | undefined) {
    setInstructionTarget(row?.coreId && !parseAdditionalJobValue(row.coreId)
      ? { clientId: row.clientId, coreId: row.coreId } : null);
  }

  function applyInstruction(instruction: string) {
    if (!instructionTarget) return;
    const apply = <T extends JobPlanRuntimePlannerDraft>(draft: T): T => draft.clientId === instructionTarget.clientId && draft.coreId === instructionTarget.coreId ? { ...draft, jobDescription: instruction } : draft;
    setDrafts((current) => current.map(apply));
    setEditDrafts((current) => current.map(apply));
  }

  async function handleGridKeyDown(event: CellKeyDownEvent<PlannerRow>) {
    const keyboardEvent = event.event as KeyboardEvent | undefined;
    if (!keyboardEvent) return;

    const field = event.column.getColId();
    const isDraftAppendKey = keyboardEvent.key === "Enter";
    if (isDraftAppendKey && canCreate && mode === "planner" && event.data?.isNew && event.rowIndex === event.api.getDisplayedRowCount() - 1 && lastDraftEntryFields.has(field)) {
      keyboardEvent.preventDefault();
      addDraftAfter(event.data, "divisionId");
      return;
    }

    if (!keyboardEvent.ctrlKey && !keyboardEvent.metaKey) return;

    if (keyboardEvent.key.toLowerCase() !== "v" || !canCreate || selfNonTechnicalOnly) return;
    const text = await navigator.clipboard?.readText();
    if (!text) return;

    keyboardEvent.preventDefault();
    const editableFields = ["divisionId", "employeeId", "carId", "panelId", "coreId", "note", "durationText", "startTime", "finishTime"];
    const startField = editableFields.includes(field) ? field : "employeeId";
    const startFieldIndex = Math.max(0, editableFields.indexOf(startField));
    const scheduleOnlyPaste = ["durationText", "startTime", "finishTime"].includes(startField);
    const matrix = parseClipboardTsv(text);
    const countdownContext = selectedContext;
    const editingSaved = Boolean(event.data?.editPlanId);
    if (event.rowIndex == null || !gridApi) return;
    const editClientIds = new Set(editDrafts.map((row) => row.clientId));
    const nextDrafts: JobPlanRuntimePlannerDraft[] = [...drafts, ...editDrafts];

    for (let rowOffset = 0; rowOffset < matrix.length; rowOffset += 1) {
      const visibleRow: PlannerRow | undefined = gridApi.getDisplayedRowAtIndex(event.rowIndex + rowOffset)?.data;
      if (!visibleRow && editingSaved) break;
      const draftIndex = visibleRow
        ? nextDrafts.findIndex((row) => row.clientId === visibleRow.clientId)
        : nextDrafts.length;
      if (draftIndex < 0) break;
      if (!nextDrafts[draftIndex]) nextDrafts[draftIndex] = normalizeDraftSelection(createJobPlanRuntimeDraft(countdownContext));
      let draft: JobPlanRuntimePlannerDraft = { ...nextDrafts[draftIndex], error: null };

      for (let columnOffset = 0; columnOffset < matrix[rowOffset].length; columnOffset += 1) {
        const targetField = editableFields[startFieldIndex + columnOffset];
        if (!targetField) break;
        const rawValue = matrix[rowOffset][columnOffset] ?? "";
        if (targetField === "divisionId") {
          const parsed = resolveOption(rawValue, teamOptions(), "Team");
          draft = parsed.error ? { ...draft, error: parsed.error } : {
            ...draft,
            divisionId: numberValue(parsed.value),
            carId: "",
            panelId: null,
            coreId: "",
            employeeId: "",
            jobDescription: "",
            initialFinding: "",
          };
        }
        if (targetField === "carId") {
          const parsed = resolveOption(rawValue, unitOptions(draft), "Unit");
          draft = parsed.error ? { ...draft, error: parsed.error } : {
            ...draft,
            carId: parsed.value ?? "",
            panelId: null,
            coreId: "",
            jobDescription: "",
            initialFinding: "",
          };
        }
        if (targetField === "panelId") {
          const parsed = resolveOption(rawValue, panelOptions(draft), "Panel");
          draft = parsed.error ? { ...draft, error: parsed.error } : {
            ...draft,
            panelId: numberValue(parsed.value),
            coreId: "",
            jobDescription: "",
            initialFinding: "",
          };
        }
        if (targetField === "coreId") {
          const parsed = resolveOption(rawValue, jobOptions(draft), "Jobdesc");
          const jobValue = parsed.value ?? "";
          const jobTypeId = parseAdditionalJobValue(jobValue);
          draft = parsed.error ? { ...draft, error: parsed.error } : {
            ...draft,
            sourceType: jobTypeId ? "additional" : "countdown",
            coreId: jobValue,
            jobTypeId,
            jobTypeName: "",
          };
        }
        if (targetField === "employeeId") {
          const parsed = resolveOption(rawValue, personOptions(draft), "PIC");
          draft = parsed.error ? { ...draft, error: parsed.error } : { ...draft, employeeId: parsed.value ?? "" };
        }
        if (targetField === "durationText") {
          const parsed = parseSmsDurationMinutes(rawValue, "Durasi");
          const normalized = normalizeSmsDurationText(rawValue, "Durasi");
          draft = parsed.error ? { ...draft, error: parsed.error } : { ...draft, durationText: normalized.value ?? rawValue.trim() };
        }
        if (targetField === "startTime" || targetField === "finishTime") {
          const result = changeJobPlanDraftTime(draft, targetField, rawValue);
          if (result.error || !result.value) {
            setError(result.error ?? "Jam tidak valid.");
            return;
          }
          draft = { ...draft, ...result.value };
        }
        if (targetField === "workMode") {
          const parsed = resolveOption(rawValue, workModeOptions, "Mode");
          draft = parsed.error ? { ...draft, error: parsed.error } : {
            ...draft,
            workMode: (parsed.value ?? "normal") as WorkMode,
          };
        }
        if (targetField === "jobDescription") {
          draft = { ...draft, jobDescription: rawValue.trim() };
        }
      }
      nextDrafts[draftIndex] = scheduleOnlyPaste ? draft : normalizeDraftSelection(draft);
    }

    setEditDrafts((current) => current.map((row) => ({
      ...row, ...nextDrafts.find((item) => item.clientId === row.clientId),
    })));
    setDrafts(nextDrafts.filter((row) => !editClientIds.has(row.clientId)));
  }

  async function saveDrafts() {
    if ((drafts.length === 0 && editDrafts.length === 0) || isSaving) return;

    const blankDefaults = {
      employeeId: ownRequestsOnly ? userId : undefined,
      note: supplemental && requestReason.trim() ? `[${requestKind}] ${requestReason.trim()}` : undefined,
    };
    const filledDrafts = drafts.filter((row) => !isBlankJobPlanRuntimeDraft(row, blankDefaults));
    if (filledDrafts.length === 0 && editDrafts.length === 0) {
      setDrafts([]);
      setError(null);
      return;
    }

    const validated = filledDrafts.map((row) => ({ ...row, error: selfNonTechnicalOnly && (!row.isNonTechnicalJob || row.employeeId !== userId) ? "Hanya aktivitas nonteknis sendiri yang dapat dibuat." : validateJobPlanRuntimeDraft(row) }));
    const validatedEdits = editDrafts.map((row) => ({ ...row, error: validateJobPlanRuntimeDraft(row) }));
    const firstError = [...validated, ...validatedEdits].find((row) => row.error);
    if (firstError) {
      setDrafts(validated);
      setEditDrafts(validatedEdits);
      setError(firstError.error);
      return;
    }

    setIsSaving(true);
    setError(null);
    const failed: JobPlanRuntimePlannerDraft[] = [];
    const failedEdits: Array<JobPlanRuntimePlannerDraft & { editPlanId: string; editVersion: number }> = [];
    let createdAdditionalCountdown = false;
    let savedSharedDraft = false;
    let issuedOwnTask = false;

    for (const row of validated) {
      let rowToCreate = row;
      if (row.sourceType === "additional") {
        const countdownResult = await createJobPlanAdditionalCountdown(buildAdditionalJobCountdownPayload(row));

        if (!countdownResult.success) {
          failed.push({ ...row, error: countdownResult.message });
          continue;
        }

        createdAdditionalCountdown = true;
        rowToCreate = {
          ...row,
          sourceType: "countdown",
          coreId: countdownResult.result.coreId,
          carId: countdownResult.result.carId,
          panelId: countdownResult.result.panelId,
        };
        setDrafts((current) => current.map((item) => item.clientId === row.clientId ? rowToCreate : item));
      }

      const rowsToSave = splitJobPlanRuntimeDraftForSchedule(rowToCreate);
      if (rowToCreate.isNonTechnicalJob && rowToCreate.employeeId === userId) {
        for (const item of rowsToSave) {
          const result = await issueOwnNonTechnicalJobPlan(buildCreateJobPlanRuntimePayload(item, userId, `web-activity:${item.clientId}`));
          if (!result.success) failed.push({ ...item, error: result.message });
          else {
            issuedOwnTask = true;
            setIssuedPlanIds((current) => [...new Set([...current, result.result.planId])]);
          }
        }
        continue;
      }
      const result = await saveJobPlanDraft({
        replaceItems: false,
        items: rowsToSave.map((item) => buildJobPlanDraftRecord(item, {
          countdowns: activeCountdowns,
          employees,
          divisions,
          panels,
          jobTypes,
        })),
      });
      if (!result.success) {
        failed.push({ ...rowToCreate, error: result.message });
      } else {
        savedSharedDraft = true;
      }
    }
    for (const row of validatedEdits) {
      const result = row.sharedDraftId
        ? await saveJobPlanDraft({ replaceItems: false, items: [buildJobPlanDraftRecord({
            ...row, clientId: row.sharedDraftId, targetTotalText: row.durationText,
          }, { countdowns: activeCountdowns, employees, divisions, panels, jobTypes })] })
        : await mutateJobPlanApproval(row.editPlanId, buildEditDraftJobPlanRuntimePayload(row, userId, createJobPlanCommandId("web-edit-draft"), row.editVersion));
      if (!result.success) {
        failedEdits.push({ ...row, error: result.message });
      } else if (row.sharedDraftId) {
        savedSharedDraft = true;
      }
    }

    setDrafts(failed);
    setEditDrafts(failedEdits);
    await load().catch(() => setError("Daftar belum dapat dimuat ulang. Rencana yang belum tersimpan tetap ada di layar."));
    setIsSaving(false);
    if (issuedOwnTask) {
      router.refresh();
      if (failed.length + failedEdits.length === 0) setIsSheetOpen(false);
      else setError(`${failed.length + failedEdits.length} rencana belum tersimpan.`);
      return;
    }
    if ((createdAdditionalCountdown || savedSharedDraft) && failed.length + failedEdits.length === 0) {
      hasUnsavedChangesRef.current = false;
      if (isSheetOpen && sheetDate !== dateFilter) {
        const destination = new URL(window.location.href);
        destination.searchParams.set("date", sheetDate);
        window.location.assign(destination.href);
      } else {
        window.location.reload();
      }
      return;
    }
    if (failed.length + failedEdits.length > 0) setError(`${failed.length + failedEdits.length} rencana belum tersimpan.`);
    else setIsSheetOpen(false);
  }

  async function startIssuedTask(plan: JobPlanRuntimeReadItem) {
    if (!canStartIssuedTask(plan, userId) || isSaving || !plan.version) return;
    setIsSaving(true);
    try {
      const result = await mutateJobPlanExecution(plan.plan_id, {
        action: "start", userId, expectedVersion: plan.version,
        commandId: createJobPlanCommandId("web-activity-start"), occurredAt: new Date().toISOString(), manualBreakMinutes: 0,
      });
      if (!result.success) setError(result.message);
      await load(true);
    } catch {
      setError("Mulai tugas belum terkonfirmasi. Muat ulang daftar sebelum mencoba lagi.");
    } finally {
      setIsSaving(false);
    }
  }

  async function openCountdownTargetForRow(row: PlannerRow, kind: "reduce" | "extend") {
    if (row.isNew || row.editPlanId || !row.coreId || !row.planId || loadingReductionPlanId || (kind === "reduce" ? !canReduceTarget : !canRequestRevision)) return;
    const request = ++countdownActionRequest.current;
    setLoadingReductionPlanId(row.planId);
    try {
      const result = await fetchCountdownDetail("", row.coreId);
      if (request !== countdownActionRequest.current) return;
      if (!result.payload) {
        sweetAlert.notifyError(
          "Countdown belum bisa dimuat",
          "Detail countdown belum terbaca saat ini. Coba muat ulang lalu ulangi.",
        );
        return;
      }
      if (!(kind === "reduce" ? result.payload.canReduceTarget : result.payload.canRequestRevision)) {
        sweetAlert.notifyWarning(
          "Perubahan target tidak tersedia",
          "Periksa izin, status Countdown, atau pengajuan revisi yang masih menunggu persetujuan.",
        );
        return;
      }
      if (kind === "extend") {
        setExtensionCountdown(result.payload.data.countdown);
        return;
      }
      setTargetReductionDialog({
        countdown: result.payload.data.countdown,
        plan: canReduceTargetFromPlanRow(row, canReduceTarget) && row.version ? {
          planId: row.planId,
          expectedVersion: row.version,
          plannedMinutes: parseSmsDurationMinutes(row.durationText).value,
        } : undefined,
      });
    } catch {
      if (request === countdownActionRequest.current) sweetAlert.notifyError("Countdown belum bisa dimuat", "Layanan countdown tidak dapat dihubungi.");
    } finally {
      if (request === countdownActionRequest.current) setLoadingReductionPlanId(null);
    }
  }

  async function reviewRows(rowsToReview: PlannerRow[], action: "approve" | "reject", rejectReason?: string) {
    if (!canApprove || rowsToReview.length === 0 || isSaving) return;
    const validRows = rowsToReview.filter((row) => row.planId && row.version && isReviewState(row.approvalState) && canPerformJobPlanAction(row, action));
    if (validRows.length !== rowsToReview.length || !sameApprovalStage(validRows)) {
      setError("Pilih rencana pada tahap persetujuan yang sama.");
      sweetAlert.notifyWarning("Persetujuan belum diproses", "Tahap persetujuan pada baris terpilih harus sama.");
      return;
    }
    if (action === "approve") {
      const confirmed = await sweetAlert.confirm({
        title: `Setujui ${validRows.length} rencana?`,
        description: "Data akan diteruskan ke tahap persetujuan berikutnya.",
        confirmLabel: "Setujui",
      });
      if (!confirmed) return;
    }
    if (action === "reject" && !rejectReason?.trim()) return;
    setIsSaving(true);
    let failed = 0;
    for (const row of validRows) {
      const result = await mutateJobPlanApproval(row.planId as string, {
        action,
        userId,
        commandId: createJobPlanCommandId(`web-${action}`),
        expectedVersion: row.version as number,
        rejectReason: rejectReason || undefined,
      });
      if (!result.success) {
        failed += 1;
        setError(result.message);
      }
    }
    await load();
    setIsSaving(false);
    if (failed === 0) {
      sweetAlert.notifySuccess(action === "approve" ? "Rencana disetujui" : "Rencana ditolak", `${validRows.length} baris berhasil diproses.`);
      setSelectedRows([]);
    }
  }

  async function submitRows(rowsToSubmit: PlannerRow[]) {
    if (rowsToSubmit.length === 0 || isSaving) return;
    const validRows = rowsToSubmit.filter((row) => row.planId && row.version && row.approvalState === "DRAFT" && (row.sharedDraftId || canPerformJobPlanAction(row, "submit")));
    if (validRows.length !== rowsToSubmit.length) {
      setError("Pilih rencana draft yang sudah tersimpan.");
      return;
    }
    const confirmed = await sweetAlert.confirm({
      title: `Ajukan ${validRows.length} rencana?`,
      description: validRows.some((row) => row.urgent) ? "Tugas mengikuti persetujuan sesuai pembuatnya. Tugas terbit setelah persetujuan terpenuhi." : "Rencana akan diajukan sesuai alur persetujuan yang berlaku.",
      confirmLabel: "Ajukan",
    });
    if (!confirmed) return;
    setIsSaving(true);
    setError(null);
    let failed = 0;
    try {
      for (const row of validRows) {
        const validation = row.sharedDraftId ? validateJobPlanRuntimeDraft(createEditDraftFromRow(row)) : null;
        if (validation) {
          failed += 1;
          setError(validation);
          continue;
        }
        const result = row.sharedDraftId ? await submitSharedJobPlanDraft({
          ...buildCreateJobPlanRuntimePayload(createEditDraftFromRow(row), userId, "web-shared-draft"),
          draftItemId: row.sharedDraftId,
          linkedPlanId: row.sharedLinkedPlanId,
          draftRecord: buildJobPlanDraftRecord({
            ...createEditDraftFromRow(row), clientId: row.sharedDraftId, targetTotalText: row.durationText,
          }, { countdowns: activeCountdowns, employees, divisions, panels, jobTypes }),
        }) : await mutateJobPlanApproval((row.planId ?? row.editPlanId) as string, {
          action: "submit",
          userId,
          commandId: createJobPlanCommandId("web-submit"),
          expectedVersion: row.version as number,
        });
        if (!result.success) {
          failed += 1;
          setError(result.message);
        } else if (row.sharedDraftId) {
          setRemovedSharedDraftIds((current) => [...current, row.sharedDraftId as string]);
        }
      }
      await load(true);
    } catch {
      failed += 1;
      setError("Pengajuan belum terkonfirmasi. Muat ulang dan coba lagi; draft tetap tersimpan.");
    } finally {
      setIsSaving(false);
    }
    if (failed === 0) {
      sweetAlert.notifySuccess("Rencana diajukan", validRows.some((row) => row.urgent) ? `${validRows.length} tugas diajukan. Lihat status persetujuan terbaru pada daftar.` : `${validRows.length} rencana diajukan. Lihat tahap persetujuan pada daftar.`);
      setSelectedRows([]);
    }
  }

  function editRows(rowsToEdit: PlannerRow[]) {
    const validRows = rowsToEdit.filter(isEditablePersistedRow);
    if (validRows.length !== rowsToEdit.length) {
      setError("Pilih draft tersimpan atau plan ditolak milik pengaju.");
      return;
    }
    setEditDrafts((current) => {
      const currentIds = new Set(current.map((row) => row.editPlanId));
      return [
        ...current,
        ...validRows.filter((row) => !currentIds.has(row.planId as string)).map(createEditDraftFromRow),
      ];
    });
    setSelectedRows([]);
    setError(null);
  }

  function editRejectedRows(rowsToEdit: PlannerRow[]) {
    const validRows = rowsToEdit.filter((row) =>
      row.planId
      && row.version
      && row.approvalState === "REJECTED"
      && canPerformJobPlanAction(row, "edit_draft")
    );
    if (validRows.length !== rowsToEdit.length) {
      setError("Hanya plan rejected milik pengaju atau reviewer yang bisa diedit.");
      return;
    }
    setEditDrafts((current) => {
      const currentIds = new Set(current.map((row) => row.editPlanId));
      return [
        ...current,
        ...validRows.filter((row) => !currentIds.has(row.planId as string)).map(createEditDraftFromRow),
      ];
    });
    setMode("planner");
    setSelectedRows([]);
    setError(null);
  }

  async function cancelDraftRows(rowsToCancel: PlannerRow[]) {
    if (rowsToCancel.length === 0 || isSaving) return;
    const validRows = rowsToCancel.filter(isCancellablePlannerRow);
    if (validRows.length !== rowsToCancel.length) {
      setError("Hanya draft tersimpan atau plan ditolak milik pengaju/reviewer yang bisa dihapus.");
      return;
    }
    const confirmed = await sweetAlert.confirm({
      title: `Hapus ${validRows.length} draft/rejected?`,
      description: "Draft/rejected akan dibatalkan dan tidak tampil di daftar operasional.",
      confirmLabel: "Hapus",
      tone: "error",
    });
    if (!confirmed) return;
    setIsSaving(true);
    let failed = 0;
    for (const row of validRows) {
      const result = row.sharedDraftId ? await cancelSharedJobPlanDraft(row.sharedDraftId, userId, row.sharedLinkedPlanId, row.sharedLinkedPlanVersion) : await mutateJobPlanApproval(row.planId as string, {
        action: "cancel",
        userId,
        commandId: createJobPlanCommandId("web-cancel-draft"),
        expectedVersion: (row.version ?? row.editVersion) as number,
        reason: "Dihapus dari Web Job Plan",
      });
      if (!result.success) {
        failed += 1;
        setError(result.message);
      } else if (row.sharedDraftId) {
        setRemovedSharedDraftIds((current) => [...current, row.sharedDraftId as string]);
      }
    }
    await load();
    setIsSaving(false);
    if (failed === 0) {
      sweetAlert.notifySuccess("Draft/rejected dihapus", `${validRows.length} rencana dibatalkan.`);
      setSelectedRows([]);
      gridApi?.deselectAll();
    }
  }

  async function cancelRejectedRows(rowsToCancel: PlannerRow[]) {
    if (rowsToCancel.length === 0 || isSaving) return;
    const validRows = rowsToCancel.filter((row) =>
      row.planId
      && row.version
      && row.approvalState === "REJECTED"
      && canPerformJobPlanAction(row, "cancel")
    );
    if (validRows.length !== rowsToCancel.length) {
      setError("Hanya plan rejected milik pengaju atau reviewer yang bisa dihapus.");
      return;
    }
    const confirmed = await sweetAlert.confirm({
      title: `Hapus ${validRows.length} plan rejected?`,
      description: "Plan akan dibatalkan dan tidak tampil di daftar approval.",
      confirmLabel: "Hapus",
      tone: "error",
    });
    if (!confirmed) return;
    setIsSaving(true);
    let failed = 0;
    for (const row of validRows) {
      const result = await mutateJobPlanApproval(row.planId as string, {
        action: "cancel",
        userId,
        commandId: createJobPlanCommandId("web-cancel-rejected"),
        expectedVersion: row.version as number,
        reason: "Dihapus dari Web Job Plan",
      });
      if (!result.success) {
        failed += 1;
        setError(result.message);
      }
    }
    await load();
    setIsSaving(false);
    if (failed === 0) {
      sweetAlert.notifySuccess("Plan rejected dihapus", `${validRows.length} plan dibatalkan.`);
      setSelectedRows([]);
    }
  }

  async function submitRejectReason(reason: string) {
    setRejectDialogOpen(false);
    await reviewRows(selectedRows, "reject", reason);
  }

  async function downloadReport() {
    if (!gridApi || isLoading || isDownloading) return;
    setIsDownloading(true);
    try {
      const report = collectJobPlanGridReport(gridApi, "Rencana Pekerjaan", dateFilter);
      await downloadJobPlanReport(report, `job-plan-${workModeFilter}-${dateFilter}.xlsx`);
    } catch (error) { setError(error instanceof Error ? error.message : "Data belum bisa diunduh. Coba lagi."); }
    finally { setIsDownloading(false); }
  }

  function openReportPrint() {
    const visibleRows: PlannerRow[] = [];
    gridApi?.forEachNodeAfterFilterAndSort((node) => {
      if (node.data) visibleRows.push(node.data);
    });
    const kpLabel = kpOptions.find((option) => option.value === kpFilter)?.label ?? "";
    const qaLabel = qaOptions.find((option) => option.value === qaFilter)?.label ?? "";
    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow?.document;
    if (!doc) {
      iframe.remove();
      setError("Gagal menyiapkan halaman print.");
      return;
    }
    doc.open();
    doc.write(buildReportTableHtml(gridApi ? visibleRows : filteredRows, { date: dateFilter, kp: kpLabel, qa: qaLabel }));
    doc.close();
    window.setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      window.setTimeout(() => iframe.remove(), 1000);
    }, 100);
  }

  return (
    <div ref={plannerRootRef} className={isSheetOpen ? "fixed inset-0 z-[60] flex h-dvh min-h-0 min-w-0 flex-col bg-background" : "space-y-3"}>
      {isSheetOpen ? (
        <header className="shrink-0 border-b border-border bg-card px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <h1 ref={sheetHeadingRef} tabIndex={-1} className="text-lg font-semibold focus-visible:outline-2 focus-visible:outline-primary">Buat Plan</h1>
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                Tanggal Plan
                <input type="date" aria-label="Tanggal Plan" value={sheetDate} onChange={(event) => {
                  const nextDate = event.target.value;
                  if (!nextDate) return;
                  gridApi?.stopEditing();
                  setSheetDate(nextDate);
                  setDrafts(current => current.map(draft => ({ ...draft, taskDate: nextDate })));
                  setEditDrafts(current => current.map(draft => ({ ...draft, taskDate: nextDate })));
                  setAdditionalJobForm((current) => ({ ...current, breakText: minutesToDuration(jobPlanBreakMinutesForWindow(nextDate, current.startTime, current.finishTime)) }));
                }} disabled={isSaving} className="h-9 border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary" />
              </label>
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                Jam kerja
                <select aria-label="Jam kerja baris baru" value={defaultDraftWorkMode} disabled={isSaving} onChange={(event) => setWorkModeFilter(event.target.value as WorkMode)} className="h-9 border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary">
                  <option value="normal">Normal</option>
                  <option value="overtime">Lembur</option>
                </select>
              </label>
              <span className="text-sm text-muted-foreground" role="status">{drafts.length + editDrafts.length} baris belum disimpan</span>
            </div>
            <ActionButton sentenceCase disabled={isSaving} onClick={closePlanSheet}>Kembali ke daftar</ActionButton>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <ActionButton sentenceCase disabled={isSaving || planableCountdowns.length === 0} onClick={addDraft}>+ Tambah baris</ActionButton>
            <ActionButton sentenceCase disabled={isSaving} onClick={() => setAdditionalJobOpen(true)}>+ Jobdesc tambahan</ActionButton>
            <ActionButton sentenceCase variant="danger" disabled={isSaving || localSelectedDraftRows.length === 0} onClick={() => deletePlannerRows(localSelectedDraftRows)}>Hapus baris{localSelectedDraftRows.length ? ` (${localSelectedDraftRows.length})` : ""}</ActionButton>
            <ActionButton sentenceCase variant="primary" className="ml-auto" disabled={isSaving || drafts.length + editDrafts.length === 0} onClick={() => void saveDrafts()}>{isSaving ? "Menyimpan..." : "Simpan draft"}</ActionButton>
          </div>
        </header>
      ) : null}
      <div hidden={isSheetOpen} className="space-y-3">
      <div className="border border-border bg-card px-3 py-2 shadow-sm">
        <PageHeader
          eyebrow="PERENCANAAN KERJA"
          title={supplemental ? "Tambah / Ganti Jobdesc" : "Rencana Pekerjaan"}
          actions={(
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {(["planner", "approval", ...(!supplemental ? ["hours" as const] : [])] as const).map((nextMode) => (
                  <ActionButton key={nextMode} aria-pressed={mode === nextMode} variant={mode === nextMode ? "primary" : "default"} onClick={() => {
                    if (nextMode === "hours") {
                      setWorkModeFilter("all");
                    }
                    setMode(nextMode);
                  }}>
                    {nextMode === "planner" ? "Perencanaan" : nextMode === "approval" ? "Persetujuan" : "Lihat jam kerja"}
                  </ActionButton>
                ))}
              </div>
            </div>
          )}
        />
        {mode !== "hours" ? <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
          {selectedContext ? (
            <p className="text-[12px] text-muted-foreground">
              {selectedContext.unitName} · {selectedContext.panelName ?? "-"} · {selectedContext.jobName ?? selectedContext.label}
            </p>
          ) : null}
          {initialReplan && (!selectedContext || !isJobPlanCountdownPlannable(selectedContext)) ? <p className="text-[12px] text-muted-foreground" role="status">Pekerjaan ini belum dapat direncanakan lagi. Periksa status unit dan sisa waktu Countdown.</p> : null}
          </div>
          <p className="text-[11px] text-muted-foreground">{filteredRows.length} dari {rows.length} baris</p>
        </div> : null}
        {mode !== "hours" ? <div className="mt-2 flex flex-wrap gap-1.5">
          {summaryItems.slice(0, 3).map((item) => {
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
        </div> : null}
      </div>
      <div className="relative z-40 flex flex-wrap items-end gap-2 border border-border bg-card px-3 py-2">
        <label hidden={mode === "hours"} className="min-w-[8.5rem] flex-1 text-[11px] text-muted-foreground">
          Jam kerja
          <select aria-label="Jam kerja" value={workModeFilter} disabled={isSaving} onChange={event => setWorkModeFilter(event.target.value as JobPlanMode)} className="mt-1 h-8 w-full border border-border bg-background px-2 text-[12px] text-foreground">
            <option value="all">Semua jam kerja</option><option value="normal">Normal</option><option value="overtime">Lembur</option>
          </select>
        </label>
        <div className="min-w-[15.5rem] flex-1">
          <span className="text-[11px] text-muted-foreground">Tanggal</span>
          <CompactDateInput value={dateFilter} onChange={setDateFilter} className="mt-1" panelAlign="left" />
        </div>
        <label hidden={mode === "hours"} className="min-w-[8.5rem] flex-1 text-[11px] text-muted-foreground">
          KP
          <select value={kpFilter} onChange={(event) => setKpFilter(event.target.value)} className="mt-1 h-8 w-full border border-border bg-background px-2 text-[12px] text-foreground">
            <option value="">Semua KP</option>
            {kpOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label hidden={mode === "hours"} className="min-w-[8.5rem] flex-1 text-[11px] text-muted-foreground">
          QA
          <select value={qaFilter} onChange={(event) => setQaFilter(event.target.value)} className="mt-1 h-8 w-full border border-border bg-background px-2 text-[12px] text-foreground">
            <option value="">Semua QA</option>
            {qaOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="min-w-[8.5rem] flex-1 text-[11px] text-muted-foreground">
          Divisi
          <select aria-label="Divisi" value={divisionFilter} onChange={(event) => setDivisionFilter(event.target.value)} className="mt-1 h-8 w-full border border-border bg-background px-2 text-[12px] text-foreground">
            <option value="">Semua divisi</option>
            {divisionOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label hidden={mode === "hours"} className="min-w-[8.5rem] flex-1 text-[11px] text-muted-foreground">
          Status
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="mt-1 h-8 w-full border border-border bg-background px-2 text-[12px] text-foreground">
            <option value="">Semua status</option>
            {statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <ActionButton onClick={() => {
          setDateFilter(initialDate ?? toLocalDateValue());
          setKpFilter("");
          setQaFilter("");
          setDivisionFilter("");
          setStatusFilter("");
          setWorkModeFilter("all");
        }}>Reset filter</ActionButton>
        {mode !== "hours" ? <><ActionButton disabled={!gridApi || isLoading || isDownloading} onClick={() => void downloadReport()}>{isDownloading ? "Mengunduh..." : "Unduh Excel"}</ActionButton>
        <ActionButton onClick={openReportPrint}>Print</ActionButton></> : null}
      </div>
      {supplemental ? <Link href={`/monitoring/employee?date=${encodeURIComponent(dateFilter)}`} className="inline-flex min-h-11 items-center text-[12px] text-app-accent-ink hover:underline">Kembali ke Tugas</Link> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {mode === "planner" && canCreate ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex border border-border bg-card">
              {!supplemental && canCreateTechnical ? <button ref={sheetLaunchButtonRef} type="button" onClick={openPlanSheet} className="border-r border-border px-3 py-2 font-mono text-[12px] uppercase text-foreground hover:bg-muted">
                Buat Plan
              </button> : null}
              <button
                type="button"
                onClick={() => {
                  setAdditionalJobOpen(true);
                }}
                className="px-3 py-2 font-mono text-[12px] uppercase text-app-accent-ink hover:bg-primary/10"
              >
                {selfNonTechnicalOnly ? "+ Tugas nonteknis" : "+ Jobdesc tambahan"}
              </button>
            </div>
            {drafts.length + editDrafts.length > 0 ? (
              <div className="inline-flex border border-primary/30 bg-primary/[0.04]">
                <button type="button" disabled={isSaving} onClick={() => void saveDrafts()} className="border-r border-primary/20 px-3 py-2 font-mono text-[12px] uppercase text-app-accent-ink hover:bg-primary/10 disabled:opacity-40">
                  {isSaving ? "Menyimpan..." : drafts.length > 0 && drafts.every((row) => row.isNonTechnicalJob && row.employeeId === userId) && editDrafts.length === 0 ? "Terbitkan tugas" : "Simpan"}
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => {
                    setDrafts([]);
                    setEditDrafts([]);
                    setError(null);
                  }}
                  className="px-3 py-2 font-mono text-[12px] uppercase text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                >
                  Batal
                </button>
              </div>
            ) : null}
          </div>
        ) : <span />}
        {mode === "approval" && canApprove ? (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span>{selectedRows.length} dipilih</span>
            <ActionButton variant="success" disabled={!canBulkReviewSelected || isSaving} onClick={() => void reviewRows(approvableSelectedRows, "approve")}>Setujui</ActionButton>
            <ActionButton variant="danger" disabled={!canBulkReviewSelected || isSaving} onClick={() => setRejectDialogOpen(true)}>Tolak</ActionButton>
            {approvableSelectedRows.length > 0 && !sameApprovalStage(approvableSelectedRows) ? <span className="text-destructive">Tahap persetujuan harus sama.</span> : null}
          </div>
        ) : null}
        {mode === "approval" && canCreate && rejectedOwnerSelectedRows.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span>{rejectedOwnerSelectedRows.length} rejected dipilih</span>
            <ActionButton disabled={isSaving} onClick={() => editRejectedRows(rejectedOwnerSelectedRows)}>Edit Draft</ActionButton>
            <ActionButton variant="danger" disabled={isSaving} onClick={() => void cancelRejectedRows(rejectedOwnerSelectedRows)}>Hapus Rejected</ActionButton>
          </div>
        ) : null}
        {mode === "planner" && canCreate && selectedRows.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span>{selectedRows.length} dipilih</span>
            <ActionButton disabled={editableSelectedRows.length === 0 || isSaving} onClick={() => editRows(editableSelectedRows)}>Edit Draft</ActionButton>
            <ActionButton variant="success" disabled={submittableSelectedRows.length === 0 || isSaving} onClick={() => void submitRows(submittableSelectedRows)}>Ajukan</ActionButton>
            <ActionButton
              variant="danger"
              disabled={(localSelectedDraftRows.length === 0 && cancellableSelectedRows.length === 0) || isSaving}
              onClick={() => deletePlannerRows(selectedRows)}
            >
              Hapus Draft
            </ActionButton>
          </div>
        ) : null}
      </div>
      </div>
      <IssuedNonTechnicalTaskActions items={items.filter((item) => issuedPlanIds.includes(item.plan_id))} userId={userId} disabled={isSaving} onStart={(plan) => void startIssuedTask(plan)} />
      {isSheetOpen && error ? <p role="alert" className="shrink-0 border-b border-destructive/30 bg-card px-4 py-2 text-sm text-destructive">{error}</p> : null}
      {additionalJobOpen ? (
        <AdditionalJobDialog
          value={additionalJobForm}
          divisionOptions={teamOptions(additionalJobForm.isNonTechnicalJob)}
          unitOptions={additionalDialogUnitOptions}
          panelOptions={lazyPanels[`all:${additionalJobForm.carId}`] ?? panels.filter((item) => item.carId === additionalJobForm.carId)}
          countdowns={planableCountdowns.filter((item) => item.carId === additionalJobForm.carId && String(item.divisionId) === additionalJobForm.divisionId)}
          supplemental={supplemental}
          requestKind={requestKind}
          requestReason={requestReason}
          onKindChange={setRequestKind}
          onReasonChange={setRequestReason}
          replacesPlanId={replacesPlanId}
          replacedJobDescription={replacedJobDescription}
          canCreatePanel={canCreatePanel}
          ownRequestsOnly={ownRequestsOnly}
          nonTechnicalOnly={selfNonTechnicalOnly}
          error={error}
          onRetryOptions={() => { failedOptionKeysRef.current.clear(); setError(null); setAdditionalJobForm((current) => ({ ...current })); }}
          onPanelCreated={(record, path) => {
            const carId = record.carId;
            const option: JobPlanPanelOption = { value: String(record.id), label: path || [record.category, record.section, record.name].filter((name, index, names) => name && names.indexOf(name) === index).join(" / ") + (record.partNumber ? ` · ${record.partNumber}` : ""), panelName: record.section, partName: record.name, componentName: record.category, carId };
            setLazyPanels((current) => {
              const next = { ...current };
              for (const key of [`all:${carId}`, `all:${carId}:${record.category ?? ""}`, `${additionalJobForm.divisionId}:${carId}`]) {
                next[key] = uniqueByValue([...(current[key] ?? panels.filter(item => item.carId === carId && (!key.startsWith(`all:${carId}:`) || item.componentName === record.category))), option]);
              }
              return next;
            });
            updateAdditionalJobForm({ panelId: option.value, panelName: record.section, partName: record.name, componentName: record.category ?? "" });
          }}
          jobTypeOptions={additionalDialogJobOptions}
          employeeOptions={additionalDialogEmployeeOptions}
          onChange={updateAdditionalJobForm}
          onDivisionChange={changeAdditionalTeam}
          onUnitChange={changeAdditionalUnit}
          onTimeChange={changeAdditionalTime}
          onCancel={() => setAdditionalJobOpen(false)}
          onSubmit={addAdditionalJobDraft}
        />
      ) : null}
      {canCreate && employees.length === 0 ? (
        <p className="border border-warning/25 bg-warning/[0.06] px-3 py-2 text-sm text-warning">
          Referensi PIC belum tersedia. Pembuatan rencana ditahan agar tidak menebak PIC.
        </p>
      ) : null}
      {canCreate && mode === "planner" && instructionDraft ? <details key={`${instructionDraft.clientId}:${instructionDraft.coreId}`} open={isSheetOpen ? undefined : true} className={isSheetOpen ? "shrink-0 border-b border-border bg-card px-4 py-2" : undefined}>
        <summary className="cursor-pointer text-sm text-app-accent-ink focus-visible:outline-2 focus-visible:outline-primary">Instruksi dari riwayat</summary>
        <div className={isSheetOpen ? "mt-2 max-h-40 overflow-auto" : "mt-2"}>
          <JobPlanInstructionSuggestions userId={userId} coreId={instructionDraft.coreId} onChoose={applyInstruction} />
        </div>
      </details> : null}
      {mode === "hours" && !isSheetOpen ? <JobPlanHoursTree rows={rows} employees={employees} date={dateFilter} divisionFilter={divisionFilter} loading={isLoading} error={error} onRetry={() => void load()} /> : <ContextMenu.Root onOpenChange={(open) => { if (!open) setContextRowId(null); }}>
        <ContextMenu.Trigger asChild disabled={!canCreate || mode !== "planner" || isSaving}>
          <div
            className={isSheetOpen ? "flex min-h-0 flex-1 flex-col" : undefined}
            onKeyDownCapture={(event) => {
              if (!["Delete", "Backspace"].includes(event.key) || event.ctrlKey || event.metaKey || event.altKey || isTextEditingTarget(event.target) || !gridApi || gridApi.getEditingCells().length > 0) return;
              const selected = gridApi.getSelectedRows();
              const focused = gridApi.getFocusedCell();
              const row = focused ? gridApi.getDisplayedRowAtIndex(focused.rowIndex)?.data : undefined;
              if (deletePlannerRows(selected.length ? selected : row ? [row] : [])) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
            onContextMenuCapture={(event) => {
              const element = event.target instanceof Element ? event.target.closest<HTMLElement>(".ag-row[row-id]") : null;
              const rowId = element?.getAttribute("row-id");
              if (isTextEditingTarget(event.target) || !rowId || !displayedRows.some((row) => row.clientId === rowId)) {
                event.stopPropagation();
                return;
              }
              setContextRowId(rowId);
              if (!gridApi?.getSelectedRows().some((row) => row.clientId === rowId)) {
                gridApi?.deselectAll();
                gridApi?.getRowNode(rowId)?.setSelected(true);
              }
            }}
          >
            <SmsAgGrid<PlannerRow>
              heightClassName={isSheetOpen ? "min-h-0 flex-1" : "h-[calc(100vh-330px)] min-h-[28rem]"}
              rowData={displayedRows}
              columnDefs={isSheetOpen ? sheetColumnDefs : columnDefs}
              getRowId={(params) => params.data.clientId}
              loading={isLoading}
              rowSelection="multiple"
              singleClickEdit
              enterNavigatesVertically
              enterNavigatesVerticallyAfterEdit
              tabToNextCell={tabToNextCell}
              defaultColDef={defaultColDef}
              onGridReady={(event: GridReadyEvent<PlannerRow>) => setGridApi(event.api)}
              onSelectionChanged={(event: SelectionChangedEvent<PlannerRow>) => {
                const selected = event.api.getSelectedRows();
                setSelectedRows(selected);
                selectInstructionDraft(selected.find((row) => row.isNew || row.editPlanId));
              }}
              onCellClicked={(event) => selectInstructionDraft(event.data && (event.data.isNew || event.data.editPlanId) ? event.data : null)}
              onCellValueChanged={updateDraft}
              onCellKeyDown={(event) => {
                if ("column" in event) void handleGridKeyDown(event);
              }}
              emptyMessage={isSheetOpen ? "Klik Tambah baris atau Jobdesc tambahan untuk mengisi plan." : "Belum ada Job Plan."}
            />
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="z-[250] min-w-40 border border-border bg-popover p-1 text-popover-foreground shadow-md">
            <ContextMenu.Item
              disabled={!canCreate || mode !== "planner" || isSaving || contextDeleteCount === 0}
              onSelect={() => deletePlannerRows(contextRows)}
              className="flex cursor-default select-none items-center justify-between gap-6 px-3 py-2 text-sm text-destructive outline-none focus:bg-destructive/10 data-[disabled]:opacity-40"
            >
              {contextDeleteCount > 1 ? `Hapus ${contextDeleteCount} baris` : "Hapus baris"}
              <span className="text-xs text-muted-foreground">Delete</span>
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>}
      {isSheetOpen ? <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-4 py-2 text-xs text-muted-foreground">
        <span>Tab pindah kolom · Enter tambah baris · Delete hapus baris · Ctrl+V tempel dari Excel</span>
        <span>Simpan draft, lalu ajukan dari daftar.</span>
      </footer> : null}
      {rejectDialogOpen ? (
        <RejectReasonDialog
          count={approvableSelectedRows.length}
          stage={approvableSelectedRows[0]?.approval ?? "-"}
          isSaving={isSaving}
          onCancel={() => setRejectDialogOpen(false)}
          onSubmit={(reason) => void submitRejectReason(reason)}
        />
      ) : null}
      {targetReductionDialog ? (
        <CountdownTargetReductionDialog
          open
          countdown={targetReductionDialog.countdown}
          plan={targetReductionDialog.plan}
          onClose={() => setTargetReductionDialog(null)}
          onSaved={(reduction, message) => {
            setCountdownOverrides((current) => ({
              ...current,
              [reduction.countdownId]: {
                targetTotalHours: reduction.targetHours,
                remainingHours: reduction.remainingHours,
                availablePlanHours: reduction.remainingHours,
              },
            }));
            sweetAlert.notifySuccess("Target dipangkas", message);
          }}
          onRefresh={async () => {
            await load(true);
            router.refresh();
          }}
        />
      ) : null}
      {extensionCountdown ? <CountdownRevisionRequestDialog open countdown={extensionCountdown} onClose={() => setExtensionCountdown(null)} onSubmitted={async () => { await load(true); router.refresh(); }} onNotifyError={(title, message) => sweetAlert.notifyError(title, message)} onNotifySuccess={(title, message) => sweetAlert.notifySuccess(title, message)} /> : null}
      {sweetAlert.alertElement}
    </div>
  );
}
