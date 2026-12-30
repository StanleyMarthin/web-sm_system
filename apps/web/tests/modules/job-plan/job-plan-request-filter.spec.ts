import { expect, test } from "bun:test";
import { jobPlanRequestKind, matchesJobPlanListFilters, toJobPlanRuntimeDisplayRows } from "../../../modules/job-plan/job-plan-planner";
import { jobPlanRuntimeReadItemSchema } from "@smsystem/contracts/job-plan-runtime";

test("request filters use linked replacements, explicit request labels and Countdown category", () => {
  expect(jobPlanRequestKind({ note: "Instruksi penggantian kain pada panel" })).toBe("planned");
  expect(jobPlanRequestKind({ note: "  [pErAlIhAn] Pindah tugas", replacesPlanId: "OLD" })).toBe("transfer");
  expect(jobPlanRequestKind({ note: "[Tambahan] Alasan lama", replacesPlanId: "OLD" })).toBe("replacement");
  expect(jobPlanRequestKind({ note: "[Penggantian] Unit ditahan" })).toBe("replacement");
  expect(jobPlanRequestKind({ note: "[Pergantian] Unit ditahan" })).toBe("replacement");
  expect(jobPlanRequestKind({ note: "[Peralihan] Pindah tugas" })).toBe("transfer");
  expect(jobPlanRequestKind({ urgent: true })).toBe("additional");
  expect(jobPlanRequestKind({ taskCategory: "ADDITIONAL", urgent: false })).toBe("additional");
  expect(jobPlanRequestKind({ sourceType: "additional" })).toBe("additional");
  expect(jobPlanRequestKind({ taskCategory: "WO" })).toBe("planned");
  expect(jobPlanRequestKind({})).toBe("planned");
});

test("work hours and request kind combine without changing a row or its permissions", () => {
  const rows = [
    { id: 1, workMode: "normal", availableActions: ["approve"], urgent: false },
    { id: 2, workMode: "overtime", availableActions: [], urgent: true },
    { id: 3, workMode: "normal", availableActions: ["reject"], replacesPlanId: "OLD", note: "[Peralihan] Pindah unit" },
  ] as const;
  const before = JSON.stringify(rows);
  expect(rows.filter(row => matchesJobPlanListFilters(row, "all", "all"))).toHaveLength(3);
  expect(rows.filter(row => matchesJobPlanListFilters(row, "overtime", "additional")).map(row => row.id)).toEqual([2]);
  expect(rows.filter(row => matchesJobPlanListFilters(row, "normal", "transfer")).map(row => row.id)).toEqual([3]);
  expect(rows.filter(row => matchesJobPlanListFilters(row, "overtime", "transfer"))).toEqual([]);
  expect(JSON.stringify(rows)).toBe(before);
});

test("runtime display keeps an additional Countdown's origin even for a non-urgent Plan", () => {
  const item = jobPlanRuntimeReadItemSchema.parse({
    plan_id: "PLAN", core_id: "CORE", car_id: "CAR", panel_id: 1, division_id: 12, employee_id: "EMP",
    task_date: "2026-12-17", planned_start_minute: 480, planned_finish_minute: 540, planned_work_minutes: 60,
    approval_state: "UNIT_REVIEW", execution_state: "NOT_STARTED", ledger_state: "UNMATERIALIZED",
    legacy_status: "PLAN", urgent: false, is_rework: false, is_overtime: false, is_priority: false,
    note: null, source: "V2_REDIS", available_actions: ["approve"],
  });
  const [row] = toJobPlanRuntimeDisplayRows([item], [{
    value: "CORE", label: "Pekerjaan", carId: "CAR", divisionId: 12, unitName: "Unit", divisionName: "Interior",
    remainingHours: 2, taskCategory: "ADDITIONAL",
  }], []);
  expect(jobPlanRequestKind(row!)).toBe("additional");
  expect(row!.availableActions).toEqual(["approve"]);
});
