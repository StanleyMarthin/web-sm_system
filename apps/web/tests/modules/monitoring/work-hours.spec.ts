import { expect, test } from "bun:test";
import { jobPlanRuntimeReadItemSchema } from "@smsystem/contracts/job-plan-runtime";
import { workHoursWeekDates, type WorkHoursMetadata } from "@smsystem/contracts/monitoring";
import { buildWorkHoursReport } from "../../../modules/monitoring/work-hours";

const metadata: WorkHoursMetadata = {
  weekStartDate: "2026-11-16", dates: workHoursWeekDates("2026-11-18"), defaultNormalMinutes: {}, units: [], storageAvailable: true, canManageControlHours: true,
  employees: [{ employeeId: "KD", employeeName: "KD · Rina", divisionId: 12, divisionName: "Interior", canManageHours: true }, { employeeId: "EMP", employeeName: "Alfa", divisionId: 12, divisionName: "Interior", canManageHours: false }, { employeeId: "ZERO", employeeName: "Belum bekerja", divisionId: 12, divisionName: "Interior", canManageHours: false }],
  controls: [{ id: "C", employeeId: "KD", workDate: "2026-11-18", normalMinutes: 480, overtimeMinutes: 60, note: "Kontrol", version: 1, updatedBy: "KD", updatedAt: "2026-11-18" }], monitoring: [],
};
function plan(id: string, minutes: number, options: Record<string, unknown> = {}) {
  return jobPlanRuntimeReadItemSchema.parse({ plan_id: id, core_id: "CORE", employee_id: "KD", car_id: "A", panel_id: 1, division_id: 12,
    task_date: "2026-11-18", planned_start_minute: 480, planned_finish_minute: 600, planned_work_minutes: 120,
    approval_state: "APPROVED", execution_state: "FINISHED_PENDING_VALIDATION", ledger_state: "MATERIALIZED", legacy_status: null,
    urgent: false, is_rework: false, is_overtime: false, is_priority: false, note: null, source: "V2_REDIS",
    accumulated_work_minutes: minutes, ...options });
}

test("daily total includes jobdesc instead of adding eight control hours", () => {
  const actual = plan("P", 120);
  const result = buildWorkHoursReport(metadata, [actual, actual], { unitId: "", rework: "all" });
  expect(result.rows.find((row) => row.employeeId === "KD")).toMatchObject({ employeeName: "Rina", normalMinutes: 480, overtimeMinutes: 60, totalMinutes: 540 });
  expect(result.entries.find((entry) => entry.kind === "control" && entry.mode === "normal")?.minutes).toBe(360);
  expect(result.rows.find((row) => row.employeeId === "ZERO")?.totalMinutes).toBe(0);
});

test("two four-hour jobs count completed actuals as four then eight hours", () => {
  const data = { ...metadata, controls: [], monitoring: [] };
  const completed = plan('FIRST', 240, { employee_id: 'EMP', planned_work_minutes: 240 });
  const next = plan('SECOND', 0, { employee_id: 'EMP', planned_work_minutes: 240, execution_state: 'NOT_STARTED' });
  const before = buildWorkHoursReport(data, [completed, next], { unitId: '', rework: 'all' });
  expect(before.rows.find(row => row.employeeId === 'EMP')?.totalMinutes).toBe(240);
  const after = buildWorkHoursReport(data, [completed, { ...next, accumulated_work_minutes: 240, execution_state: 'FINISHED_PENDING_VALIDATION' }], { unitId: '', rework: 'all' });
  expect(after.rows.find(row => row.employeeId === 'EMP')?.totalMinutes).toBe(480);
  expect(after.entries.filter(entry => entry.employeeId === 'EMP').map(entry => entry.minutes)).toEqual([240, 240]);
});

test("unit and rework filters do not manufacture more control minutes", () => {
  const plans = [plan("P1", 120), plan("P2", 60, { car_id: "B", is_rework: true })];
  const unit = buildWorkHoursReport(metadata, plans, { unitId: "A", rework: "all" });
  expect(unit.rows.find((row) => row.employeeId === "KD")?.normalMinutes).toBe(120);
  expect(unit.entries.every((entry) => entry.kind === "actual")).toBe(true);
  const without = buildWorkHoursReport(metadata, plans, { unitId: "", rework: "without" });
  expect(without.rows.find((row) => row.employeeId === "KD")?.normalMinutes).toBe(420);
  const only = buildWorkHoursReport(metadata, plans, { unitId: "", rework: "only" });
  expect(only.rows.find((row) => row.employeeId === "KD")?.normalMinutes).toBe(60);
  expect(only.entries.every((entry) => entry.isRework)).toBe(true);
});

test("actual remains the floor, totals exceed 24h across days, live minutes reuse execution clock", () => {
  const result = buildWorkHoursReport(metadata, [plan("P", 600), plan("OT", 90, { is_overtime: true }), plan("DAY2", 960, { task_date: "2026-11-17" }), plan("RUN", 10, { employee_id: "EMP", execution_state: "RUNNING", active_segment_started_at: "2026-11-18T08:00:00+07:00" })], { unitId: "", rework: "all" }, new Date("2026-11-18T08:30:00+07:00"));
  expect(result.rows.find((row) => row.employeeId === "KD")).toMatchObject({ normalMinutes: 1560, overtimeMinutes: 90, totalMinutes: 1650 });
  expect(result.rows.find((row) => row.employeeId === "EMP")?.normalMinutes).toBe(40);
});

test("saved monitoring counts a scheduled control day once and manual totals override it", () => {
  const review = { id: "M1", planId: "P", reviewerId: "KD", reviewerName: "Rina", reviewerRole: "KD", sequence: 1, workDate: "2026-11-18", startedAt: null, finishedAt: "2026-11-18T02:00:00Z", workedMinutes: null, status: "done", progress: 100, note: null };
  const data = { ...metadata, controls: [], defaultNormalMinutes: { "2026-11-18": 480 }, monitoring: [review, { ...review, id: "M2", sequence: 2 }, { ...review, id: "LEGACY", reviewerId: null }] };
  const result = buildWorkHoursReport(data, [plan("P", 120)], { unitId: "", rework: "all" }, new Date("2026-11-18T10:00:00Z"));
  expect(result.rows.find(row => row.employeeId === "KD")?.normalMinutes).toBe(480);
  expect(result.rows.find(row => row.employeeId === "ZERO")?.normalMinutes).toBe(0);
  expect(result.entries.find(entry => entry.kind === "control")?.minutes).toBe(360);
  const unit = buildWorkHoursReport(data, [plan("P", 120)], { unitId: "A", rework: "all" });
  expect(unit.rows.find(row => row.employeeId === "KD")?.normalMinutes).toBe(120);
  const corrected = buildWorkHoursReport({ ...data, controls: [{ ...metadata.controls[0]!, normalMinutes: 240, overtimeMinutes: 0 }] }, [plan("P", 120)], { unitId: "", rework: "all" });
  expect(corrected.rows.find(row => row.employeeId === "KD")?.normalMinutes).toBe(240);
});
