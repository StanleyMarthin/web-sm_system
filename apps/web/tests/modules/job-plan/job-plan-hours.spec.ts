import { expect, test } from "bun:test";
import { buildJobPlanHoursTree, jobPlanHoursStatus } from "@/modules/job-plan/job-plan-hours";
import type { JobPlanEmployeeOption, JobPlanRuntimeDisplayRow } from "@/modules/job-plan/job-plan-planner";

const employees: JobPlanEmployeeOption[] = [
  { value: "H", label: "H · HARIS", divisionId: 12, divisionName: "INTERIOR" },
  { value: "J", label: "JAKA", divisionId: 12, divisionName: "INTERIOR" },
];
function plan(changes: Partial<JobPlanRuntimeDisplayRow> = {}): JobPlanRuntimeDisplayRow {
  return { clientId: "p1", planId: "p1", employeeId: "H", employeeName: "HARIS", taskDate: "2026-12-23",
    divisionId: 12, divisionName: "INTERIOR", workMode: "normal", approvalState: "APPROVED", executionStatus: null,
    startTime: "08:00", finishTime: "10:00", durationText: "02:00", targetTotalText: "40:00",
    accumulatedWorkMinutes: 999, ...changes } as JobPlanRuntimeDisplayRow;
}

test("hours tree totals daily Plan minutes, counts each Plan once and retains members without Plan", () => {
  const first = plan();
  const tree = buildJobPlanHoursTree([plan({ planId: "p2", startTime: "10:00", finishTime: "17:00", durationText: "06:00" }), first, first], employees, "2026-12-23");
  expect(tree).toHaveLength(1);
  expect(tree[0]).toMatchObject({ name: "INTERIOR", normalMinutes: 480, overtimeMinutes: 0, fulfilledMembers: 1 });
  const [haris, jaka] = tree[0]!.members;
  expect(haris).toMatchObject({ employeeName: "HARIS", normalMinutes: 480, requiredMinutes: 480, overlap: false });
  expect(haris!.plans.map(p => p.startTime)).toEqual(["08:00", "10:00"]);
  expect(jobPlanHoursStatus(haris!)).toBe("Terpenuhi");
  expect(jaka).toMatchObject({ normalMinutes: 0, plans: [] });
  expect(jobPlanHoursStatus(jaka!)).toBe("Belum ada Plan");
});

test("overtime and pending drafts cannot cover missing approved normal hours", () => {
  const tree = buildJobPlanHoursTree([
    plan({ durationText: "04:00", finishTime: "12:00" }),
    plan({ planId: "ot", startTime: "17:00", finishTime: "21:00", durationText: "04:00", workMode: "overtime" }),
    plan({ planId: "review", approvalState: "DIVISION_REVIEW", durationText: "03:00" }),
    plan({ planId: null, clientId: "local", approvalState: "DRAFT", durationText: "01:00" }),
  ], employees, "2026-12-23");
  expect(tree[0]).toMatchObject({ normalMinutes: 240, overtimeMinutes: 240, pendingMinutes: 240, fulfilledMembers: 0 });
  expect(jobPlanHoursStatus(tree[0]!.members[0]!)).toBe("Belum terpenuhi");
});

test("cancelled, rejected and other-date Plans do not contribute to hours", () => {
  const tree = buildJobPlanHoursTree([
    plan({ executionStatus: "cancel" }), plan({ planId: "cancel", approvalState: "CANCELLED" }),
    plan({ planId: "reject", approvalState: "REJECTED" }), plan({ planId: "other", taskDate: "2026-12-22" }),
  ], employees, "2026-12-23");
  expect(tree).toEqual([]);
});

test("overlapping additional Plans cannot falsely mark a full day fulfilled", () => {
  const tree = buildJobPlanHoursTree([
    plan({ finishTime: "12:00", durationText: "04:00" }),
    plan({ planId: "extra", startTime: "10:00", finishTime: "15:00", durationText: "04:00", urgent: true }),
  ], employees, "2026-12-23");
  expect(tree[0]!.members[0]).toMatchObject({ normalMinutes: 480, overlap: true });
  expect(jobPlanHoursStatus(tree[0]!.members[0]!)).toBe("Jam bertumpuk");
  expect(tree[0]!.fulfilledMembers).toBe(0);
});

test("calendar quota follows Friday, Saturday and Sunday without inventing overtime quota", () => {
  for (const [date, required] of [["2026-12-25", 450], ["2026-12-26", 300], ["2026-12-27", 0]] as const) {
    expect(buildJobPlanHoursTree([plan({ taskDate: date })], employees, date)[0]!.members[0]!.requiredMinutes).toBe(required);
  }
  expect(jobPlanHoursStatus(buildJobPlanHoursTree([plan({ taskDate: "2026-12-27" })], employees, "2026-12-27")[0]!.members[0]!)).toBe("Tanpa jam normal");
});

test("only divisions with a Plan on the selected date are shown", () => {
  const roster = [...employees, { value: "E", label: "EKO", divisionId: 7, divisionName: "BODY" }];
  expect(buildJobPlanHoursTree([plan(), plan({ planId: "old", divisionId: 7, divisionName: "BODY", employeeId: "E", taskDate: "2026-12-22" })], roster, "2026-12-23").map(division => division.name)).toEqual(["INTERIOR"]);
  expect(buildJobPlanHoursTree([], roster, "2026-12-23")).toEqual([]);
  expect(buildJobPlanHoursTree([plan({ approvalState: "DRAFT" })], roster, "2026-12-23").map(division => division.name)).toEqual(["INTERIOR"]);
});

test("scheduled rest shared by two Plan windows is not counted as work overlap", () => {
  const tree = buildJobPlanHoursTree([
    plan({ startTime: "11:00", finishTime: "13:00", durationText: "01:00" }),
    plan({ planId: "afternoon", startTime: "12:00", finishTime: "14:00", durationText: "01:00" }),
  ], employees, "2026-12-23");
  expect(tree[0]!.members[0]).toMatchObject({ normalMinutes: 120, overlap: false });
});

test("uses the scoped employee roster plus visible Plans and applies division filter", () => {
  const rows = [plan({ employeeId: "B", employeeName: "BOBI", planId: "b" }),
    plan({ divisionId: 7, divisionName: "BODY", employeeId: "E", employeeName: "EKO", planId: "e" })];
  const tree = buildJobPlanHoursTree(rows, employees, "2026-12-23", "INTERIOR");
  expect(tree.map(d => d.name)).toEqual(["INTERIOR"]);
  expect(tree[0]!.members.map(m => m.employeeName)).toEqual(["BOBI", "HARIS", "JAKA"]);
  expect(buildJobPlanHoursTree([], [], "2026-12-23")).toEqual([]);
  expect(buildJobPlanHoursTree(rows, employees, "invalid")).toEqual([]);
});

test("missing clock or invalid duration does not claim the day is fulfilled", () => {
  const tree = buildJobPlanHoursTree([plan({ startTime: "-", durationText: "08:00" })], employees, "2026-12-23");
  expect(jobPlanHoursStatus(tree[0]!.members[0]!)).toBe("Periksa jam");
  expect(tree[0]!.fulfilledMembers).toBe(0);
  const invalid = buildJobPlanHoursTree([plan({ durationText: "bad" })], employees, "2026-12-23");
  expect(invalid[0]!.normalMinutes).toBe(0);
});
