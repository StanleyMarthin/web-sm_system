import { describe, expect, it } from "bun:test";
import { jobPlanDraftRecordSchema, jobPlanRecordSchema } from "../../src/job-plan/job-plan";
import { createJobPlanRuntimeRequestSchema, jobPlanRuntimeReadItemSchema } from "../../src/job-plan/job-plan-runtime";

const draft = {
  draftItemId: "replacement-1", assignedUserId: "EMP-1", taskDate: "2026-12-09",
  targetHours: 1, jobDescription: "Replacement task",
};
const create = {
  userId: "EMP-1", coreId: "CORE-1", employeeId: "EMP-1", taskDate: draft.taskDate,
  plannedStartMinute: 480, plannedWorkMinutes: 60, jobDescription: draft.jobDescription, commandId: "create-1",
};

describe("Job Plan replacement contracts", () => {
  it("retains a validated optional replacement target in drafts and runtime commands", () => {
    for (const [schema, input] of [[jobPlanDraftRecordSchema, draft], [createJobPlanRuntimeRequestSchema, create]] as const) {
      expect(schema.parse({ ...input, replacesPlanId: " PLAN-OLD " })).toMatchObject({ replacesPlanId: "PLAN-OLD" });
      expect(schema.parse({ ...input, replacesPlanId: null })).toMatchObject({ replacesPlanId: null });
      expect(schema.parse(input)).not.toHaveProperty("replacesPlanId");
      for (const replacesPlanId of ["", "   ", "P".repeat(101), 1, false, {}]) {
        expect(schema.safeParse({ ...input, replacesPlanId }).success).toBe(false);
      }
    }
  });

  it("retains replacement metadata in list restoration and canonical runtime reads", () => {
    const row = {
      planId: draft.draftItemId, coreId: "CORE-1", taskDate: draft.taskDate, unitName: "Unit",
      divisionId: 7, divisionName: "Division", assignedUserId: "EMP-1", assignedUserName: "Employee",
      targetHours: 1, startTime: null, finishTime: null, isOvertime: false, isPriority: false,
      status: "DRAFT", jobDescription: draft.jobDescription, note: null, remainingHours: null, progressPercent: null,
    };
    expect(jobPlanRecordSchema.parse({ ...row, draftReplacesPlanId: "PLAN-OLD" })).toMatchObject({ draftReplacesPlanId: "PLAN-OLD" });
    expect(jobPlanRecordSchema.parse(row)).not.toHaveProperty("draftReplacesPlanId");
    expect(jobPlanRecordSchema.safeParse({ ...row, draftReplacesPlanId: " " }).success).toBe(false);
    const runtime = {
      plan_id: "PLAN-NEW", core_id: "CORE-1", car_id: "CAR-1", panel_id: 1, division_id: 7,
      employee_id: "EMP-1", task_date: draft.taskDate, planned_start_minute: 480, planned_finish_minute: 540,
      planned_work_minutes: 60, approval_state: "DRAFT", execution_state: "NOT_STARTED",
      ledger_state: "UNMATERIALIZED", legacy_status: null, urgent: true, is_rework: false,
      is_overtime: false, is_priority: false, note: null, source: "V2_REDIS",
    };
    expect(jobPlanRuntimeReadItemSchema.parse({ ...runtime, replaces_plan_id: "PLAN-OLD" })).toMatchObject({ replaces_plan_id: "PLAN-OLD" });
    expect(jobPlanRuntimeReadItemSchema.parse(runtime)).not.toHaveProperty("replaces_plan_id");
  });
});
