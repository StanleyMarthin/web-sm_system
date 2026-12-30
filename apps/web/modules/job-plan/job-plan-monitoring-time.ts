import type { JobPlanRecord } from "@smsystem/contracts/job-plan";
import {
  canPerformJobPlanAction,
  type JobPlanRuntimeDisplayRow,
} from "./job-plan-planner";

export type MonitoringClockMode = "open" | "closed" | "none";

export interface MonitoringClockDraft {
  mode: MonitoringClockMode;
  originalStart: string;
  originalFinish: string;
  actualStart: string;
  actualFinish: string;
  lastFinishAt: string;
}

const OPEN_STATES = new Set(["RUNNING", "HOLD"]);
const CLOSED_STATES = new Set(["FINISHED_PENDING_VALIDATION", "VALIDATED"]);

export function formatLocalDateTimeInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const DRAFT_VALUE_PATTERN = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d$/;
const CLOCK_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function getClockTimeFromDraftValue(value: string): string {
  return DRAFT_VALUE_PATTERN.test(value) ? value.slice(11, 16) : "";
}

export function applyClockTimeToDraftValue(value: string, time: string): string | null {
  const match = DRAFT_VALUE_PATTERN.exec(value);
  if (!match || !CLOCK_TIME_PATTERN.test(time)) return null;
  return `${match[1]}T${time}`;
}

export function formatActualClockDisplay(value: string | null | undefined): string {
  if (!value) return "";
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    return formatLocalDateTimeInput(value).slice(11, 16);
  }
  return value.match(/(?:^|[T ])((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/)?.[1] ?? "";
}

export function canOpenMonitoringReview(
  row: JobPlanRuntimeDisplayRow,
  canMonitor: boolean,
  actual?: JobPlanRecord,
): boolean {
  if (!canMonitor || !canPerformJobPlanAction(row, "monitor")) return false;
  if (!row.planId || !row.version) return false;
  if (row.ledgerState === "FINALIZED" || actual?.actualSubmittedToLedger) return false;
  const hasActualStart = Boolean(
    row.actualStartAt ?? (OPEN_STATES.has(row.executionState) ? row.activeSegmentStartedAt : null),
  );
  return row.accumulatedWorkMinutes > 0 || hasActualStart;
}

export function canEditMonitoringClock(
  row: JobPlanRuntimeDisplayRow,
  canMonitor: boolean,
  actual?: JobPlanRecord,
): boolean {
  if (!canMonitor || !canPerformJobPlanAction(row, "monitor")) return false;
  if (row.ledgerState === "FINALIZED" || actual?.actualSubmittedToLedger) return false;
  const hasStart = Boolean(
    row.actualStartAt ?? (OPEN_STATES.has(row.executionState) ? row.activeSegmentStartedAt : null),
  );
  if (!hasStart) return false;
  if (OPEN_STATES.has(row.executionState)) return true;
  return CLOSED_STATES.has(row.executionState) && Boolean(row.actualFinishAt);
}

export function createMonitoringClockDraft(row: JobPlanRuntimeDisplayRow): MonitoringClockDraft {
  const isOpen = OPEN_STATES.has(row.executionState);
  const isClosed = CLOSED_STATES.has(row.executionState);
  const startSource = row.actualStartAt ?? (isOpen ? row.activeSegmentStartedAt : null);
  const originalStart = startSource ? formatLocalDateTimeInput(startSource) : "";
  const originalFinish = isClosed && row.actualFinishAt ? formatLocalDateTimeInput(row.actualFinishAt) : "";
  const lastFinishAt = isOpen && row.actualFinishAt ? formatLocalDateTimeInput(row.actualFinishAt) : "";
  const mode: MonitoringClockMode = isOpen && originalStart
    ? "open"
    : isClosed && originalStart && originalFinish
      ? "closed"
      : "none";
  return {
    mode,
    originalStart,
    originalFinish,
    actualStart: originalStart,
    actualFinish: originalFinish,
    lastFinishAt,
  };
}

export function hasMonitoringClockChanged(draft: MonitoringClockDraft): boolean {
  if (draft.mode === "none") return false;
  if (draft.actualStart !== draft.originalStart) return true;
  return draft.mode === "closed" && draft.actualFinish !== draft.originalFinish;
}

export function validateMonitoringClockDraft(
  draft: MonitoringClockDraft,
  noteText: string,
  now = new Date(),
): string | null {
  if (!hasMonitoringClockChanged(draft)) return null;
  if (!noteText.trim()) return "Catatan wajib untuk koreksi jam aktual.";
  const startDate = new Date(draft.actualStart);
  if (Number.isNaN(startDate.getTime()) || startDate.getTime() > now.getTime()) {
    return "Jam mulai aktual tidak boleh melebihi waktu sekarang.";
  }
  if (draft.mode === "open") {
    if (draft.lastFinishAt) {
      const lastEnd = new Date(draft.lastFinishAt);
      if (!Number.isNaN(lastEnd.getTime()) && startDate.getTime() >= lastEnd.getTime()) {
        return "Jam mulai aktual harus sebelum akhir sesi terakhir.";
      }
    }
    return null;
  }
  const finishDate = new Date(draft.actualFinish);
  if (
    Number.isNaN(finishDate.getTime()) ||
    finishDate.getTime() <= startDate.getTime() ||
    finishDate.getTime() > now.getTime()
  ) {
    return "Jam selesai aktual harus setelah jam mulai dan tidak melebihi waktu sekarang.";
  }
  return null;
}

export function buildMonitoringClockPayload(
  draft: MonitoringClockDraft,
): { changed: false } | { changed: true; actualStart: string; actualFinish?: string } {
  if (!hasMonitoringClockChanged(draft)) return { changed: false };
  const actualStart = new Date(draft.actualStart).toISOString();
  if (draft.mode === "open") {
    return { changed: true, actualStart };
  }
  return {
    changed: true,
    actualStart,
    actualFinish: new Date(draft.actualFinish).toISOString(),
  };
}

export function monitoringClockSummary(row: JobPlanRuntimeDisplayRow): string {
  const startSource = row.actualStartAt ?? (OPEN_STATES.has(row.executionState) ? row.activeSegmentStartedAt : null);
  const start = formatActualClockDisplay(startSource) || "-";
  const finish = formatActualClockDisplay(row.actualFinishAt) || "-";
  return `${start} - ${finish}`;
}
