import { expect, test } from "bun:test";
import { buildReplanJobPlanHref, canReplanJob, createReplanJobPlanDraft } from "../../../modules/job-plan/job-plan-replan";
import type { JobPlanCountdownOption, JobPlanRuntimeDisplayRow } from "../../../modules/job-plan/job-plan-planner";

const row = {
  isNew: false, coreId: "CORE/1", employeeId: "EMP 1", approvalState: "APPROVED",
  executionState: "FINISHED_PENDING_VALIDATION", executionStatus: "onprogress", progressPercent: 80,
} as JobPlanRuntimeDisplayRow;
const countdown = {
  value: "CORE/1", label: "Repair bumper", jobName: "Repair bumper", carId: "CAR",
  divisionId: 7, panelId: 1, remainingHours: 2, availablePlanHours: 2, status: "PROSES",
} as JobPlanCountdownOption;

test("closed unfinished work and paused work can be planned again", () => {
  expect(canReplanJob(row, countdown)).toBe(true);
  expect(canReplanJob({ ...row, executionState: "HOLD" }, countdown)).toBe(true);
  expect(canReplanJob({ ...row, executionState: "VALIDATED" }, countdown)).toBe(true);
});

test("running, done, full-progress and exhausted sources are not offered again", () => {
  expect(canReplanJob({ ...row, executionState: "RUNNING" }, countdown)).toBe(false);
  expect(canReplanJob({ ...row, executionStatus: "done" }, countdown)).toBe(false);
  expect(canReplanJob({ ...row, progressPercent: 100 }, countdown)).toBe(false);
  expect(canReplanJob(row, { ...countdown, status: "DONE" })).toBe(false);
  expect(canReplanJob(row, { ...countdown, availablePlanHours: 0 })).toBe(false);
  expect(canReplanJob(row, { ...countdown, progressPercent: 100 })).toBe(false);
  expect(canReplanJob({ ...row, approvalState: "CANCELLED" }, countdown)).toBe(false);
});

test("replan link retains exact source and worker without copying old scheduling", () => {
  const href = buildReplanJobPlanHref(row);
  const query = new URL(href, "http://localhost").searchParams;
  expect(query.get("coreId")).toBe("CORE/1");
  expect(query.get("employeeId")).toBe("EMP 1");
  expect(query.get("replan")).toBe("1");
  expect(query.has("date")).toBe(false);
});

test("replan creates an editable draft from remaining countdown without old actual identity", () => {
  const draft = createReplanJobPlanDraft(countdown, "EMP 1", "2026-11-26");
  expect(draft).toMatchObject({ coreId: "CORE/1", employeeId: "EMP 1", taskDate: "2026-11-26", note: "", isNew: true });
  expect(draft.durationText).toBe("02:00");
  expect(draft).not.toHaveProperty("planId");
  expect(draft).not.toHaveProperty("sharedLinkedPlanId");
});
