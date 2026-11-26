import {
  createJobPlanRuntimeDraft,
  isJobPlanCountdownPlannable,
  type JobPlanCountdownOption,
  type JobPlanRuntimeDisplayRow,
} from "./job-plan-planner";

export function canReplanJob(row: JobPlanRuntimeDisplayRow, countdown?: JobPlanCountdownOption) {
  return !row.isNew && Boolean(row.coreId) && row.approvalState === "APPROVED"
    && ["HOLD", "FINISHED_PENDING_VALIDATION", "VALIDATED"].includes(row.executionState)
    && row.executionStatus !== "done" && (row.progressPercent ?? 0) < 100
    && (!countdown || (isJobPlanCountdownPlannable(countdown) && (countdown.progressPercent ?? 0) < 100));
}

export function buildReplanJobPlanHref(row: Pick<JobPlanRuntimeDisplayRow, "coreId" | "employeeId">) {
  return `/job-plan?${new URLSearchParams({
    coreId: row.coreId, employeeId: row.employeeId, replan: "1",
  })}`;
}

export function createReplanJobPlanDraft(countdown: JobPlanCountdownOption, employeeId: string, taskDate: string) {
  return { ...createJobPlanRuntimeDraft(countdown), employeeId, taskDate };
}
