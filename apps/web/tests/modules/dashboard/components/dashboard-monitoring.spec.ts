import { describe, expect, test } from "bun:test";
import { jobPlanRuntimeReadItemSchema } from "@smsystem/contracts/job-plan-runtime";
import {
  buildDashboardMonitoringRows,
  buildDashboardWorkHours,
} from "../../../../modules/dashboard/components/dashboard-monitoring";

function plan(
  id: string,
  employee: string,
  state = "NOT_STARTED",
  extra: object = {},
) {
  return jobPlanRuntimeReadItemSchema.parse({
    plan_id: id,
    core_id: `CORE-${id}`,
    car_id: "UNIT-1",
    panel_id: 1,
    division_id: 4,
    division_name: "MECHANIC",
    employee_id: employee,
    employee_name: `Nama ${employee}`,
    task_date: "2026-11-17",
    planned_start_minute: 480,
    planned_finish_minute: 600,
    planned_work_minutes: 120,
    approval_state: "APPROVED",
    execution_state: state,
    ledger_state: "UNMATERIALIZED",
    legacy_status: null,
    urgent: false,
    is_rework: false,
    is_overtime: false,
    is_priority: false,
    note: null,
    source: "V2_REDIS",
    has_monitoring: false,
    qc_reviewed: false,
    ...extra,
  });
}
const filters = { date: "2026-11-17" };

describe("dashboard monitoring workers", () => {
  test("counts workers once and requires every active task to be submitted", () => {
    const [row] = buildDashboardMonitoringRows(
      [
        plan("A", "EMP-1"),
        plan("B", "EMP-1"),
        plan("C", "EMP-2"),
        plan("D", "EMP-3", "RUNNING", {
          actual_start: "2026-11-17T08:00:00+07:00",
        }),
        plan("E", "EMP-3", "FINISHED_PENDING_VALIDATION", {
          execution_status: "onprogress",
          progress_percent: 40,
        }),
        plan("F", "EMP-4", "FINISHED_PENDING_VALIDATION", {
          execution_status: "onprogress",
          progress_percent: 40,
        }),
      ],
      filters,
    );
    expect(row.totalWorkers).toBe(4);
    expect(row.notStarted.map((worker) => worker.employeeId)).toEqual([
      "EMP-1",
      "EMP-2",
    ]);
    expect(row.running.map((worker) => worker.employeeId)).toEqual(["EMP-3"]);
    expect(row.notSubmitted.map((worker) => worker.employeeId)).toEqual([
      "EMP-1",
      "EMP-2",
      "EMP-3",
    ]);
    expect(row.submissionPercent).toBe(25);
  });

  test("skips Cancel, never-started Pending, replaced tasks and unapproved drafts", () => {
    expect(
      buildDashboardMonitoringRows(
        [
          plan("A", "EMP-1", "HOLD"),
          plan("B", "EMP-2", "FINISHED_PENDING_VALIDATION", {
            execution_status: "cancel",
          }),
          plan("C", "EMP-3", "NOT_STARTED", {
            replaced_by_plan_id: "PLAN-NEW",
          }),
          plan("D", "EMP-4", "NOT_STARTED", { approval_state: "DRAFT" }),
        ],
        filters,
      ),
    ).toEqual([]);
  });

  test("pause is unresolved work, never a new not-started task", () => {
    const [row] = buildDashboardMonitoringRows(
      [
        plan("A", "EMP-1", "HOLD", {
          actual_start: "2026-11-17T08:00:00+07:00",
          accumulated_work_minutes: 20,
        }),
      ],
      filters,
    );
    expect(row.notStarted).toHaveLength(0);
    expect(row.running).toHaveLength(0);
    expect(row.notSubmitted).toHaveLength(1);
    expect(row.unmonitored).toHaveLength(1);
  });

  test("uses monitoring evidence rather than progress or worked hours", () => {
    const [row] = buildDashboardMonitoringRows(
      [
        plan("A", "EMP-1", "RUNNING", {
          progress_percent: 100,
          accumulated_work_minutes: 120,
        }),
        plan("B", "EMP-2", "RUNNING", { has_monitoring: true }),
      ],
      filters,
    );
    expect(row.unmonitored.map((worker) => worker.employeeId)).toEqual([
      "EMP-1",
    ]);
    expect(row.awaitingQc).toHaveLength(0);
  });

  test("Done awaits final QA; On Progress at 100 percent does not await QC", () => {
    const [row] = buildDashboardMonitoringRows(
      [
        plan("A", "EMP-1", "FINISHED_PENDING_VALIDATION", {
          execution_status: "done",
          progress_percent: 100,
        }),
        plan("B", "EMP-2", "FINISHED_PENDING_VALIDATION", {
          execution_status: "onprogress",
          progress_percent: 100,
        }),
        plan("C", "EMP-3", "VALIDATED", {
          execution_status: "done",
          progress_percent: 100,
          qc_reviewed: true,
        }),
      ],
      filters,
    );
    expect(row.awaitingQc.map((worker) => worker.employeeId)).toEqual([
      "EMP-1",
    ]);
    expect(row.submissionPercent).toBe(100);
    expect(row.notSubmitted).toHaveLength(0);
  });

  test("applies selected date, range, unit and division to the same worker lists", () => {
    const rows = [
      plan("A", "EMP-1"),
      plan("B", "EMP-2", "NOT_STARTED", { task_date: "2026-11-18" }),
      plan("C", "EMP-3", "NOT_STARTED", { car_id: "UNIT-2" }),
      plan("D", "EMP-4", "NOT_STARTED", {
        division_id: 5,
        division_name: "BODY",
      }),
    ];
    expect(
      buildDashboardMonitoringRows(rows, {
        ...filters,
        unitId: "UNIT-1",
        divisionId: "4",
      })[0].totalWorkers,
    ).toBe(1);
    expect(
      buildDashboardMonitoringRows(rows, {
        dateFrom: "2026-11-17",
        dateTo: "2026-11-18",
        unitId: "UNIT-1",
        divisionId: "4",
      })[0].totalWorkers,
    ).toBe(2);
    expect(
      buildDashboardMonitoringRows(rows, { date: "all", divisionId: "4" })[0]
        .totalWorkers,
    ).toBe(3);
  });

  test("rejects incomplete review evidence rather than presenting guessed zero counts", () => {
    expect(() =>
      buildDashboardMonitoringRows(
        [plan("A", "EMP-1", "RUNNING", { qc_reviewed: undefined })],
        filters,
      ),
    ).toThrow();
  });
});

describe("dashboard work hours", () => {
  test("sums daily plan targets and actual time per division and unit, independent of progress", () => {
    const rows = [
      plan("A", "EMP-1", "FINISHED_PENDING_VALIDATION", {
        unit_name: "UNIT A",
        planned_work_minutes: 480,
        accumulated_work_minutes: 120,
        progress_percent: 100,
        execution_status: "done",
      }),
      plan("B", "EMP-2", "HOLD", {
        unit_name: "UNIT A",
        actual_start: "2026-11-17T08:00:00+07:00",
        accumulated_work_minutes: 90,
        active_segment_started_at: "2026-11-17T09:00:00+07:00",
        progress_percent: 20,
      }),
      plan("C", "EMP-3", "VALIDATED", {
        car_id: "UNIT-2",
        unit_name: "UNIT B",
        is_overtime: true,
        planned_work_minutes: 60,
        accumulated_work_minutes: 30,
      }),
      plan("D", "EMP-4", "VALIDATED", {
        car_id: "UNIT-2",
        unit_name: "UNIT B",
        progress_percent: 100,
        execution_status: "done",
      }),
    ];
    const now = new Date("2026-11-17T12:00:00+07:00");
    const [all] = buildDashboardWorkHours(rows, filters, "all", now);
    const [normal] = buildDashboardWorkHours(rows, filters, "normal", now);
    const [overtime] = buildDashboardWorkHours(rows, filters, "lembur", now);
    expect(all.targetMinutes).toBe(780);
    expect(all.actualMinutes).toBe(240);
    expect(all.units).toHaveLength(2);
    expect(
      all.units.find((unit) => unit.carId === "UNIT-1")?.actualMinutes,
    ).toBe(210);
    expect(all.targetMinutes).toBe(
      normal.targetMinutes + overtime.targetMinutes,
    );
    expect(all.actualMinutes).toBe(
      normal.actualMinutes + overtime.actualMinutes,
    );
    expect(overtime.actualMinutes).toBe(30);
  });

  test("adds only the running segment and retains work already done on replaced tasks", () => {
    const rows = [
      plan("A", "EMP-1", "RUNNING", {
        accumulated_work_minutes: 30,
        active_segment_started_at: "2026-11-17T09:00:00+07:00",
      }),
      plan("B", "EMP-1", "HOLD", {
        accumulated_work_minutes: 20,
        replaced_by_plan_id: "NEW",
      }),
      plan("C", "EMP-2", "HOLD"),
      plan("D", "EMP-3", "NOT_STARTED", { approval_state: "DRAFT" }),
    ];
    const [row] = buildDashboardWorkHours(
      [...rows, rows[0]],
      filters,
      "all",
      new Date("2026-11-17T09:15:00+07:00"),
    );
    expect(row.actualMinutes).toBe(65);
    expect(row.targetMinutes).toBe(120);
  });

  test("uses the same date, range, unit and division filters for hours", () => {
    const rows = [
      plan("A", "EMP-1", "VALIDATED", { accumulated_work_minutes: 60 }),
      plan("B", "EMP-2", "VALIDATED", {
        accumulated_work_minutes: 120,
        task_date: "2026-11-18",
      }),
      plan("C", "EMP-3", "VALIDATED", {
        accumulated_work_minutes: 180,
        car_id: "UNIT-2",
      }),
      plan("D", "EMP-4", "VALIDATED", {
        accumulated_work_minutes: 240,
        division_id: 5,
      }),
    ];
    expect(
      buildDashboardWorkHours(
        rows,
        { ...filters, unitId: "UNIT-1", divisionId: "4" },
        "all",
      )[0].actualMinutes,
    ).toBe(60);
    expect(
      buildDashboardWorkHours(
        rows,
        {
          dateFrom: "2026-11-17",
          dateTo: "2026-11-18",
          unitId: "UNIT-1",
          divisionId: "4",
        },
        "all",
      )[0].actualMinutes,
    ).toBe(180);
  });
});
