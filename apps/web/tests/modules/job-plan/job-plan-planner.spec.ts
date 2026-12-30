import { describe, expect, test } from "bun:test";
import { jobPlanRuntimeReadItemSchema } from "@smsystem/contracts/job-plan-runtime";
import {
  applyJobPlanDraftCascade,
  buildCountdownPanelOptions,
  jobActualQcLabel,
  jobActualQcStatus,
  jobActualWorkStatus,
  jobActualWorkLabel,
  buildCreateJobPlanRuntimePayload,
  buildEditDraftJobPlanRuntimePayload,
  buildJobPlanDraftRecord,
  buildManualExecutionJobPlanRuntimePayload,
  calculateJobPlanDeadlineDate,
  createJobPlanRuntimeDraft,
  compareJobPlanRows,
  createEditDraftFromRow,
  createManualExecutionDraft,
  findJobPlanPanelValue,
  formatJobPlanRuntimeApproval,
  formatJobPlanRuntimeExecution,
  jobPlanComponentNames,
  jobPlanBreakMinutesForWindow,
  jobPlanPanelNames,
  jobPlanPartNames,
  jobPlanWindowMinutes,
  jobPlanEmployeeName,
  timeFromDateTime,
  liveJobPlanActualMinutes,
  liveJobPlanUnverifiedMinutes,
  isJobPlanCountdownPlannable,
  isBlankJobPlanRuntimeDraft,
  minutesToDuration,
  minutesToTime,
  mergeJobPlanDraftDisplayRows,
  partitionJobPlanDeleteTargets,
  reconcileJobPlanSelectedRows,
  resolveAdditionalJobTargetMinutes,
  splitJobPlanRuntimeDraftForSchedule,
  toJobPlanDraftDisplayRows,
  toLocalDateValue,
  toJobPlanRuntimeDisplayRows,
  resolveJobPlanDivisionName,
  validateJobPlanRuntimeDraft,
  canPerformJobPlanAction,
} from "../../../modules/job-plan/job-plan-planner";
import { resolveSmartSelectInputValue } from "../../../modules/units/components/master-panel-smart-select-editor";

test("runtime display retains per-actor capabilities and missing actions deny mutations", () => {
  const item = jobPlanRuntimeReadItemSchema.parse({
    plan_id: "PLAN", core_id: "CORE", car_id: "CAR", panel_id: 1, division_id: 4, employee_id: "EMP",
    task_date: "2026-11-16", planned_start_minute: 480, planned_finish_minute: 540, planned_work_minutes: 60,
    approval_state: "DIVISION_REVIEW", execution_state: "NOT_STARTED", ledger_state: "UNMATERIALIZED",
    legacy_status: "PLAN", urgent: true, is_rework: false, is_overtime: false, is_priority: false,
    note: null, source: "V2_REDIS", available_actions: ["approve", "reject"],
  });
  const [row] = toJobPlanRuntimeDisplayRows([item], [], []);
  expect(toJobPlanRuntimeDisplayRows([{ ...item, approval_stage_code: "KP", approval_stage_label: "Review KP" }], [], [])[0]?.approval).toBe("Review KP");
  expect(toJobPlanRuntimeDisplayRows([{ ...item, approval_stage_code: "QA", approval_stage_label: "Review QA" }], [], [])[0]?.approval).toBe("Review QA");
  expect(canPerformJobPlanAction(row!, "approve")).toBe(true);
  expect(canPerformJobPlanAction(row!, "monitor")).toBe(false);
  const [denied] = toJobPlanRuntimeDisplayRows([{...item, available_actions: []}], [], []);
  expect(canPerformJobPlanAction(denied!, "approve")).toBe(false);
  const [missing] = toJobPlanRuntimeDisplayRows([{...item, available_actions: undefined}], [], []);
  expect(canPerformJobPlanAction(missing!, "approve")).toBe(false);
});

test("QC result distinguishes a KD pass awaiting QA from final QC", () => {
  expect(jobActualQcLabel({ actualQcResult: "LOLOS", actualQcLevel: "QC_KD" } as never)).toBe("QC_KD · Menunggu QA");
  expect(jobActualQcLabel({ actualQcResult: "LOLOS", actualQcLevel: "QC_QA" } as never)).toBe("Lolos QC");
  expect(jobActualQcLabel({ actualQcResult: "TIDAK_LOLOS", actualQcLevel: "QC_QA" } as never)).toBe("Tidak lolos QC");
});

test("runtime display preserves monitoring evidence independently of worker actual minutes", () => {
  const item = jobPlanRuntimeReadItemSchema.parse({
    plan_id: "PLAN", core_id: "CORE", car_id: "CAR", panel_id: 1, division_id: 4, employee_id: "EMP",
    task_date: "2026-11-18", planned_start_minute: 480, planned_finish_minute: 540, planned_work_minutes: 60,
    approval_state: "APPROVED", execution_state: "FINISHED_PENDING_VALIDATION", ledger_state: "MATERIALIZED",
    legacy_status: null, urgent: false, is_rework: false, is_overtime: false, is_priority: false,
    note: null, source: "V2_REDIS", persisted_work_minutes: 60, has_monitoring: false,
  });
  expect(toJobPlanRuntimeDisplayRows([item], [], [])[0]?.hasMonitoring).toBe(false);
  expect(toJobPlanRuntimeDisplayRows([{ ...item, persisted_work_minutes: 0, has_monitoring: true }], [], [])[0]?.hasMonitoring).toBe(true);
});

const countdown = {
  value: "CORE-1",
  label: "Repair bumper",
  unitName: "MB 220S",
  carId: "220S",
  panelId: 10,
  divisionId: 7,
  divisionName: "BODY",
  panelName: "Front Bumper",
  jobName: "Repair bumper",
  kpId: "KP-1",
  kpName: "Iqbal",
  qaIds: ["QA-1"],
  qaNames: ["Hardian"],
  targetTotalHours: 8,
  remainingHours: 3,
};

const employee = {
  value: "EMP-1",
  label: "Asep",
  divisionId: 7,
  divisionName: "BODY",
};

test("Countdown target berlaku takes priority over a stale saved draft target", () => {
  const draft = {
    planId: "DRAFT-TARGET", coreId: countdown.value, status: "DRAFT",
    assignedUserId: employee.value, assignedUserName: employee.label,
    taskDate: "2026-12-23", targetHours: 2, targetTotalHours: 5,
    startTime: "08:00", finishTime: "10:00",
  } as never;
  expect(toJobPlanDraftDisplayRows([draft], [{ ...countdown, targetTotalHours: 8 }], [employee])[0]?.targetTotalText).toBe("08:00");
  expect(toJobPlanDraftDisplayRows([draft], [{ ...countdown, targetTotalHours: 4 }], [employee])[0]?.targetTotalText).toBe("04:00");
  expect(toJobPlanDraftDisplayRows([draft], [{ ...countdown, targetTotalHours: 0 }], [employee])[0]?.targetTotalText).toBe("00:00");
  expect(toJobPlanDraftDisplayRows([draft], [], [employee])[0]?.targetTotalText).toBe("05:00");
});

test("Plan and Actual defaults group by personnel name then numeric start time across units", () => {
  const rows = [
    { employeeName: "Bobi", startTime: "08:00", unitName: "A", id: "BOBI" },
    { employeeName: "Agus", startTime: "13:00", unitName: "A", id: "LATE" },
    { employeeName: "Agus", startTime: "-", unitName: "A", id: "NO-TIME" },
    { employeeName: "Agus", startTime: "8:30", unitName: "Z", id: "EARLY" },
    { employeeName: "Agus", startTime: "10:00", unitName: "B", id: "MIDDLE" },
  ];
  expect([...rows].sort(compareJobPlanRows).map(row => row.id)).toEqual(["EARLY", "MIDDLE", "LATE", "NO-TIME", "BOBI"]);
  expect(compareJobPlanRows({ employeeName: "agus", startTime: "08:30" }, rows[3]!)).toBe(0);
  expect(compareJobPlanRows(rows[2]!, rows[2]!)).toBe(0);
  expect(rows[0]?.id).toBe("BOBI");
});

test("personnel labels show only names without changing employee IDs or name punctuation", () => {
  expect(jobPlanEmployeeName("EMP-1 · Asep", "EMP-1")).toBe("Asep");
  expect(jobPlanEmployeeName("Asep", "EMP-1")).toBe("Asep");
  expect(jobPlanEmployeeName("Asep · Ujang", "EMP-1")).toBe("Asep · Ujang");
  const item = jobPlanRuntimeReadItemSchema.parse({
    plan_id: "PLAN", core_id: "CORE-1", car_id: "220S", panel_id: 10, division_id: 7, employee_id: "EMP-1",
    task_date: "2026-11-18", planned_start_minute: 480, planned_finish_minute: 600, planned_work_minutes: 120,
    approval_state: "APPROVED", execution_state: "NOT_STARTED", ledger_state: "UNMATERIALIZED",
    legacy_status: null, urgent: false, is_rework: false, is_overtime: false, is_priority: false, note: null, source: "V2_REDIS",
  });
  const [row] = toJobPlanRuntimeDisplayRows([item], [countdown], [{ ...employee, label: "EMP-1 · Asep" }]);
  expect(row).toMatchObject({ employeeName: "Asep", employeeId: "EMP-1" });
});

test("actual start and finish retain HH:mm for clock, ISO and SQL datetime inputs", () => {
  expect(timeFromDateTime("2026-11-18 17:45:00")).toBe("17:45");
  expect(timeFromDateTime("2026-11-19T02:15:00+07:00")).toBe("02:15");
  expect(timeFromDateTime("08:05:00")).toBe("08:05");
  expect(timeFromDateTime("08:05")).toBe("08:05");
  expect(timeFromDateTime("")).toBe("");
});

describe("Job Plan planner helpers", () => {
  test("preserves canonical Cancel ahead of completion and keeps partial work out of QC", () => {
    const item = jobPlanRuntimeReadItemSchema.parse({
      plan_id: "PLAN-1", core_id: "CORE-1", car_id: "220S", panel_id: 10, division_id: 7, employee_id: "EMP-1",
      task_date: "2026-11-12", planned_start_minute: 480, planned_finish_minute: 600, planned_work_minutes: 120,
      approval_state: "APPROVED", execution_state: "FINISHED_PENDING_VALIDATION", ledger_state: "UNMATERIALIZED",
      legacy_status: "CANCEL", urgent: false, is_rework: false, is_overtime: false, is_priority: false,
      note: null, source: "V2_REDIS", execution_status: "cancel", progress_percent: 100,
    });
    const [cancelled] = toJobPlanRuntimeDisplayRows([item], [{ ...countdown, remainingHours: 0 }], [employee]);
    expect(cancelled).toMatchObject({ executionStatus: "cancel", execution: "Dibatalkan", progressPercent: 100 });
    expect(jobActualWorkStatus(cancelled)).toBe("CANCEL");
    expect(jobActualQcStatus(cancelled, { actualQcResult: "LOLOS", actualQcLevel: "QC_QA" } as never)).toBe("-");
    const [partial] = toJobPlanRuntimeDisplayRows([{ ...item, execution_status: "onprogress", progress_percent: 40 }], [countdown], [employee]);
    expect(partial.execution).toBe("On Progress");
    expect(jobActualWorkLabel(partial)).toBe("On Progress");
    expect(jobActualWorkLabel({ ...partial, executionState: "RUNNING" })).toBe("Sedang dikerjakan");
    expect(jobActualWorkStatus(partial)).toBe("ONPROGRESS");
    expect(jobActualQcStatus(partial)).toBe("-");
    expect(jobActualQcStatus({ ...partial, progressPercent: 100 }, { actualQcResult: "LOLOS", actualQcLevel: "QC_QA" } as never)).toBe("-");
    expect(jobActualWorkStatus({ ...partial, executionState: "RUNNING", executionStatus: "done" })).toBe("ONPROGRESS");
    expect(jobActualQcStatus({ ...partial, executionState: "RUNNING", executionStatus: "done", progressPercent: 100 })).toBe("-");
    const [done] = toJobPlanRuntimeDisplayRows([{ ...item, execution_status: "done", progress_percent: 100 }], [countdown], [employee]);
    expect(jobActualWorkStatus(done)).toBe("DONE");
    expect(jobActualWorkLabel(done)).toBe("Selesai");
    expect(jobActualQcStatus(done)).toBe("Menunggu QC");
    expect(formatJobPlanRuntimeExecution("HOLD")).toBe("Jeda");
    expect(jobActualWorkStatus({ ...partial, executionState: "HOLD", actualStartAt: "2026-11-12T08:00:00+07:00" })).toBe("JEDA");
    expect(jobActualWorkStatus({ ...partial, executionState: "HOLD", actualStartAt: null, accumulatedWorkMinutes: 0 })).toBe("PENDING");
    expect(jobActualWorkStatus({ ...partial, executionStatus: undefined })).toBe("ONPROGRESS");
  });

  test("calculates deadline from target hours and workshop capacity", () => {
    expect(calculateJobPlanDeadlineDate("2026-10-01", 16 * 60)).toBe("2026-10-02");
    expect(calculateJobPlanDeadlineDate("2026-10-02", 16 * 60)).toBe("2026-10-05");
    expect(calculateJobPlanDeadlineDate("2026-10-03", 6 * 60)).toBe("2026-10-05");
    expect(calculateJobPlanDeadlineDate("2026-10-04", 60)).toBe("2026-10-05");
  });

  test("normalizes the active job description response key at the contract boundary", () => {
    const result = jobPlanRuntimeReadItemSchema.parse({
      plan_id: "PLAN-1",
      core_id: "CORE-1",
      car_id: "220S",
      panel_id: 10,
      division_id: 7,
      employee_id: "EMP-1",
      task_date: "2026-09-15",
      planned_start_minute: 480,
      planned_finish_minute: 600,
      planned_work_minutes: 120,
      approval_state: "DRAFT",
      execution_state: "NOT_STARTED",
      ledger_state: "UNMATERIALIZED",
      legacy_status: null,
      urgent: false,
      is_rework: false,
      is_overtime: false,
      is_priority: false,
      job_description: "Repair bumper",
      note: null,
      source: "V2_REDIS",
      version: 1,
    });

    expect(result.jobdescription).toBe("Repair bumper");
    expect("job_description" in result).toBe(false);
  });

  test("keeps runtime display metadata for execution rows without countdown lookup", () => {
    const result = jobPlanRuntimeReadItemSchema.parse({
      plan_id: "PLAN-1",
      core_id: "CORE-MISSING",
      car_id: "JAGUARXK120_MRJAMES",
      panel_id: null,
      division_id: 12,
      employee_id: "SM-11.003",
      task_date: "2026-09-30",
      planned_start_minute: 480,
      planned_finish_minute: 540,
      planned_work_minutes: 60,
      approval_state: "APPROVED",
      execution_state: "NOT_STARTED",
      ledger_state: "MATERIALIZED",
      legacy_status: "PLAN",
      urgent: false,
      is_rework: false,
      is_overtime: false,
      is_priority: false,
      jobdescription: "CLEANING",
      unit_name: "JAGUAR XK120",
      panel_name: "BODY DEPAN",
      division_name: "INTERIOR",
      employee_name: "AGUS RUSMAWAN",
      note: null,
      source: "MYSQL_V2_PROJECTION",
      version: 4,
      projection_ready: true,
      accumulated_work_minutes: 0,
      persisted_work_minutes: 0,
      unverified_work_minutes: 0,
      actual_start: "2026-09-30T08:00:00+07:00",
      actual_finish: "2026-09-30T09:00:00+07:00",
      active_segment_started_at: "2026-09-30T09:15:00+07:00",
      live_state_available: true,
      read_only: false,
    });

    const [row] = toJobPlanRuntimeDisplayRows([result], [], []);

    expect(row).toMatchObject({
      unitName: "JAGUAR XK120",
      panelName: "BODY DEPAN",
      divisionName: "INTERIOR",
      employeeName: "AGUS RUSMAWAN",
      actualStartAt: "2026-09-30T08:00:00+07:00",
      actualFinishAt: "2026-09-30T09:00:00+07:00",
      activeSegmentStartedAt: "2026-09-30T09:15:00+07:00",
    });
  });

  test("projects running actual minutes from active segment start", () => {
    const [row] = toJobPlanRuntimeDisplayRows([
      {
        plan_id: "PLAN-1",
        core_id: "CORE-1",
        car_id: "220S",
        panel_id: 10,
        division_id: 7,
        employee_id: "EMP-1",
        task_date: "2026-09-15",
        planned_start_minute: 480,
        planned_finish_minute: 600,
        planned_work_minutes: 120,
        approval_state: "APPROVED",
        execution_state: "RUNNING",
        ledger_state: "MATERIALIZED",
        legacy_status: null,
        urgent: false,
        is_rework: false,
        is_overtime: false,
        is_priority: false,
        jobdescription: "Repair bumper",
        note: null,
        source: "V2_REDIS",
        version: 6,
        projection_ready: true,
        accumulated_work_minutes: 30,
        persisted_work_minutes: 10,
        unverified_work_minutes: 20,
        active_segment_started_at: "2026-09-15T08:00:00+07:00",
        live_state_available: true,
        read_only: false,
      },
    ], [countdown], [employee]);

    const now = new Date("2026-09-15T08:45:00+07:00");

    expect(liveJobPlanActualMinutes(row, now)).toBe(75);
    expect(liveJobPlanUnverifiedMinutes(row, now)).toBe(65);
  });

  test("formats runtime states without collapsing domains", () => {
    expect(formatJobPlanRuntimeApproval("DIVISION_REVIEW")).toBe("Review tahap 1");
    expect(formatJobPlanRuntimeApproval("UNIT_REVIEW")).toBe("Review tahap 2");
    expect(formatJobPlanRuntimeApproval("MANAGEMENT_REVIEW")).toBe("Review tahap 3");
    expect(formatJobPlanRuntimeExecution("FINISHED_PENDING_VALIDATION")).toBe("Menunggu Validasi");
  });

  test("formats planned minutes for grid display", () => {
    expect(minutesToTime(8 * 60 + 30)).toBe("08:30");
    expect(minutesToDuration(150)).toBe("02:30");
  });

  test("uses the browser local date for a new draft", () => {
    expect(toLocalDateValue(new Date(2026, 8, 16, 23, 59))).toBe("2026-09-16");
  });

  test("enriches read rows from countdown and employee references", () => {
    const rows = toJobPlanRuntimeDisplayRows([
      {
        plan_id: "PLAN-1",
        core_id: "CORE-1",
        car_id: "220S",
        panel_id: 10,
        division_id: 7,
        employee_id: "EMP-1",
        task_date: "2026-09-15",
        planned_start_minute: 480,
        planned_finish_minute: 600,
        planned_work_minutes: 120,
        approval_state: "DIVISION_REVIEW",
        execution_state: "NOT_STARTED",
        ledger_state: "UNMATERIALIZED",
        legacy_status: null,
        urgent: false,
        is_rework: false,
        is_overtime: false,
        is_priority: false,
        jobdescription: null,
        note: null,
        source: "V2_REDIS",
        version: 3,
        projection_ready: true,
        accumulated_work_minutes: 0,
        persisted_work_minutes: 0,
        unverified_work_minutes: 0,
        live_state_available: true,
        read_only: false,
      },
    ], [countdown], [employee]);

    expect(rows[0]).toMatchObject({
      unitName: "MB 220S",
      panelName: "Front Bumper",
      employeeName: "Asep",
      approval: "Review tahap 1",
      execution: "Belum Mulai",
      ledger: "Belum Diproses",
      sync: "Synced",
    });
  });

  test("uses employee division name when countdown reference is missing", () => {
    const rows = toJobPlanRuntimeDisplayRows([
      {
        plan_id: "PLAN-1",
        core_id: "MISSING-CORE",
        car_id: "220S",
        panel_id: 10,
        division_id: 11,
        employee_id: "EMP-1",
        task_date: "2026-09-15",
        planned_start_minute: 480,
        planned_finish_minute: 600,
        planned_work_minutes: 120,
        approval_state: "DRAFT",
        execution_state: "NOT_STARTED",
        ledger_state: "UNMATERIALIZED",
        legacy_status: null,
        urgent: false,
        is_rework: false,
        is_overtime: false,
        is_priority: false,
        jobdescription: "Repair bumper",
        note: null,
        source: "V2_REDIS",
        version: 1,
        projection_ready: true,
        accumulated_work_minutes: 0,
        persisted_work_minutes: 0,
        unverified_work_minutes: 0,
        live_state_available: true,
        read_only: false,
      },
    ], [], [employee]);

    expect(rows[0]?.divisionName).toBe("BODY");
  });

  test("resolves division labels from scoped employee references", () => {
    expect(resolveJobPlanDivisionName(7, [], [employee], [])).toBe("BODY");
  });

  test("builds a shared mobile draft from a web planner row", () => {
    const draft = {
      clientId: "draft-web-1",
      isNew: true as const,
      sourceType: "countdown" as const,
      workMode: "normal" as const,
      coreId: "CORE-1",
      divisionId: 7,
      carId: "220S",
      panelId: 10,
      jobTypeId: "",
      jobTypeName: "",
      employeeId: "EMP-1",
      taskDate: "2026-09-15",
      startTime: "08:00",
      durationText: "01:39",
      jobDescription: "Repair bumper",
      note: "Periksa sisi bawah",
      isOvertime: false,
      isRework: false,
      isPriority: false,
      error: null,
    };

    expect(buildJobPlanDraftRecord(draft, {
      countdowns: [countdown],
      employees: [employee],
      divisions: [],
      panels: [{ value: "10", label: "Front Bumper", panelName: "Front Bumper", carId: "220S" }],
      jobTypes: [],
    })).toMatchObject({
      draftItemId: "draft-web-1",
      sourceType: "COUNTDOWN",
      coreId: "CORE-1",
      divisionId: 7,
      divisionName: "BODY",
      panelName: "Front Bumper",
      assignedUserId: "EMP-1",
      targetHours: 1.65,
      finishTime: "09:39",
      note: "Periksa sisi bawah",
    });
  });

  test("keeps additional draft panel label when panel references are lazy", () => {
    const draft = {
      clientId: "draft-web-lazy-panel",
      isNew: true as const,
      sourceType: "additional" as const,
      workMode: "normal" as const,
      coreId: "",
      divisionId: 7,
      carId: "220S",
      panelId: 99,
      panelName: "Quarter Panel",
      jobTypeId: "JOB-1",
      jobTypeName: "",
      employeeId: "EMP-1",
      taskDate: "2026-09-15",
      startTime: "08:00",
      durationText: "02:00",
      jobDescription: "Making pola",
      note: "Ikuti bentuk panel",
      isOvertime: false,
      isRework: false,
      isPriority: false,
      error: null,
    };

    expect(buildJobPlanDraftRecord(draft, {
      countdowns: [],
      employees: [employee],
      divisions: [],
      panels: [],
      jobTypes: [{ value: "JOB-1", label: "Making", jobName: "Making", divisionId: 7 }],
    })).toMatchObject({
      draftItemId: "draft-web-lazy-panel",
      sourceType: "COUNTDOWN",
      panelId: 99,
      panelName: "Quarter Panel",
      jobName: "Making",
    });
  });

  test("defaults blank additional target to the daily target", () => {
    expect(resolveAdditionalJobTargetMinutes("", 99)).toEqual({ value: 99 });
    expect(resolveAdditionalJobTargetMinutes(null, 99)).toEqual({ value: 99 });
    expect(resolveAdditionalJobTargetMinutes("02:00", 99)).toEqual({ value: 120 });
    expect(resolveAdditionalJobTargetMinutes("01:00", 99)).toEqual({
      value: null,
      error: "Target awal tidak boleh lebih kecil dari total target hari ini.",
    });
  });

  test("keeps daily target separate from total Countdown target in the shared draft", () => {
    const draft = {
      clientId: "draft-web-total-target",
      isNew: true as const,
      sourceType: "additional" as const,
      workMode: "normal" as const,
      coreId: "",
      divisionId: 7,
      carId: "220S",
      panelId: 99,
      panelName: "Quarter Panel",
      jobTypeId: "JOB-1",
      jobTypeName: "",
      employeeId: "EMP-1",
      taskDate: "2026-09-15",
      startTime: "08:00",
      durationText: "01:39",
      targetTotalText: "04:00",
      jobDescription: "Making pola",
      note: "Ikuti bentuk panel",
      isOvertime: false,
      isRework: false,
      isPriority: false,
      error: null,
    };

    expect(buildJobPlanDraftRecord(draft, {
      countdowns: [],
      employees: [employee],
      divisions: [],
      panels: [],
      jobTypes: [{ value: "JOB-1", label: "Making", jobName: "Making", divisionId: 7 }],
    })).toMatchObject({
      targetHours: 1.65,
      finishTime: "09:39",
    });
  });

  test("keeps normal plan panel choices limited to plannable countdown panels", () => {
    expect(isJobPlanCountdownPlannable({ ...countdown, availablePlanHours: 0 })).toBe(false);
    expect(isJobPlanCountdownPlannable({ ...countdown, status: "READY_QC" })).toBe(false);

    expect(buildCountdownPanelOptions([
      { ...countdown, panelId: 10, panelName: "Front Bumper", availablePlanHours: 1 },
      { ...countdown, value: "CORE-2", panelId: 11, panelName: "Rear Door", availablePlanHours: 0 },
      { ...countdown, value: "CORE-3", panelId: 12, panelName: "Hood", status: "REJECTED" },
      { ...countdown, value: "CORE-4", panelId: 13, panelName: "Interior Trim", divisionId: 8, availablePlanHours: 1 },
      { ...countdown, value: "CORE-5", panelId: null, panelName: "Tanpa Panel", availablePlanHours: 1 },
    ], { divisionId: 7, carId: "220S" })).toEqual([
      { value: "10", label: "Front Bumper" },
    ]);
  });

  test("keeps legacy mobile draft remaining hours visible without countdown reference", () => {
    const rows = toJobPlanDraftDisplayRows([
      {
        planId: "draft-1",
        coreId: "CORE-MISSING",
        taskDate: "2026-09-15",
        unitName: "MB 220S",
        divisionId: 7,
        divisionName: "BODY",
        panelName: "Panel Body",
        panelSectionName: "Panel Body",
        jobName: null,
        masterJobName: "Repair",
        assignedUserId: "EMP-1",
        assignedUserName: "Asep",
        targetHours: 1.65,
        targetDailyHours: 1.65,
        targetTotalHours: 1.65,
        startTime: "08:00",
        finishTime: "09:39",
        isOvertime: false,
        isPriority: false,
        status: "DRAFT",
        jobDescription: "Repair",
        instructionText: "Repair part",
        note: "Repair part",
        draftSourceType: "COUNTDOWN",
        draftCarId: "220S",
        draftPanelId: 10,
        draftJobTypeId: null,
        draftDeadlineDate: null,
        draftIsRework: true,
        draftIsNonTechnicalJob: false,
        availablePlanHours: null,
        remainingHours: null,
        progressPercent: null,
      },
    ], [], [employee]);

    expect(rows[0]?.panelName).toBe("Panel Body");
    expect(rows[0]?.remainingText).toBe("01:39");
    expect(rows[0]?.sharedDraftId).toBe("draft-1");
    const edit = createEditDraftFromRow(rows[0]!);
    expect(edit.sharedDraftId).toBe("draft-1");
    expect(edit.isRework).toBe(true);
    const linkedDraft = { ...rows[0]!, sharedLinkedPlanId: "PLAN-1", sharedLinkedPlanVersion: 1 };
    const canonical = { ...rows[0]!, planId: "PLAN-1", sharedDraftId: undefined, version: 3 };
    const distinctDraft = { ...canonical, planId: "PLAN-2" };
    const merged = mergeJobPlanDraftDisplayRows([canonical, distinctDraft], [linkedDraft]);
    expect(merged.map((row) => row.planId)).toEqual(["draft-1", "PLAN-2"]);
    expect(merged[0]?.sharedLinkedPlanVersion).toBe(3);
    expect(mergeJobPlanDraftDisplayRows([{ ...canonical, approvalState: "DIVISION_REVIEW" }], [linkedDraft])).toHaveLength(2);
  });

  test("hides cancelled rows from the operational grid", () => {
    const rows = toJobPlanRuntimeDisplayRows([
      {
        plan_id: "PLAN-1",
        core_id: "CORE-1",
        car_id: "220S",
        panel_id: 10,
        division_id: 7,
        employee_id: "EMP-1",
        task_date: "2026-09-15",
        planned_start_minute: 480,
        planned_finish_minute: 600,
        planned_work_minutes: 120,
        approval_state: "CANCELLED",
        execution_state: "NOT_STARTED",
        ledger_state: "UNMATERIALIZED",
        legacy_status: null,
        urgent: false,
        is_rework: false,
        is_overtime: false,
        is_priority: false,
        jobdescription: "Repair bumper",
        note: null,
        source: "V2_REDIS",
        version: 1,
        projection_ready: true,
        accumulated_work_minutes: 0,
        persisted_work_minutes: 0,
        unverified_work_minutes: 0,
        live_state_available: true,
        read_only: false,
      },
    ], [countdown], [employee]);

    expect(rows).toHaveLength(0);
  });

  test("validates and builds canonical create payload", () => {
    const draft = {
      clientId: "draft-1",
      isNew: true as const,
      sourceType: "countdown" as const,
      workMode: "normal" as const,
      coreId: "CORE-1",
      divisionId: 1,
      carId: "CAR-1",
      panelId: 10,
      jobTypeId: "",
      jobTypeName: "",
      employeeId: "EMP-1",
      taskDate: "2026-09-15",
      startTime: "08:00",
      durationText: "03:00",
      jobDescription: "Repair bumper",
      note: "",
      isOvertime: false,
      isRework: false,
      isPriority: true,
      error: null,
    };

    expect(validateJobPlanRuntimeDraft(draft)).toBeNull();
    expect(buildCreateJobPlanRuntimePayload(draft, "USER-1", "cmd-1")).toMatchObject({
      userId: "USER-1",
      coreId: "CORE-1",
      employeeId: "EMP-1",
      plannedStartMinute: 480,
      plannedWorkMinutes: 180,
      commandId: "cmd-1",
      isPriority: true,
    });
  });

  test("validates additional jobdesc draft before countdown exists", () => {
    const draft = {
      clientId: "draft-additional-1",
      isNew: true as const,
      sourceType: "additional" as const,
      workMode: "overtime" as const,
      coreId: "additional:JOB-1",
      divisionId: 1,
      carId: "CAR-1",
      panelId: 10,
      jobTypeId: "JOB-1",
      jobTypeName: "",
      employeeId: "EMP-1",
      taskDate: "2026-09-15",
      startTime: "17:00",
      durationText: "02:00",
      jobDescription: "Jobdesc tambahan",
      note: "Temuan dadakan",
      isOvertime: true,
      isRework: false,
      isPriority: false,
      error: null,
    };

    expect(validateJobPlanRuntimeDraft(draft)).toBeNull();
  });

  test("keeps PIC and schedule required while nontechnical unit and panel are optional", () => {
    const draft = {
      ...createJobPlanRuntimeDraft(null),
      sourceType: "additional" as const,
      isNonTechnicalJob: true,
      divisionId: 7,
      employeeId: "EMP-1",
      jobTypeName: "Briefing pagi",
      jobDescription: "Briefing pembagian pekerjaan",
      taskDate: "2026-11-03",
      durationText: "01:00",
      carId: "220S",
      panelId: 10,
    };
    expect(validateJobPlanRuntimeDraft(draft)).toBeNull();
    expect(validateJobPlanRuntimeDraft({ ...draft, divisionId: null })).toBe("Team wajib dipilih.");
    expect(validateJobPlanRuntimeDraft({ ...draft, employeeId: "" })).toBe("PIC wajib dipilih.");
    expect(validateJobPlanRuntimeDraft({ ...draft, jobTypeName: "", jobDescription: "" })).not.toBeNull();
    expect(validateJobPlanRuntimeDraft({ ...draft, taskDate: "wrong" })).not.toBeNull();
    expect(validateJobPlanRuntimeDraft({ ...draft, durationText: "wrong" })).not.toBeNull();
    expect(validateJobPlanRuntimeDraft({ ...draft, carId: "" })).toBeNull();
    expect(validateJobPlanRuntimeDraft({ ...draft, panelId: null })).toBeNull();
  });

  test("treats only untouched new rows as blank and never weakens validation", () => {
    const empty = createJobPlanRuntimeDraft(null);
    const complete = { ...empty, coreId: "CORE-1", divisionId: 1, carId: "CAR-1", panelId: 10, employeeId: "EMP-1", jobDescription: "Repair bumper" };
    expect(isBlankJobPlanRuntimeDraft(empty)).toBe(true);
    expect(isBlankJobPlanRuntimeDraft(complete)).toBe(false);
    expect([complete, empty].filter((row) => !isBlankJobPlanRuntimeDraft(row))).toEqual([complete]);
    expect(validateJobPlanRuntimeDraft(complete)).toBeNull();
    expect(validateJobPlanRuntimeDraft(empty)).toBe("Countdown wajib dipilih.");
  });

  test("ignores scheduling and boolean defaults when detecting blank rows", () => {
    const empty = createJobPlanRuntimeDraft(null);
    expect(isBlankJobPlanRuntimeDraft({
      ...empty, taskDate: "2026-12-12", startTime: "17:00", durationText: "08:00",
      workMode: "overtime", isOvertime: true, isRework: true, isPriority: true, urgent: true, isNonTechnicalJob: true,
    })).toBe(true);
  });

  test("keeps partially filled rows so validation reports what is missing", () => {
    const empty = createJobPlanRuntimeDraft(null);
    for (const patch of [
      { divisionId: 1 }, { carId: "CAR-1" }, { panelId: 10 }, { coreId: "CORE-1" }, { employeeId: "EMP-1" },
      { jobDescription: "Repair" }, { initialFinding: "Retak" }, { note: "Catatan" }, { jobTypeName: "Briefing" },
      { targetTotalText: "08:00" }, { replacesPlanId: "PLAN-1" }, { sharedDraftId: "SHARED-1" },
    ]) {
      expect(isBlankJobPlanRuntimeDraft({ ...empty, ...patch })).toBe(false);
    }
    expect(validateJobPlanRuntimeDraft({ ...empty, employeeId: "EMP-1" })).toBe("Countdown wajib dipilih.");
  });

  test("ignores only the generated own PIC and supplemental reason defaults", () => {
    const empty = createJobPlanRuntimeDraft(null);
    const defaults = { employeeId: "USER-1", note: "[Tambahan] Temuan dadakan" };
    expect(isBlankJobPlanRuntimeDraft({ ...empty, employeeId: "USER-1", note: defaults.note, urgent: true }, defaults)).toBe(true);
    expect(isBlankJobPlanRuntimeDraft({ ...empty, employeeId: "EMP-2" }, defaults)).toBe(false);
    expect(isBlankJobPlanRuntimeDraft({ ...empty, note: "Catatan lain" }, defaults)).toBe(false);
    expect(isBlankJobPlanRuntimeDraft({ ...empty, employeeId: "USER-1" })).toBe(false);
  });

  test("keeps additional-task rows that have no Countdown yet", () => {
    const row = { ...createJobPlanRuntimeDraft(null), sourceType: "additional" as const, jobTypeName: "Briefing pagi" };
    expect(isBlankJobPlanRuntimeDraft(row)).toBe(false);
    expect(validateJobPlanRuntimeDraft(row)).toBe("Team wajib dipilih.");
  });

  test("retains nontechnical classification and the exact additional Countdown context", () => {
    const draft = {
      ...createJobPlanRuntimeDraft(countdown),
      sourceType: "additional" as const,
      isNonTechnicalJob: true,
      divisionId: 7,
      employeeId: "EMP-1",
      jobTypeId: "NONTECHNICAL-JOB",
      jobTypeName: "Briefing pagi",
      jobDescription: "Briefing pembagian pekerjaan",
      taskDate: "2026-11-03",
      durationText: "01:00",
      targetTotalText: "32:00",
    };
    const record = buildJobPlanDraftRecord(draft, {
      countdowns: [countdown], employees: [employee], divisions: [], panels: [], jobTypes: [],
    });
    expect(record).toMatchObject({
      sourceType: "COUNTDOWN", isNonTechnicalJob: true,
      coreId: "CORE-1", carId: "220S", panelId: 10, panelName: "Front Bumper", jobTypeId: "NONTECHNICAL-JOB",
      unitName: "MB 220S", targetHours: 1,
      jobDescription: "Briefing pembagian pekerjaan", assignedUserId: "EMP-1",
    });
  });

  test("derives component, panel, and part options from one unit panel list", () => {
    const panels = [
      { value: "11", label: "Front Bumper", panelName: "Front Bumper", componentName: "Bumper", partName: "Bracket", carId: "220S" },
      { value: "12", label: "Front Bumper", panelName: "Front Bumper", componentName: "Bumper", partName: null, carId: "220S" },
      { value: "13", label: "Rear Door", panelName: "Rear Door", componentName: "Door", partName: "Handle", carId: "220S" },
    ];

    expect(jobPlanComponentNames(panels)).toEqual(["Bumper", "Door"]);
    expect(jobPlanPanelNames(panels, "Bumper")).toEqual(["Front Bumper"]);
    expect(jobPlanPartNames(panels, "Front Bumper")).toEqual(["Bracket", "Tanpa part"]);
    expect(findJobPlanPanelValue(panels, "Front Bumper", "Bracket")).toBe("11");
    expect(findJobPlanPanelValue(panels, "Front Bumper", "")).toBe("12");
    expect(findJobPlanPanelValue(panels, "Rear Door", "Bracket")).toBeNull();
  });

  test("derives the daily target from the work window minus the weekday break", () => {
    // 2026-09-02 Rabu, 2026-09-04 Jumat, 2026-09-05 Sabtu, 2026-09-06 Minggu.
    expect(jobPlanWindowMinutes("08:00", "17:00")).toBe(540);
    expect(jobPlanBreakMinutesForWindow("2026-09-02", "08:00", "17:00")).toBe(60);
    expect(jobPlanBreakMinutesForWindow("2026-09-04", "08:00", "17:00")).toBe(90);
    expect(jobPlanBreakMinutesForWindow("2026-09-05", "08:00", "14:00")).toBe(60);
    expect(jobPlanBreakMinutesForWindow("2026-09-06", "08:00", "17:00")).toBe(0);
    // Window yang tidak melewati jam istirahat tidak memotong apa pun.
    expect(jobPlanBreakMinutesForWindow("2026-09-02", "08:00", "12:00")).toBe(0);
    expect(jobPlanBreakMinutesForWindow("2026-09-02", "17:00", "22:00")).toBe(0);
    expect(jobPlanBreakMinutesForWindow("2026-09-04", "11:00", "11:30")).toBe(0);
  });

  test("splits a normal draft that passes the overtime threshold", () => {
    const draft = {
      clientId: "draft-1",
      isNew: true as const,
      sourceType: "countdown" as const,
      workMode: "normal" as const,
      coreId: "CORE-1",
      divisionId: 1,
      carId: "CAR-1",
      panelId: 10,
      jobTypeId: "",
      jobTypeName: "",
      employeeId: "EMP-1",
      taskDate: "2026-09-02",
      startTime: "08:00",
      durationText: "09:00",
      jobDescription: "Repair bumper",
      initialFinding: "",
      note: "",
      isOvertime: false,
      isRework: false,
      isPriority: false,
      error: null,
    };

    expect(splitJobPlanRuntimeDraftForSchedule(draft)).toMatchObject([
      { workMode: "normal", isOvertime: false, startTime: "08:00", durationText: "08:00" },
      { workMode: "overtime", isOvertime: true, startTime: "17:00", durationText: "01:00" },
    ]);
  });

  test("builds edit draft mutation payload", () => {
    const draft = {
      clientId: "edit-1",
      isNew: true as const,
      sourceType: "countdown" as const,
      workMode: "normal" as const,
      coreId: "CORE-1",
      divisionId: 1,
      carId: "CAR-1",
      panelId: 10,
      jobTypeId: "",
      jobTypeName: "",
      employeeId: "EMP-1",
      taskDate: "2026-09-15",
      startTime: "08:00",
      durationText: "02:00",
      jobDescription: "Repair bumper edited",
      note: "revisi",
      isOvertime: false,
      isRework: false,
      isPriority: false,
      error: null,
    };

    expect(buildEditDraftJobPlanRuntimePayload(draft, "USER-1", "cmd-edit", 4)).toMatchObject({
      action: "edit_draft",
      userId: "USER-1",
      expectedVersion: 4,
      employeeId: "EMP-1",
      jobDescription: "Repair bumper edited",
    });
  });

  test("creates an editable draft from a saved draft row", () => {
    const [row] = toJobPlanRuntimeDisplayRows([
      {
        plan_id: "PLAN-1",
        core_id: "CORE-1",
        car_id: "220S",
        panel_id: 10,
        division_id: 7,
        employee_id: "EMP-1",
        task_date: "2026-09-15",
        planned_start_minute: 480,
        planned_finish_minute: 600,
        planned_work_minutes: 120,
        approval_state: "DRAFT",
        execution_state: "NOT_STARTED",
        ledger_state: "UNMATERIALIZED",
        legacy_status: null,
        urgent: false,
        is_rework: false,
        is_overtime: false,
        is_priority: true,
        jobdescription: "Repair bumper",
        note: "awal",
        source: "V2_REDIS",
        version: 7,
        projection_ready: true,
        accumulated_work_minutes: 0,
        persisted_work_minutes: 0,
        unverified_work_minutes: 0,
        live_state_available: true,
        read_only: false,
      },
    ], [countdown], [employee]);

    expect(createEditDraftFromRow(row)).toMatchObject({
      editPlanId: "PLAN-1",
      editVersion: 7,
      coreId: "CORE-1",
      employeeId: "EMP-1",
      durationText: "02:00",
      note: "awal",
      isPriority: true,
    });
  });

  test("builds manual execution payload from detail draft", () => {
    const [row] = toJobPlanRuntimeDisplayRows([
      {
        plan_id: "PLAN-1",
        core_id: "CORE-1",
        car_id: "220S",
        panel_id: 10,
        division_id: 7,
        employee_id: "EMP-1",
        task_date: "2026-09-15",
        planned_start_minute: 480,
        planned_finish_minute: 600,
        planned_work_minutes: 120,
        approval_state: "APPROVED",
        execution_state: "NOT_STARTED",
        ledger_state: "UNMATERIALIZED",
        legacy_status: null,
        urgent: false,
        is_rework: false,
        is_overtime: false,
        is_priority: false,
        jobdescription: "Repair bumper",
        note: null,
        source: "V2_REDIS",
        version: 5,
        projection_ready: true,
        accumulated_work_minutes: 0,
        persisted_work_minutes: 0,
        unverified_work_minutes: 0,
        live_state_available: true,
        read_only: false,
      },
    ], [countdown], [employee]);
    const draft = {
      ...createManualExecutionDraft(row),
      actualStart: "2026-09-15T08:00",
      actualFinish: "2026-09-15T10:00",
      breakMinutesText: "00:30",
      status: "done" as const,
      progressText: "100",
    };

    expect(buildManualExecutionJobPlanRuntimePayload(draft, "USER-1", "cmd-manual")).toMatchObject({
      userId: "USER-1",
      commandId: "cmd-manual",
      expectedVersion: 5,
      actualMinutes: 90,
      result: "Selesai",
      note: "Status: Selesai · Progress: 100% · Istirahat: 00:30",
    });
  });
});


test("supplemental workflow survives draft storage and canonical create without changing daily target", () => {
  const row = { ...createJobPlanRuntimeDraft(countdown), employeeId: employee.value, taskDate: "2026-11-14",
    durationText: "02:00", targetTotalText: "08:00", urgent: true, note: "[Penggantian] Unit sebelumnya ditahan" };
  const record = buildJobPlanDraftRecord(row, { countdowns: [countdown], employees: [employee], divisions: [], panels: [], jobTypes: [] });
  expect(record.urgent).toBe(true);
  expect(record.targetHours).toBe(2);
  const payload = buildCreateJobPlanRuntimePayload(row, "KD-1", "additional-1");
  expect(payload).toMatchObject({ urgent: true, plannedWorkMinutes: 120, note: row.note });
});

describe("SmartSelectCellEditor inline input resolution", () => {
  const people = [
    { value: "YUDHA", label: "Yudha" },
    { value: "ANGGOTA", label: "Anggota lain" },
  ];

  test("clears empty input instead of matching missing option codes or falling back to prior value", () => {
    expect(resolveSmartSelectInputValue("", people, "YUDHA")).toBe("");
    expect(resolveSmartSelectInputValue("   ", people, "YUDHA")).toBe("");
  });

  test("selects another option by label, value, code, or unique partial match and rejects ambiguous/unknown input", () => {
    expect(resolveSmartSelectInputValue("Anggota lain", people, "YUDHA")).toBe("ANGGOTA");
    expect(resolveSmartSelectInputValue("ANGGOTA", people, "YUDHA")).toBe("ANGGOTA");
    expect(resolveSmartSelectInputValue("anggota", people, "YUDHA")).toBe("ANGGOTA");
    expect(resolveSmartSelectInputValue("a", people, "YUDHA")).toBe("YUDHA");
    expect(resolveSmartSelectInputValue("tidak ada", people, "YUDHA")).toBe("YUDHA");
    expect(resolveSmartSelectInputValue("MCH", [{ value: "7", label: "Mechanic", code: "MCH" }], "")).toBe("7");
  });
});

describe("Job Plan draft cascade and selection state", () => {
  test("clears dependent PIC, unit, panel, and jobdesc when division changes or clears", () => {
    const populated = {
      ...createJobPlanRuntimeDraft(countdown),
      divisionId: 8,
      employeeId: "YUDHA",
      jobTypeId: "JT-1",
      jobTypeName: "Custom",
      initialFinding: "Retak",
    };

    expect(applyJobPlanDraftCascade(populated, "divisionId")).toMatchObject({
      divisionId: 8,
      employeeId: "",
      carId: "",
      panelId: null,
      panelName: "",
      coreId: "",
      jobTypeId: "",
      jobTypeName: "",
      jobDescription: "",
      initialFinding: "",
    });
  });

  test("clears dependent panel and jobdesc on unit change, and clears jobdesc when coreId is cleared", () => {
    const populated = {
      ...createJobPlanRuntimeDraft(countdown),
      employeeId: "YUDHA",
      panelName: "Front Bumper",
      initialFinding: "Retak",
    };

    expect(applyJobPlanDraftCascade({ ...populated, carId: "UNIT-2" }, "carId")).toMatchObject({
      carId: "UNIT-2",
      employeeId: "YUDHA",
      panelId: null,
      panelName: "",
      coreId: "",
      jobDescription: "",
      initialFinding: "",
    });

    expect(applyJobPlanDraftCascade({ ...populated, panelId: 22 }, "panelId", "Rear Door")).toMatchObject({
      panelId: 22,
      panelName: "Rear Door",
      coreId: "",
      jobDescription: "",
      initialFinding: "",
    });

    expect(applyJobPlanDraftCascade({ ...populated, coreId: "" }, "coreId")).toMatchObject({
      coreId: "",
      jobDescription: "",
      initialFinding: "",
    });
  });

  test("reconciles stale selected rows after deletion and separates local vs permitted persisted delete targets", () => {
    const draft1 = { clientId: "draft-1", isNew: true as const };
    const draft2 = { clientId: "draft-2", isNew: true as const };
    const persistedAllowed = { clientId: "plan-1", isNew: false as const, canCancel: true };
    const persistedDenied = { clientId: "plan-2", isNew: false as const, canCancel: false };

    const targets = partitionJobPlanDeleteTargets(
      [draft1, persistedAllowed, persistedDenied],
      (row) => row.canCancel,
    );
    expect(targets.localRows).toEqual([draft1]);
    expect(targets.persistedRows).toEqual([persistedAllowed]);

    const afterDelete = reconcileJobPlanSelectedRows([draft1, draft2], [draft2]);
    expect(afterDelete).toEqual([draft2]);
    expect(reconcileJobPlanSelectedRows([draft1], [])).toEqual([]);

    const persistedV1 = { clientId: "plan-1", version: 1 };
    const persistedV2 = { clientId: "plan-1", version: 2 };
    const currentSelection = [persistedV1];
    expect(reconcileJobPlanSelectedRows(currentSelection, [persistedV1])).toBe(currentSelection);
    const updatedSelection = reconcileJobPlanSelectedRows(currentSelection, [persistedV2]);
    expect(updatedSelection).toEqual([persistedV2]);
    expect(updatedSelection[0]).toBe(persistedV2);
  });
});


test("replacement draft retains original task through reload and edit without changing daily target", () => {
  const draft = { ...createJobPlanRuntimeDraft(countdown), employeeId: employee.value, durationText: "02:00", targetTotalText: "08:00", replacesPlanId: "OLD-PLAN", urgent: true };
  const references = { countdowns: [countdown], employees: [employee], divisions: [], panels: [], jobTypes: [] };
  const saved = buildJobPlanDraftRecord(draft, references);
  expect(buildCreateJobPlanRuntimePayload(draft, "USER-1", "command")).toMatchObject({ replacesPlanId: "OLD-PLAN" });
  expect(saved).toMatchObject({ replacesPlanId: "OLD-PLAN", targetHours: 2, coreId: "CORE-1" });
  const [row] = toJobPlanDraftDisplayRows([{ ...saved, planId: "DRAFT-NEW", status: "DRAFT", draftReplacesPlanId: saved.replacesPlanId } as never], [countdown], [employee]);
  const edited = createEditDraftFromRow(row!);
  expect(buildJobPlanDraftRecord(edited, references)).toMatchObject({ replacesPlanId: "OLD-PLAN", targetHours: 2 });
  const ordinary = buildJobPlanDraftRecord({ ...draft, replacesPlanId: undefined }, references);
  expect(ordinary).not.toHaveProperty("replacesPlanId");
});


test("daily clock window deducts only the intersecting break", () => {
 expect(jobPlanBreakMinutesForWindow("2026-12-10", "12:30", "14:00")).toBe(30);
 expect(jobPlanBreakMinutesForWindow("2026-12-10", "11:30", "12:15")).toBe(15);
});
test("saved daily finish includes the scheduled break while target remains work hours", () => {
 const record = buildJobPlanDraftRecord({...createJobPlanRuntimeDraft(countdown), taskDate:"2026-12-10", employeeId:employee.value, startTime:"08:00", durationText:"08:00"}, {countdowns:[countdown],employees:[employee],divisions:[],panels:[],jobTypes:[]});
 expect(record.targetHours).toBe(8);expect(record.finishTime).toBe("17:00");
});
