import { expect, test } from "bun:test";
import { jobPlanRecordSchema } from "@smsystem/contracts/job-plan";
import {
  buildCreateJobPlanRuntimePayload,
  buildEditDraftJobPlanRuntimePayload,
  buildJobPlanDraftRecord,
  changeJobPlanDraftTime,
  createEditDraftFromRow,
  createJobPlanRuntimeDraft,
  jobPlanDraftFinishTime,
  toJobPlanDraftDisplayRows,
} from "../../../modules/job-plan/job-plan-planner";

const references = { countdowns: [], employees: [], divisions: [], panels: [], jobTypes: [] };
const draft = {
  ...createJobPlanRuntimeDraft(null),
  coreId: "CORE-1", employeeId: "PIC-1", taskDate: "2026-12-17",
  startTime: "08:00", durationText: "04:00", jobDescription: "PEMASANGAN",
};

test("editing start accepts spreadsheet clocks and retains work duration", () => {
  for (const input of ["9", "900", "09:00"]) {
    const result = changeJobPlanDraftTime(draft, "startTime", input);
    expect(result.error).toBeUndefined();
    const changed = { ...draft, ...result.value };
    expect(changed).toMatchObject({ startTime: "09:00", durationText: "04:00" });
    expect(jobPlanDraftFinishTime(changed)).toBe("14:00");
    expect(buildCreateJobPlanRuntimePayload(changed, "KD-1", "create")).toMatchObject({
      plannedStartMinute: 540, plannedWorkMinutes: 240,
    });
  }
});

test("editing finish recalculates work duration excluding the scheduled break", () => {
  const result = changeJobPlanDraftTime(draft, "finishTime", "1700");
  const changed = { ...draft, ...result.value };
  expect(changed).toMatchObject({ startTime: "08:00", durationText: "08:00" });
  expect(jobPlanDraftFinishTime(changed)).toBe("17:00");
  expect(buildJobPlanDraftRecord(changed, references)).toMatchObject({ startTime: "08:00", finishTime: "17:00", targetHours: 8 });
});

test("clock correction uses Friday, Saturday and Sunday calendar rules", () => {
  for (const [taskDate, expected] of [
    ["2026-12-18", "07:30"], ["2026-12-19", "08:00"], ["2026-12-20", "09:00"],
  ]) {
    const row = { ...draft, taskDate };
    const result = changeJobPlanDraftTime(row, "finishTime", "17:00");
    expect(result.value?.durationText).toBe(expected);
    expect(jobPlanDraftFinishTime({ ...row, ...result.value })).toBe("17:00");
  }
});

test("overtime corrections retain overtime and synchronize the runtime edit payload", () => {
  const row = { ...draft, startTime: "17:00", durationText: "01:00", isOvertime: true, workMode: "overtime" as const };
  const result = changeJobPlanDraftTime(row, "finishTime", "20:30");
  const changed = { ...row, ...result.value };
  expect(changed.durationText).toBe("03:30");
  expect(jobPlanDraftFinishTime(changed)).toBe("20:30");
  expect(buildEditDraftJobPlanRuntimePayload(changed, "KD-1", "edit", 4)).toMatchObject({
    action: "edit_draft", plannedStartMinute: 1020, plannedWorkMinutes: 210, expectedVersion: 4,
  });
});

test("invalid clocks or finish before start leave the stored draft intact", () => {
  const before = structuredClone(draft);
  for (const [field, value] of [
    ["startTime", "25:00"], ["startTime", ""], ["finishTime", "07:00"],
    ["finishTime", "08:00"], ["finishTime", "11:99"], ["finishTime", ""],
  ] as const) {
    const result = changeJobPlanDraftTime(draft, field, value);
    expect(result.value).toBeNull();
    expect(result.error).toBeTruthy();
  }
  expect(changeJobPlanDraftTime({ ...draft, startTime: "12:00" }, "finishTime", "13:00").error).toBeTruthy();
  expect(draft).toEqual(before);
});

test("a finish inside the rest window is rejected instead of silently changing the clock", () => {
  expect(changeJobPlanDraftTime(draft, "finishTime", "12:30").error).toBeTruthy();
  expect(changeJobPlanDraftTime({ ...draft, isOvertime: true, startTime: "12:00" }, "finishTime", "14:00").value?.durationText).toBe("02:00");
});

test("loading and editing a saved shared draft preserves its record identity", () => {
  const saved = jobPlanRecordSchema.parse({
    planId: "DRAFT-1", coreId: "CORE-1", unitName: "MB PAGODA DIDI", customerName: null,
    divisionName: "INTERIOR", panelName: "JOK", jobDescription: "PEMASANGAN", assignedUserId: "PIC-1", assignedUserName: "TARUNO",
    taskDate: "2026-12-17", targetHours: 4, startTime: "08:00", finishTime: "12:00", status: "DRAFT",
    divisionId: 12, isOvertime: false, isPriority: false, note: null, remainingHours: 8, progressPercent: 0,
  });
  const [row] = toJobPlanDraftDisplayRows([saved], [], []);
  const editing = createEditDraftFromRow(row!);
  const result = changeJobPlanDraftTime(editing, "finishTime", "11:00");
  const record = buildJobPlanDraftRecord({ ...editing, ...result.value, clientId: editing.sharedDraftId! }, references);
  expect(record).toMatchObject({ draftItemId: "DRAFT-1", startTime: "08:00", finishTime: "11:00", targetHours: 3 });
  expect(editing.sharedDraftId).toBe(saved.planId);
  expect(saved.finishTime).toBe("12:00");
});
