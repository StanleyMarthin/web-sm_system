import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import type { WorkHoursMetadata } from "@smsystem/contracts/monitoring";
import { jobPlanEmployeeName, liveJobPlanActualMinutes } from "@/modules/job-plan/job-plan-planner";

export type WorkHoursMode = "normal" | "overtime";
export type WorkHoursRework = "all" | "without" | "only";
export interface WorkHoursEntry {
  id: string;
  employeeId: string;
  workDate: string;
  mode: WorkHoursMode;
  minutes: number;
  kind: "actual" | "control";
  unitId: string | null;
  unitName: string;
  jobDescription: string;
  panelName: string;
  isRework: boolean;
  actualStart: string | null;
  actualFinish: string | null;
  note: string;
}
export interface WorkHoursCell { normal: number; overtime: number }
export interface WorkHoursRow {
  employeeId: string;
  employeeName: string;
  divisionName: string;
  canManageHours: boolean;
  days: Record<string, WorkHoursCell>;
  normalMinutes: number;
  overtimeMinutes: number;
  totalMinutes: number;
}

export function buildWorkHoursReport(
  metadata: WorkHoursMetadata,
  plans: JobPlanRuntimeReadItem[],
  filters: { unitId: string; rework: WorkHoursRework },
  now = new Date(),
) {
  const employees = new Map(metadata.employees.map((employee) => [employee.employeeId, employee]));
  const dates = new Set(metadata.dates);
  const actualTotals = new Map<string, WorkHoursCell>();
  const allEntries: WorkHoursEntry[] = [];
  const seen = new Set<string>();
  for (const plan of plans) {
    if (seen.has(plan.plan_id) || !plan.employee_id || !employees.has(plan.employee_id) || !dates.has(plan.task_date) || plan.approval_state === "CANCELLED") continue;
    seen.add(plan.plan_id);
    const minutes = Math.max(0, liveJobPlanActualMinutes({
      isLiveProjected: false,
      executionState: plan.execution_state,
      accumulatedWorkMinutes: plan.accumulated_work_minutes,
      activeSegmentStartedAt: plan.active_segment_started_at ?? null,
    }, now));
    if (!minutes) continue;
    const mode = plan.is_overtime ? "overtime" : "normal";
    const key = `${plan.employee_id}|${plan.task_date}`;
    const total = actualTotals.get(key) ?? { normal: 0, overtime: 0 };
    total[mode] += minutes;
    actualTotals.set(key, total);
    allEntries.push({ id: plan.plan_id, employeeId: plan.employee_id, workDate: plan.task_date, mode, minutes,
      kind: "actual", unitId: plan.car_id ?? "", unitName: plan.unit_name ?? plan.car_id ?? "Tanpa unit",
      jobDescription: plan.jobdescription ?? plan.countdown_name ?? "Jobdesc", panelName: plan.panel_name ?? "",
      isRework: plan.is_rework, actualStart: plan.actual_start ?? plan.active_segment_started_at ?? null,
      actualFinish: plan.actual_finish ?? null, note: plan.execution_note ?? plan.note ?? "" });
  }
  const controls = new Map(metadata.controls.map((control) => [`${control.employeeId}|${control.workDate}`, control]));
  const reviewedDays = new Map<string, { employeeId: string; workDate: string; count: number }>();
  const today = new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
  for (const review of metadata.monitoring ?? []) {
    if (!review.reviewerId || !employees.has(review.reviewerId) || !dates.has(review.workDate) || review.workDate > today) continue;
    const key = `${review.reviewerId}|${review.workDate}`;
    const day = reviewedDays.get(key) ?? { employeeId: review.reviewerId, workDate: review.workDate, count: 0 };
    day.count++; reviewedDays.set(key, day);
  }
  const automatic = [...reviewedDays.entries()].filter(([key]) => !controls.has(key)).map(([key, day]) => ({
    id: `monitoring-${key}`, employeeId: day.employeeId, workDate: day.workDate,
    normalMinutes: metadata.defaultNormalMinutes[day.workDate] ?? 0, overtimeMinutes: 0,
    note: `${day.count} monitoring tersimpan; jam kontrol mengikuti jadwal normal.`,
  }));
  for (const control of [...controls.values(), ...automatic]) {
    if (!dates.has(control.workDate) || !employees.has(control.employeeId)) continue;
    const total = actualTotals.get(`${control.employeeId}|${control.workDate}`) ?? { normal: 0, overtime: 0 };
    for (const mode of ["normal", "overtime"] as const) {
      const minutes = Math.max(0, (mode === "normal" ? control.normalMinutes : control.overtimeMinutes) - total[mode]);
      if (minutes) allEntries.push({ id: `${control.id}-${mode}`, employeeId: control.employeeId, workDate: control.workDate,
        mode, minutes, kind: "control", unitId: null, unitName: "Kontrol semua unit", jobDescription: "Monitoring / kontrol",
        panelName: "", isRework: false, actualStart: null, actualFinish: null, note: control.note });
    }
  }
  const entries = allEntries.filter((entry) => {
    if (filters.unitId && entry.unitId !== filters.unitId) return false;
    if (filters.rework === "only") return entry.kind === "actual" && entry.isRework;
    return filters.rework !== "without" || !entry.isRework;
  });
  const rows = metadata.employees.map((employee): WorkHoursRow => ({
    employeeId: employee.employeeId, employeeName: jobPlanEmployeeName(employee.employeeName, employee.employeeId),
    divisionName: employee.divisionName, canManageHours: employee.canManageHours,
    days: Object.fromEntries(metadata.dates.map((date) => [date, { normal: 0, overtime: 0 }])),
    normalMinutes: 0, overtimeMinutes: 0, totalMinutes: 0,
  }));
  const rowByEmployee = new Map(rows.map((row) => [row.employeeId, row]));
  for (const entry of entries) {
    const row = rowByEmployee.get(entry.employeeId)!;
    row.days[entry.workDate]![entry.mode] += entry.minutes;
    if (entry.mode === "normal") row.normalMinutes += entry.minutes;
    else row.overtimeMinutes += entry.minutes;
    row.totalMinutes += entry.minutes;
  }
  rows.sort((left, right) => left.employeeName.localeCompare(right.employeeName, "id"));
  return { rows, entries, actualTotals };
}
