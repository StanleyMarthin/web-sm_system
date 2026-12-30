import { expect, test } from "bun:test";
import type { JobPlanRecord } from "@smsystem/contracts/job-plan";
import type { JobPlanRuntimeDisplayRow } from "../../../modules/job-plan/job-plan-planner";
import {
  applyClockTimeToDraftValue,
  buildMonitoringClockPayload,
  canEditMonitoringClock,
  canOpenMonitoringReview,
  createMonitoringClockDraft,
  formatActualClockDisplay,
  formatLocalDateTimeInput,
  getClockTimeFromDraftValue,
  hasMonitoringClockChanged,
  monitoringClockSummary,
  validateMonitoringClockDraft,
} from "../../../modules/job-plan/job-plan-monitoring-time";

function localIso(hour: number, minute: number) {
  return new Date(2026, 9, 31, hour, minute).toISOString();
}

test("clock-only correction retains the date of an overnight finish", () => {
  expect(applyClockTimeToDraftValue("2026-12-08T02:00", "01:15")).toBe("2026-12-08T01:15");
});

const baseRow: JobPlanRuntimeDisplayRow = {
  isNew: false,
  planId: "plan-1",
  coreId: "core-1",
  carId: "car-1",
  unitName: "Unit A",
  panelId: 1,
  panelName: "Panel A",
  jobDescription: "Las Rangka",
  employeeId: "EMP-1",
  employeeName: "Budi",
  divisionName: "Body",
  taskDate: "2026-10-31",
  startTime: "06:00",
  finishTime: "15:00",
  durationText: "08:00",
  targetTotalText: "08:00",
  remainingText: "04:00",
  approval: "Disetujui",
  approvalState: "APPROVED",
  execution: "Berjalan",
  executionState: "RUNNING",
  executionStatus: "onprogress",
  progressPercent: 40,
  ledger: "Terbuka",
  ledgerState: "OPEN",
  sync: "Synced",
  createdBy: "KD-1",
  version: 7,
  availableActions: ["monitor"],
  accumulatedWorkMinutes: 60,
  persistedWorkMinutes: 60,
  unverifiedWorkMinutes: 0,
  monitoringHistory: [],
  actualStartAt: localIso(8, 0),
  actualFinishAt: null,
  activeSegmentStartedAt: localIso(8, 0),
  note: "",
  isPriority: false,
  error: null,
};

test("RUNNING and HOLD allow start-only clock edit when authorized and started", () => {
  expect(canEditMonitoringClock(baseRow, true)).toBe(true);
  expect(canEditMonitoringClock({ ...baseRow, executionState: "HOLD", actualFinishAt: localIso(9, 0) }, true)).toBe(true);

  // Fallback to activeSegmentStartedAt when actualStartAt is null (never plan startTime)
  const fallbackRow = { ...baseRow, actualStartAt: null, activeSegmentStartedAt: localIso(8, 15) };
  expect(canEditMonitoringClock(fallbackRow, true)).toBe(true);
  const draft = createMonitoringClockDraft(fallbackRow);
  expect(draft.mode).toBe("open");
  expect(draft.actualStart).toContain("T08:15");
  expect(draft.actualFinish).toBe("");
});

test("closed FINISHED_PENDING_VALIDATION and VALIDATED allow start+finish clock edit", () => {
  const closedRow: JobPlanRuntimeDisplayRow = {
    ...baseRow,
    executionState: "FINISHED_PENDING_VALIDATION",
    actualFinishAt: localIso(10, 30),
  };
  expect(canEditMonitoringClock(closedRow, true)).toBe(true);
  expect(canEditMonitoringClock({ ...closedRow, executionState: "VALIDATED" }, true)).toBe(true);

  const draft = createMonitoringClockDraft(closedRow);
  expect(draft.mode).toBe("closed");
  expect(draft.actualStart).toContain("T08:00");
  expect(draft.actualFinish).toContain("T10:30");
});

test("unauthorized, NOT_STARTED, final ledger, or missing actual start cannot edit clock", () => {
  expect(canEditMonitoringClock(baseRow, false)).toBe(false);
  expect(canEditMonitoringClock({ ...baseRow, availableActions: [] }, true)).toBe(false);
  expect(canEditMonitoringClock({ ...baseRow, executionState: "NOT_STARTED" }, true)).toBe(false);
  expect(canEditMonitoringClock({ ...baseRow, actualStartAt: null, activeSegmentStartedAt: null }, true)).toBe(false);
  expect(canEditMonitoringClock({ ...baseRow, ledgerState: "FINALIZED" }, true)).toBe(false);
  expect(canEditMonitoringClock(baseRow, true, { actualSubmittedToLedger: true } as JobPlanRecord)).toBe(false);
});

test("open start-only correction omits actualFinish and verifiedTotalMinutes and requires note", () => {
  const draft = createMonitoringClockDraft(baseRow);
  const edited = { ...draft, actualStart: "2026-10-31T07:30" };
  expect(hasMonitoringClockChanged(edited)).toBe(true);

  expect(validateMonitoringClockDraft(edited, "", new Date(2026, 9, 31, 12, 0))).toBe("Catatan wajib untuk koreksi jam aktual.");
  expect(validateMonitoringClockDraft(edited, "Koreksi mulai", new Date(2026, 9, 31, 7, 0))).toBe("Jam mulai aktual tidak boleh melebihi waktu sekarang.");
  expect(validateMonitoringClockDraft(edited, "Koreksi mulai", new Date(2026, 9, 31, 12, 0))).toBeNull();

  const payload = buildMonitoringClockPayload(edited);
  expect(payload).toEqual({
    changed: true,
    actualStart: new Date("2026-10-31T07:30").toISOString(),
  });
  expect(payload).not.toHaveProperty("actualFinish");
});

test("HOLD rejects start after existing last end and keeps last end readonly", () => {
  const holdRow: JobPlanRuntimeDisplayRow = {
    ...baseRow,
    executionState: "HOLD",
    actualFinishAt: localIso(9, 0),
  };
  const draft = createMonitoringClockDraft(holdRow);
  expect(draft.mode).toBe("open");
  expect(draft.lastFinishAt).toContain("T09:00");
  const bad = { ...draft, actualStart: "2026-10-31T09:15" };
  expect(validateMonitoringClockDraft(bad, "Lewat", new Date(2026, 9, 31, 12, 0))).toBe(
    "Jam mulai aktual harus sebelum akhir sesi terakhir.",
  );
});

test("closed correction sends actualStart and actualFinish and validates order", () => {
  const closedRow: JobPlanRuntimeDisplayRow = {
    ...baseRow,
    executionState: "FINISHED_PENDING_VALIDATION",
    actualFinishAt: localIso(10, 30),
  };
  const draft = createMonitoringClockDraft(closedRow);
  const bad = { ...draft, actualFinish: "2026-10-31T07:30" };
  expect(validateMonitoringClockDraft(bad, "Salah", new Date(2026, 9, 31, 12, 0))).toBe(
    "Jam selesai aktual harus setelah jam mulai dan tidak melebihi waktu sekarang.",
  );

  const edited = { ...draft, actualFinish: "2026-10-31T11:00" };
  expect(validateMonitoringClockDraft(edited, "Lupa selesai", new Date(2026, 9, 31, 12, 0))).toBeNull();
  expect(buildMonitoringClockPayload(edited)).toEqual({
    changed: true,
    actualStart: new Date("2026-10-31T08:00").toISOString(),
    actualFinish: new Date("2026-10-31T11:00").toISOString(),
  });
});

test("applyClockTimeToDraftValue keeps the same date for same-day edits", () => {
  expect(getClockTimeFromDraftValue("2026-10-31T08:15")).toBe("08:15");
  expect(applyClockTimeToDraftValue("2026-10-31T08:15", "07:45")).toBe("2026-10-31T07:45");
  expect(applyClockTimeToDraftValue("2026-10-31T08:15", "23:59")).toBe("2026-10-31T23:59");
});

test("applyClockTimeToDraftValue preserves an overnight date and never rolls the day", () => {
  expect(applyClockTimeToDraftValue("2026-10-30T22:00", "01:30")).toBe("2026-10-30T01:30");
  expect(applyClockTimeToDraftValue("2026-10-30T22:00", "00:00")).toBe("2026-10-30T00:00");
});

test("applyClockTimeToDraftValue rejects invalid HH:mm and bad base values", () => {
  expect(applyClockTimeToDraftValue("2026-10-31T08:15", "")).toBeNull();
  expect(applyClockTimeToDraftValue("2026-10-31T08:15", "24:00")).toBeNull();
  expect(applyClockTimeToDraftValue("2026-10-31T08:15", "12:60")).toBeNull();
  expect(applyClockTimeToDraftValue("2026-10-31T08:15", "7:5")).toBeNull();
  expect(applyClockTimeToDraftValue("not-a-date", "08:00")).toBeNull();
  expect(getClockTimeFromDraftValue("")).toBe("");
});

test("monitoringClockSummary formats actual start/finish without inventing finish on RUNNING", () => {
  expect(monitoringClockSummary(baseRow)).toBe("08:00 - -");
  expect(monitoringClockSummary({ ...baseRow, actualFinishAt: localIso(9, 30) })).toBe("08:00 - 09:30");
});

test("formatActualClockDisplay and monitoringClockSummary convert UTC Z and offset ISO to browser local clock matching edit fields", () => {
  const utcIso = "2026-12-07T07:44:00.000Z";
  const offsetIso = "2026-12-07T14:44:00+07:00";
  const expectedClock = formatLocalDateTimeInput(utcIso).slice(11, 16);

  expect(formatActualClockDisplay(utcIso)).toBe(expectedClock);
  expect(formatActualClockDisplay(offsetIso)).toBe(expectedClock);
  expect(formatActualClockDisplay("08:15")).toBe("08:15");
  expect(formatActualClockDisplay("2026-10-31 08:15:00")).toBe("08:15");
  expect(formatActualClockDisplay("2026-10-31T08:15:00.000")).toBe("08:15");
  expect(formatActualClockDisplay("")).toBe("");
  expect(formatActualClockDisplay(null)).toBe("");
  expect(formatActualClockDisplay("not-a-date")).toBe("");
  expect(formatActualClockDisplay("99:99")).toBe("");

  const runningUtc = { ...baseRow, actualStartAt: null, activeSegmentStartedAt: utcIso, actualFinishAt: null };
  expect(monitoringClockSummary(runningUtc)).toBe(`${expectedClock} - -`);
  expect(createMonitoringClockDraft(runningUtc).actualStart.slice(11, 16)).toBe(expectedClock);

  const finishUtc = "2026-12-07T09:15:00.000Z";
  const expectedFinish = formatLocalDateTimeInput(finishUtc).slice(11, 16);
  const closedUtc = { ...baseRow, executionState: "FINISHED_PENDING_VALIDATION" as const, actualStartAt: utcIso, actualFinishAt: finishUtc };
  expect(monitoringClockSummary(closedUtc)).toBe(`${expectedClock} - ${expectedFinish}`);
  const closedDraft = createMonitoringClockDraft(closedUtc);
  expect(closedDraft.actualStart.slice(11, 16)).toBe(expectedClock);
  expect(closedDraft.actualFinish.slice(11, 16)).toBe(expectedFinish);
});

test("canOpenMonitoringReview opens RUNNING with 0 closed minutes and 4+ global history/100% progress when server allows monitor", () => {
  const initialRunning = {
    ...baseRow,
    accumulatedWorkMinutes: 0,
    persistedWorkMinutes: 0,
    actualStartAt: null,
    activeSegmentStartedAt: localIso(8, 0),
    availableActions: ["monitor"],
  };
  expect(canOpenMonitoringReview(initialRunning, true)).toBe(true);

  const otherReviewersFull = {
    ...baseRow,
    progressPercent: 100,
    monitoringHistory: [
      { sequence: 1, time: localIso(9, 0), progress: 30, note: null },
      { sequence: 2, time: localIso(10, 0), progress: 60, note: null },
      { sequence: 3, time: localIso(11, 0), progress: 80, note: null },
      { sequence: 4, time: localIso(12, 0), progress: 100, note: null },
    ],
    availableActions: ["monitor"],
  };
  expect(canOpenMonitoringReview(otherReviewersFull, true)).toBe(true);
});

test("canOpenMonitoringReview blocks when server monitor flag is false, unstarted, or ledger finalized", () => {
  expect(canOpenMonitoringReview({ ...baseRow, availableActions: [] }, true)).toBe(false);
  expect(canOpenMonitoringReview(baseRow, false)).toBe(false);
  expect(
    canOpenMonitoringReview(
      { ...baseRow, executionState: "NOT_STARTED", accumulatedWorkMinutes: 0, actualStartAt: null, activeSegmentStartedAt: null },
      true,
    ),
  ).toBe(false);
  expect(canOpenMonitoringReview({ ...baseRow, ledgerState: "FINALIZED" }, true)).toBe(false);
  expect(canOpenMonitoringReview(baseRow, true, { actualSubmittedToLedger: true } as JobPlanRecord)).toBe(false);
});
