import { describe, expect, it } from "bun:test";
import { createJobPlanAdditionalCountdownRequestSchema, jobPlanDraftRecordSchema } from "../../src/job-plan/job-plan";
import { createJobPlanRuntimeRequestSchema } from "../../src/job-plan/job-plan-runtime";

const activity = {
  divisionId: 12, picPlan: "PIC-1", taskDate: "2026-12-15", deadlineDate: "2026-12-15",
  targetHours: 2, jobDescription: "Training pemasangan cover", isNonTechnicalJob: true,
};

describe("nontechnical activity input", () => {
  it("accepts Workshop without a vehicle or physical panel and retains optional free text", () => {
    const parsed = createJobPlanAdditionalCountdownRequestSchema.parse({ ...activity, panelCustomNote: " Jok depan RH " });
    expect(parsed.carId).toBeNull();
    expect(parsed.panelId).toBeNull();
    expect(parsed.panelCustomNote).toBe("Jok depan RH");
    expect(parsed.jobDescription).toBe(activity.jobDescription);
    expect(createJobPlanAdditionalCountdownRequestSchema.parse({ ...activity, carId: "UNIT-1", panelId: 449 }).panelId).toBe(449);
  });

  it("requires vehicle and master panel for technical work and rejects invalid optional references", () => {
    for (const patch of [{}, { carId: "UNIT-1" }, { panelId: 449 }]) {
      expect(createJobPlanAdditionalCountdownRequestSchema.safeParse({ ...activity, ...patch, isNonTechnicalJob: false }).success).toBe(false);
    }
    expect(createJobPlanAdditionalCountdownRequestSchema.safeParse({ ...activity, carId: "UNIT-1", panelId: 449, isNonTechnicalJob: false }).success).toBe(true);
    for (const patch of [{ isNonTechnicalJob: "true" }, { panelId: 0 }, { panelId: -1 }, { panelCustomNote: "x".repeat(151) }, { jobDescription: " " }]) {
      expect(createJobPlanAdditionalCountdownRequestSchema.safeParse({ ...activity, ...patch }).success).toBe(false);
    }
    expect(createJobPlanAdditionalCountdownRequestSchema.safeParse({ ...activity, jobDescription: "x".repeat(256) }).success).toBe(false);
    expect(createJobPlanAdditionalCountdownRequestSchema.safeParse({ ...activity, jobDescription: "x".repeat(255) }).success).toBe(true);
  });

  it("preserves the category and optional panel text through draft save and runtime creation", () => {
    const draft = jobPlanDraftRecordSchema.parse({
      draftItemId: "draft-1", assignedUserId: "PIC-1", taskDate: activity.taskDate,
      targetHours: 2, jobDescription: activity.jobDescription, isNonTechnicalJob: true, panelCustomNote: "Ruang training",
    });
    expect(draft.panelCustomNote).toBe("Ruang training");
    expect(draft.panelId).toBeNull();
    const command = createJobPlanRuntimeRequestSchema.parse({ userId: "PIC-1", employeeId: "PIC-1", coreId: "CORE-1",
      taskDate: activity.taskDate, plannedStartMinute: 480, plannedWorkMinutes: 120,
      commandId: "create-1", jobDescription: activity.jobDescription, isNonTechnicalJob: true });
    expect(command.isNonTechnicalJob).toBe(true);
    expect(command).not.toHaveProperty("approvalState");
  });
});
