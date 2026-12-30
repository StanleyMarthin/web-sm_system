import type { CountdownTargetReductionResult } from "@smsystem/contracts/countdown";
import type { CommandIntent } from "@/shared/api/command-intent";
import { formatSmsDurationMinutes, parseSmsDurationMinutes } from "@/shared/datagrid/parsers";
import { canPerformJobPlanAction } from "@/modules/job-plan/job-plan-planner";
import { humanizeCodeLabel } from "@/shared/format/humanize";

export interface TargetReductionValidationInput {
  desiredRemainingText: string;
  reason: string;
  currentTargetMinutes: number;
  currentActualMinutes: number;
  currentRemainingMinutes: number;
  hasPlan: boolean;
}

export type TargetReductionValidationResult =
  | {
      valid: true;
      remainingMinutes: number;
      newTargetMinutes: number;
      reductionMinutes: number;
      reason: string;
    }
  | {
      valid: false;
      error: string;
    };

export type TargetReductionApiResult =
  | {
      success: true;
      message: string;
      reduction: CountdownTargetReductionResult;
    }
  | {
      success: false;
      status?: number;
      message: string;
      errorCode?: string;
      data?: Record<string, unknown>;
    };

export type TargetReductionOutcome =
  | {
      kind: "saved";
      message: string;
      reduction: CountdownTargetReductionResult;
      shouldClose: true;
      shouldRefresh: true;
      saved: true;
    }
  | {
      kind: "saved_sync_pending";
      message: string;
      shouldClose: false;
      shouldRefresh: true;
      saved: true;
    }
  | {
      kind: "plan_partial";
      message: string;
      shouldClose: false;
      shouldRefresh: true;
      saved: false;
      nextPlanVersion?: number;
    }
  | {
      kind: "error";
      message: string;
      shouldClose: false;
      shouldRefresh: false;
      saved: false;
    };

export function hoursToMinutes(hours: number | null | undefined): number {
  const numeric = Number(hours ?? 0);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.round(numeric * 60));
}

export function formatHoursAsHhmm(hours: number | null | undefined): string {
  return formatSmsDurationMinutes(hoursToMinutes(hours));
}

export function formatSignedDeltaHhmm(hours: number | null | undefined): string {
  if (hours == null || !Number.isFinite(hours)) return "-";
  const minutes = Math.round(hours * 60);
  if (minutes === 0) return "00:00";
  const prefix = minutes > 0 ? "+" : "-";
  return `${prefix}${formatSmsDurationMinutes(Math.abs(minutes))}`;
}

export function resolveCountdownReductionSummary(countdown: {
  targetHoursInitial: number;
  timeExtensionHours: number;
  timeReductionHours?: number | null;
  targetHoursRevised: number;
  totalActualHours: number;
  remainingHours: number;
  overrunHours?: number | null;
}) {
  const computedOverrunHours =
    countdown.overrunHours != null
      ? Math.max(0, Number(countdown.overrunHours))
      : Math.max(0, Number(countdown.totalActualHours ?? 0) - Number(countdown.targetHoursRevised ?? 0));
  const overrunMinutes = hoursToMinutes(computedOverrunHours);

  return {
    initialText: formatHoursAsHhmm(countdown.targetHoursInitial),
    additionsText: formatHoursAsHhmm(countdown.timeExtensionHours),
    reductionsText: formatHoursAsHhmm(countdown.timeReductionHours ?? 0),
    effectiveTargetText: formatHoursAsHhmm(countdown.targetHoursRevised),
    actualText: formatHoursAsHhmm(countdown.totalActualHours),
    remainingText: formatHoursAsHhmm(countdown.remainingHours),
    overrunText: formatSmsDurationMinutes(overrunMinutes),
    hasOverrun: overrunMinutes > 0,
  };
}

export function validateTargetReductionDraft(
  input: TargetReductionValidationInput,
): TargetReductionValidationResult {
  const parsed = parseSmsDurationMinutes(input.desiredRemainingText, "Sisa waktu baru");
  if (parsed.error || parsed.value == null) {
    return {
      valid: false,
      error: parsed.error ?? "Isi sisa waktu baru dengan format HH:mm, misalnya 02:00.",
    };
  }

  const remainingMinutes = parsed.value;
  if (remainingMinutes < 0) {
    return { valid: false, error: "Sisa waktu baru tidak boleh kurang dari 00:00." };
  }
  if (input.hasPlan && remainingMinutes <= 0) {
    return {
      valid: false,
      error: "Pemangkasan dari Plan memerlukan sisa waktu lebih dari 00:00.",
    };
  }
  if (remainingMinutes >= input.currentRemainingMinutes) {
    return {
      valid: false,
      error: "Sisa waktu baru harus lebih kecil dari sisa waktu saat ini.",
    };
  }

  const newTargetMinutes = input.currentActualMinutes + remainingMinutes;
  const reductionMinutes = input.currentTargetMinutes - newTargetMinutes;
  if (reductionMinutes <= 0) {
    return {
      valid: false,
      error: "Target efektif baru harus lebih kecil dari target saat ini.",
    };
  }

  const trimmedReason = input.reason.trim();
  if (!trimmedReason) {
    return { valid: false, error: "Alasan pemangkasan target wajib diisi." };
  }
  if (trimmedReason.length > 1000) {
    return { valid: false, error: "Alasan pemangkasan maksimal 1000 karakter." };
  }

  return {
    valid: true,
    remainingMinutes,
    newTargetMinutes,
    reductionMinutes,
    reason: trimmedReason,
  };
}

export function buildTargetReductionCommandId(
  intent: CommandIntent,
  fingerprint: {
    countdownId: string;
    remainingMinutes: number;
    expectedTargetMinutes: number;
    expectedActualMinutes: number;
    reason: string;
    planId?: string;
  },
): string {
  const key = intent.key({
    countdownId: fingerprint.countdownId,
    remainingMinutes: fingerprint.remainingMinutes,
    expectedTargetMinutes: fingerprint.expectedTargetMinutes,
    expectedActualMinutes: fingerprint.expectedActualMinutes,
    reason: fingerprint.reason.trim(),
    planId: fingerprint.planId ?? null,
  });
  return `red-${key}`.slice(0, 64);
}

export function interpretTargetReductionResult(
  result: TargetReductionApiResult,
): TargetReductionOutcome {
  if (result.success) {
    return {
      kind: "saved",
      message: result.reduction.reused
        ? "Pemangkasan target sudah tercatat dan saldo Tugas kini tersinkron."
        : result.message || "Target Countdown berhasil dipangkas.",
      reduction: result.reduction,
      shouldClose: true,
      shouldRefresh: true,
      saved: true,
    };
  }

  if (result.errorCode === "COUNTDOWN_BALANCE_SYNC_PENDING" || result.data?.saved === true) {
    return {
      kind: "saved_sync_pending",
      message:
        result.message ||
        "Target sudah tersimpan di Countdown, tetapi sinkronisasi saldo Tugas tertunda. Klik Sinkronkan ulang dengan isian yang sama.",
      shouldClose: false,
      shouldRefresh: true,
      saved: true,
    };
  }

  if (result.errorCode === "COUNTDOWN_TARGET_PARTIAL" || result.data?.planCorrected === true) {
    const nextPlanVersion =
      typeof result.data?.planVersion === "number" && Number.isInteger(result.data.planVersion)
        ? result.data.planVersion
        : undefined;
    return {
      kind: "plan_partial",
      message:
        result.message ||
        "Jam Plan sudah direvisi, tetapi pemangkasan Countdown belum tersimpan. Coba simpan kembali dengan isian yang sama.",
      shouldClose: false,
      shouldRefresh: true,
      saved: false,
      nextPlanVersion,
    };
  }

  return {
    kind: "error",
    message: result.message || "Pemangkasan target belum dapat diproses. Isian tetap tersimpan.",
    shouldClose: false,
    shouldRefresh: false,
    saved: false,
  };
}

export interface ExecuteTargetReductionInput {
  countdownId: string;
  desiredRemainingText: string;
  reason: string;
  currentTargetMinutes: number;
  currentActualMinutes: number;
  currentRemainingMinutes: number;
  plan?: { planId: string; expectedVersion: number };
  intent: CommandIntent;
  submitReduction: (
    countdownId: string,
    input: {
      commandId: string;
      remainingMinutes: number;
      expectedTargetMinutes: number;
      expectedActualMinutes: number;
      reason: string;
      plan?: { planId: string; expectedVersion: number };
    },
  ) => Promise<TargetReductionApiResult>;
}

export async function executeTargetReductionSubmit(
  input: ExecuteTargetReductionInput,
): Promise<
  | { stage: "validation_error"; message: string }
  | { stage: "completed"; commandId: string; outcome: TargetReductionOutcome }
> {
  const validation = validateTargetReductionDraft({
    desiredRemainingText: input.desiredRemainingText,
    reason: input.reason,
    currentTargetMinutes: input.currentTargetMinutes,
    currentActualMinutes: input.currentActualMinutes,
    currentRemainingMinutes: input.currentRemainingMinutes,
    hasPlan: Boolean(input.plan),
  });

  if (!validation.valid) {
    return { stage: "validation_error", message: validation.error };
  }

  const commandId = buildTargetReductionCommandId(input.intent, {
    countdownId: input.countdownId,
    remainingMinutes: validation.remainingMinutes,
    expectedTargetMinutes: input.currentTargetMinutes,
    expectedActualMinutes: input.currentActualMinutes,
    reason: validation.reason,
    planId: input.plan?.planId,
  });

  const apiResult = await input.submitReduction(input.countdownId, {
    commandId,
    remainingMinutes: validation.remainingMinutes,
    expectedTargetMinutes: input.currentTargetMinutes,
    expectedActualMinutes: input.currentActualMinutes,
    reason: validation.reason,
    ...(input.plan
      ? {
          plan: {
            planId: input.plan.planId,
            expectedVersion: input.plan.expectedVersion,
          },
        }
      : {}),
  });

  return {
    stage: "completed",
    commandId,
    outcome: interpretTargetReductionResult(apiResult),
  };
}

export function canReduceTargetForCountdownDetail(input: {
  status: string;
  extensionRequestStatus: string | null | undefined;
  canReduceTarget?: boolean;
}): boolean {
  const active = input.status === "PLAN" || input.status === "PROSES";
  return (
    Boolean(input.canReduceTarget) &&
    active &&
    input.extensionRequestStatus !== "REQUESTED" &&
    input.extensionRequestStatus !== "MO_REVIEW"
  );
}

const REVIEW_APPROVAL_STATES = new Set([
  "DIVISION_REVIEW",
  "UNIT_REVIEW",
  "MANAGEMENT_REVIEW",
]);

export function canReduceTargetFromPlanRow(
  row: {
    isNew?: boolean;
    editPlanId?: string;
    planId?: string | null;
    coreId?: string | null;
    version?: number | null;
    approvalState?: string | null;
    availableActions?: string[];
  },
  hasSubmitApprovalPermission: boolean,
): boolean {
  return (
    hasSubmitApprovalPermission &&
    !row.isNew &&
    !row.editPlanId &&
    Boolean(row.planId) &&
    Boolean(row.coreId) &&
    typeof row.version === "number" &&
    row.version > 0 &&
    REVIEW_APPROVAL_STATES.has(String(row.approvalState ?? "")) &&
    canPerformJobPlanAction({ availableActions: row.availableActions }, "correct")
  );
}

const MONITORING_ACTIVE_STATUSES = new Set(["PROSES", "OP", "ON_PROGRESS", "ONPROGRESS"]);

export function canRequestExtensionFromMonitoring(
  row: {
    planId?: string | null;
    countdownId?: string | null;
    coreId?: string | null;
    countdownStatus?: string | null;
    executionStatus?: string | null;
    actualStatus?: string | null;
    countdownRemainingHours?: number | null;
    remainingHours?: number | null;
  },
  canRequestRevision: boolean,
): boolean {
  if (!canRequestRevision) return false;
  if (!row.planId || !(row.countdownId || row.coreId)) return false;

  const countdownStatus = row.countdownStatus?.trim().toUpperCase() ?? "";
  const fallbackStatus = (row.executionStatus ?? row.actualStatus ?? "").trim().toUpperCase();
  const effectiveStatus = countdownStatus || fallbackStatus;
  return MONITORING_ACTIVE_STATUSES.has(effectiveStatus);
}

const revisionTypeLabels: Record<string, string> = {
  EXTENSION: "Tambahan waktu",
  REDUCTION: "Pemangkasan target",
  CORRECTION: "Koreksi target",
};

const revisionReferenceLabels: Record<string, string> = {
  MONITORING: "Monitoring",
  JOB_PLAN: "Job Plan",
  PLAN: "Job Plan",
  MO_REVIEW: "Eskalasi MO",
  TARGET_REDUCTION: "Pemangkasan target",
  COUNTDOWN: "Countdown",
};

export function formatRevisionTypeLabel(type: string | null | undefined): string {
  if (!type) return "-";
  const normalized = type.trim().toUpperCase();
  return revisionTypeLabels[normalized] ?? humanizeCodeLabel(type);
}

export function formatRevisionReferenceLabel(referenceType: string | null | undefined): string {
  if (!referenceType) return "Countdown";
  const normalized = referenceType.trim().toUpperCase();
  return revisionReferenceLabels[normalized] ?? humanizeCodeLabel(referenceType);
}

export function formatRevisionActor(entry: {
  employeeName?: string | null;
  changedBy?: string | null;
}): string {
  return entry.employeeName?.trim() || entry.changedBy?.trim() || "-";
}

export function formatRevisionCreatedAt(value: string | null | undefined): string {
  if (!value) return "-";
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}
