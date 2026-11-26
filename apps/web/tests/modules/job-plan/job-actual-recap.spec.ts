import { expect, test } from "bun:test";
import type { JobPlanRecord } from "@smsystem/contracts/job-plan";
import type { JobPlanRuntimeDisplayRow } from "../../../modules/job-plan/job-plan-planner";
import { canRecapActual } from "../../../modules/job-plan/job-actual-recap";

const row = { planId: "P", accumulatedWorkMinutes: 240, executionState: "FINISHED_PENDING_VALIDATION", executionStatus: "onprogress", actualFinishAt: "2026-11-26T12:00:00+07:00" } as JobPlanRuntimeDisplayRow;

test("closed productive OP and Done can be recapped without monitoring or QC", () => {
  expect(canRecapActual(row)).toBe(true);
  expect(canRecapActual({ ...row, executionStatus: "done", executionState: "VALIDATED" })).toBe(true);
});

test("running, paused, cancelled, unstarted, empty or previously recapped actuals have no recap action", () => {
  for (const override of [
    { executionState: "RUNNING" }, { executionState: "HOLD" }, { executionState: "NOT_STARTED" },
    { executionStatus: "cancel" }, { accumulatedWorkMinutes: 0 }, { actualFinishAt: null },
  ]) expect(canRecapActual({ ...row, ...override } as JobPlanRuntimeDisplayRow)).toBe(false);
  expect(canRecapActual(row, { actualSubmittedToLedger: true } as JobPlanRecord)).toBe(false);
  expect(canRecapActual(row, { actualHistoricalUnbilled: true } as JobPlanRecord)).toBe(false);
});
