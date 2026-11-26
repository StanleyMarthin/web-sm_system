import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import { liveJobPlanActualMinutes } from "@/modules/job-plan/job-plan-planner";
import type { DashboardFilterParams } from "@/shared/api/dashboard/dashboard";

export interface DashboardMonitoringWorker {
  employeeId: string;
  name: string;
  activeTasks: number;
  notSubmittedTasks: number;
}

export interface DashboardMonitoringRow {
  divisionId: number;
  divisionName: string;
  totalWorkers: number;
  notStarted: DashboardMonitoringWorker[];
  running: DashboardMonitoringWorker[];
  notSubmitted: DashboardMonitoringWorker[];
  unmonitored: DashboardMonitoringWorker[];
  awaitingQc: DashboardMonitoringWorker[];
  submissionPercent: number;
}

function selected(
  plan: JobPlanRuntimeReadItem,
  filters: DashboardFilterParams,
) {
  if (filters.dateFrom || filters.dateTo) {
    if (filters.dateFrom && plan.task_date < filters.dateFrom) return false;
    if (filters.dateTo && plan.task_date > filters.dateTo) return false;
  } else if (
    filters.date &&
    filters.date !== "all" &&
    plan.task_date !== filters.date
  )
    return false;
  return (
    (!filters.divisionId || String(plan.division_id) === filters.divisionId) &&
    (!filters.unitId || plan.car_id === filters.unitId)
  );
}

export function buildDashboardMonitoringRows(
  plans: JobPlanRuntimeReadItem[],
  filters: DashboardFilterParams,
): DashboardMonitoringRow[] {
  const divisions = new Map<
    number,
    { name: string; workers: Map<string, JobPlanRuntimeReadItem[]> }
  >();
  const seen = new Set<string>();
  for (const plan of plans) {
    if (seen.has(plan.plan_id) || !selected(plan, filters)) continue;
    seen.add(plan.plan_id);
    const started = Boolean(
      plan.actual_start || plan.accumulated_work_minutes > 0,
    );
    if (
      plan.approval_state !== "APPROVED" ||
      !plan.employee_id ||
      !plan.division_id ||
      plan.replaced_by_plan_id ||
      plan.execution_status === "cancel" ||
      plan.legacy_status?.toUpperCase() === "CANCEL" ||
      (plan.execution_state === "HOLD" && !started) ||
      (plan.legacy_status?.toUpperCase() === "PENDING" && !started)
    )
      continue;
    if (
      typeof plan.has_monitoring !== "boolean" ||
      typeof plan.qc_reviewed !== "boolean"
    ) {
      throw new Error(
        "Bukti monitoring dan QC belum tersedia. Coba muat ulang.",
      );
    }
    const division = divisions.get(plan.division_id) ?? {
      name: plan.division_name || "Tanpa divisi",
      workers: new Map(),
    };
    const tasks = division.workers.get(plan.employee_id) ?? [];
    tasks.push(plan);
    division.workers.set(plan.employee_id, tasks);
    divisions.set(plan.division_id, division);
  }
  return [...divisions]
    .map(([divisionId, division]) => {
      const row: DashboardMonitoringRow = {
        divisionId,
        divisionName: division.name,
        totalWorkers: division.workers.size,
        notStarted: [],
        running: [],
        notSubmitted: [],
        unmonitored: [],
        awaitingQc: [],
        submissionPercent: 0,
      };
      for (const [employeeId, tasks] of division.workers) {
        const unresolved = tasks.filter(
          (task) =>
            !["FINISHED_PENDING_VALIDATION", "VALIDATED"].includes(
              task.execution_state,
            ),
        );
        const worker = {
          employeeId,
          name:
            tasks.find((task) => task.employee_name?.trim())?.employee_name ??
            employeeId,
          activeTasks: tasks.length,
          notSubmittedTasks: unresolved.length,
        };
        if (tasks.every((task) => task.execution_state === "NOT_STARTED"))
          row.notStarted.push(worker);
        if (tasks.some((task) => task.execution_state === "RUNNING"))
          row.running.push(worker);
        if (unresolved.length) row.notSubmitted.push(worker);
        if (
          tasks.some(
            (task) =>
              task.execution_state !== "NOT_STARTED" &&
              !task.has_monitoring &&
              !task.qc_reviewed,
          )
        )
          row.unmonitored.push(worker);
        if (
          tasks.some(
            (task) =>
              ["FINISHED_PENDING_VALIDATION", "VALIDATED"].includes(
                task.execution_state,
              ) &&
              (task.execution_status === "done" ||
                (!task.execution_status && task.progress_percent === 100)) &&
              !task.qc_reviewed,
          )
        )
          row.awaitingQc.push(worker);
      }
      row.submissionPercent = Math.round(
        ((row.totalWorkers - row.notSubmitted.length) / row.totalWorkers) * 100,
      );
      for (const list of [
        row.notStarted,
        row.running,
        row.notSubmitted,
        row.unmonitored,
        row.awaitingQc,
      ]) {
        list.sort(
          (a, b) =>
            a.name.localeCompare(b.name) ||
            a.employeeId.localeCompare(b.employeeId),
        );
      }
      return row;
    })
    .sort((a, b) => a.divisionName.localeCompare(b.divisionName));
}

export type DashboardWorkType = "all" | "normal" | "lembur";
export interface DashboardWorkUnit {
  carId: string;
  unitName: string;
  targetMinutes: number;
  actualMinutes: number;
  planCount: number;
}
export interface DashboardWorkDivision {
  divisionId: number;
  divisionName: string;
  targetMinutes: number;
  actualMinutes: number;
  units: DashboardWorkUnit[];
}

export function buildDashboardWorkHours(
  plans: JobPlanRuntimeReadItem[],
  filters: DashboardFilterParams,
  workType: DashboardWorkType,
  now = new Date(),
): DashboardWorkDivision[] {
  const divisions = new Map<number, DashboardWorkDivision>();
  const seen = new Set<string>();
  for (const plan of plans) {
    if (
      seen.has(plan.plan_id) ||
      !selected(plan, filters) ||
      plan.approval_state !== "APPROVED" ||
      !plan.division_id
    )
      continue;
    seen.add(plan.plan_id);
    if (
      workType !== "all" &&
      (plan.is_overtime ? "lembur" : "normal") !== workType
    )
      continue;
    const actualMinutes = liveJobPlanActualMinutes(
      {
        executionState: plan.execution_state,
        accumulatedWorkMinutes: plan.accumulated_work_minutes,
        activeSegmentStartedAt: plan.active_segment_started_at ?? null,
      },
      now,
    );
    const cancelled =
      plan.execution_status === "cancel" ||
      plan.legacy_status?.toUpperCase() === "CANCEL";
    const pending =
      !plan.actual_start &&
      !actualMinutes &&
      (plan.execution_state === "HOLD" ||
        plan.legacy_status?.toUpperCase() === "PENDING");
    const targetMinutes =
      cancelled || pending || plan.replaced_by_plan_id
        ? 0
        : plan.planned_work_minutes;
    if (!targetMinutes && !actualMinutes) continue;
    const division = divisions.get(plan.division_id) ?? {
      divisionId: plan.division_id,
      divisionName: plan.division_name || "Tanpa divisi",
      targetMinutes: 0,
      actualMinutes: 0,
      units: [],
    };
    const carId = plan.car_id || "";
    let unit = division.units.find((unit) => unit.carId === carId);
    if (!unit) {
      unit = {
        carId,
        unitName: plan.unit_name || carId || "Tanpa unit",
        targetMinutes: 0,
        actualMinutes: 0,
        planCount: 0,
      };
      division.units.push(unit);
    }
    unit.targetMinutes += targetMinutes;
    unit.actualMinutes += actualMinutes;
    unit.planCount += 1;
    division.targetMinutes += targetMinutes;
    division.actualMinutes += actualMinutes;
    divisions.set(plan.division_id, division);
  }
  for (const division of divisions.values())
    division.units.sort((a, b) => a.unitName.localeCompare(b.unitName));
  return [...divisions.values()].sort((a, b) =>
    a.divisionName.localeCompare(b.divisionName),
  );
}
