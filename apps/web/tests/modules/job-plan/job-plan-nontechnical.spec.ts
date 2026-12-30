import { describe, expect, test } from "bun:test";
import {
  buildAdditionalJobCountdownPayload,
  applyJobPlanDraftCascade,
  buildCreateJobPlanRuntimePayload,
  buildJobPlanDraftRecord,
  createJobPlanRuntimeDraft,
  validateJobPlanRuntimeDraft,
  toJobPlanDraftDisplayRows,
  createEditDraftFromRow,
} from "../../../modules/job-plan/job-plan-planner";
import { createJobPlanAdditionalCountdownRequestSchema, jobPlanRecordSchema } from "@smsystem/contracts/job-plan";
import { restoreLocalJobPlanDrafts } from "../../../modules/job-plan/job-plan-local-drafts";

function activity(urgent = false) {
  return {
    ...createJobPlanRuntimeDraft(null),
    sourceType: "additional" as const,
    isNonTechnicalJob: true,
    divisionId: 7,
    employeeId: "PIC-1",
    taskDate: "2026-12-15",
    startTime: "08:00",
    durationText: "01:00",
    jobTypeName: "Training inventaris",
    jobDescription: "Training inventaris",
    panelCustomNote: "Ruang pelatihan",
    note: urgent ? "Tambahan training" : "",
    urgent,
  };
}

describe("nontechnical activities", () => {
  test("normal and supplemental activities allow Workshop and no master panel", () => {
    expect(validateJobPlanRuntimeDraft(activity())).toBeNull();
    expect(validateJobPlanRuntimeDraft(activity(true))).toBeNull();
    expect(validateJobPlanRuntimeDraft({ ...activity(true), note: "" })).toBeNull();
    expect(validateJobPlanRuntimeDraft({ ...activity(), isNonTechnicalJob: false })).toBe("Unit wajib dipilih.");
    expect(validateJobPlanRuntimeDraft({ ...activity(), carId: "CAR-1", isNonTechnicalJob: false })).toBe("Panel wajib dipilih.");
    expect(validateJobPlanRuntimeDraft({ ...activity(), panelCustomNote: "x".repeat(151) })).not.toBeNull();
  });

  test("unit, panel and division cascades retain free activity and instruction", () => {
    for (const field of ["carId", "panelId", "divisionId", "coreId"]) {
      expect(applyJobPlanDraftCascade({ ...activity(), note: "Catat hasil training" }, field)).toMatchObject({
        isNonTechnicalJob: true,
        sourceType: "additional",
        jobTypeName: "Training inventaris",
        jobDescription: "Training inventaris",
        panelCustomNote: "Ruang pelatihan",
        note: "Catat hasil training",
      });
    }
  });

  test("runtime create preserves classification and resolved Countdown identity", () => {
    const payload = buildCreateJobPlanRuntimePayload({ ...activity(), coreId: "CORE-WORKSHOP", carId: "WORKSHOP" }, "PIC-1", "cmd");
    expect(payload).toMatchObject({ coreId: "CORE-WORKSHOP", employeeId: "PIC-1", isNonTechnicalJob: true, urgent: false });
    expect(payload).not.toHaveProperty("approvalState");
  });

  test("shared draft retains optional panel text", () => {
    const record = buildJobPlanDraftRecord(activity(), { countdowns: [], employees: [], divisions: [], panels: [], jobTypes: [] });
    expect(record).toMatchObject({ isNonTechnicalJob: true, panelId: null, panelCustomNote: "Ruang pelatihan", jobDescription: "Training inventaris" });
  });

  test("activity up to 255 characters never selects or creates a technical job type", () => {
    const draft = { ...activity(), jobDescription: "x".repeat(255), jobTypeName: "x".repeat(255), jobTypeId: "TECH-AUTOCOMPLETE" };
    const payload = buildAdditionalJobCountdownPayload(draft);
    expect(payload).toMatchObject({ carId: null, panelId: null, jobTypeId: null, jobTypeName: null, targetHours: 1 });
    expect(createJobPlanAdditionalCountdownRequestSchema.safeParse(payload).success).toBe(true);
    expect(validateJobPlanRuntimeDraft({ ...draft, jobDescription: "x".repeat(256) })).toBe("Aktivitas maksimal 255 karakter.");
  });

  test("device drafts restore free panel text without accepting damaged data", () => {
    expect(restoreLocalJobPlanDrafts(JSON.stringify([activity()]))).toEqual([activity()].map((row) => ({ ...row, clientId: expect.any(String) })));
    expect(restoreLocalJobPlanDrafts("broken")).toEqual([]);
    expect(restoreLocalJobPlanDrafts(JSON.stringify([{ ...activity(), employeeId: 123 }]))).toEqual([]);
  });

  test("server draft panel note hydrates separately from the master panel name", () => {
    const record = jobPlanRecordSchema.parse({
      planId: "draft-1", coreId: "CORE-1", unitName: "Workshop", customerName: null,
      divisionName: "Office", panelName: "Master Panel", jobDescription: "Pendataan", assignedUserId: "PIC-1", assignedUserName: "Ayu",
      taskDate: "2026-12-15", targetHours: 1, startTime: "08:00", finishTime: "09:00", status: "DRAFT",
      divisionId: 7, isOvertime: false, isPriority: false, note: null, remainingHours: 1, progressPercent: 0,
      draftIsNonTechnicalJob: true, draftPanelCustomNote: "Ruang arsip",
    });
    const [row] = toJobPlanDraftDisplayRows([record], [], []);
    const restored = createEditDraftFromRow(row!);
    expect(restored.panelCustomNote).toBe("Ruang arsip");
    expect(row!.panelName).toBe("Master Panel");
  });
});
