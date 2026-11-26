import type { JobPlanRecord } from "@smsystem/contracts/job-plan";
import type { JobPlanRuntimeDisplayRow } from "./job-plan-planner";

export function canRecapActual(row: JobPlanRuntimeDisplayRow, actual?: JobPlanRecord) {
  return Boolean(row.planId && row.accumulatedWorkMinutes > 0
    && ["FINISHED_PENDING_VALIDATION", "VALIDATED"].includes(row.executionState)
    && row.executionStatus !== "cancel" && row.actualFinishAt
    && !actual?.actualSubmittedToLedger && !actual?.actualHistoricalUnbilled);
}
