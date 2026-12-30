import { describe, expect, it } from "bun:test";
import { CountdownRepository } from "../../../../src/repositories/countdown/countdown.repo";
import { sanitizeCountdownGridQuery } from "@/services/countdown/query";

it("binds the selected origin to the download query alongside unit scope", async () => {
  let statement = ""; let bindings: unknown[] = [];
  const repository = new CountdownRepository(() => ({ query: async (sql: string, params: unknown[]) => {
    statement = sql; bindings = params; return [[]];
  } }) as never);
  await repository.findCountdownDownload({ employeeId: "QA", scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] }, query: { unitId: "U", taskCategory: "WO" } });
  expect(statement).toContain("cd.task_category = ?");
  expect(bindings).toEqual(["WO", "U"]);
});

describe("CountdownRepository detail documentation", () => {
  it("loads work photos in one scoped query and groups them by actual", async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params: unknown[]) => {
        statements.push({ sql, params });
        if (sql.includes("LIMIT 1")) {
          return [[{
            countdownId: "CD-1", carId: "UNIT-1", unitName: "Unit 1", customerName: null,
            divisionId: 7, divisionName: "Mekanik", panelId: 42, panelName: "TIMING COVER", componentName: "ENGINE",
            sectionName: "Mesin", taskCategory: "WO", prerequisiteCoreId: null, refWoId: null,
            note: null, temuanAwal: null, keterangan: null, jobTypeId: null, jobTypeName: null,
            targetHoursInitial: 8, timeExtensionHours: 0, targetHoursRevised: 8,
            totalActualHours: 2, remainingHours: 6, actualProgressPercent: 25, status: "PROSES",
            extensionRequestStatus: null, requestedExtensionHours: 0, requestedDeadline: null,
            revisionReason: null, countRevision: 0, startDate: null, deadlineDate: null,
            createdAt: null, updatedAt: null, isOverdue: 0,
          }]];
        }
        if (sql.includes("FROM sm_jobdesc_countdown_detail")) {
          return [[{
            detailId: "DETAIL-1", actualId: "ACTUAL-1", entryType: "ACTUAL",
            employeeId: "EMP-1", employeeName: "Teknisi", employeeRole: "PIC",
            workDate: "2026-08-10", startTime: "08:00", finishTime: "10:00",
            billedHours: null, rawDurationHours: 1.5, progressPercent: 25, taskStatus: "PROSES",
            dailyNotes: "Membersihkan dudukan kondensor.",
          }]];
        }
        if (sql.includes("FROM sm_jobdesc_countdown_revisions cr")) return [[]];
        return [[{
          actualId: "ACTUAL-1", photoId: "PHOTO-1", type: "AFTER", url: "/work/after.jpg",
          caption: "Hasil", uploader: "Teknisi", time: "2026-08-10 10:00:00",
        }]];
      },
    };
    const repository = new CountdownRepository(() => pool as never);

    const result = await repository.findCountdownDetail({
      employeeId: "EMP-1",
      scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
      countdownId: "CD-1",
    });

    expect(result?.componentName).toBe("ENGINE");
    expect(statements[0]?.sql).toContain("mp.component_name");
    expect(result?.details[0]?.actualId).toBe("ACTUAL-1");
    expect(result?.details[0]?.dailyNotes).toBe("Membersihkan dudukan kondensor.");
    expect(result?.details[0]?.billedHours).toBe(null);
    expect(result?.details[0]?.rawDurationHours).toBe(1.5);
    expect(result?.details[0]?.photos).toEqual([{
      photoId: "PHOTO-1", type: "AFTER", url: "/work/after.jpg",
      caption: "Hasil", uploader: "Teknisi", time: "2026-08-10 10:00:00",
    }]);
    expect(statements.length).toBe(5);
    expect(statements[1]?.sql).toContain("actual.daily_notes");
    expect(statements[1]?.sql).toContain("COALESCE(actual.duration_hours, detail.raw_duration_hours) AS rawDurationHours");
    expect(statements[2]?.sql).toContain("sm_work_photos_temp");
    expect(statements[2]?.sql).toContain("sm_work_ledger_photos");
    expect(statements[2]?.params).toEqual(["CD-1", "CD-1"]);
  });
});

describe("CountdownRepository revision decision", () => {
  it("queues monitoring extension while time remains without changing the target", async () => {
    const statements: Array<{sql: string; params: unknown[]}> = [];
    const connection = {
      beginTransaction: async () => undefined, commit: async () => undefined,
      rollback: async () => undefined, release: () => undefined,
      query: async (sql: string) => {
        if (sql.includes("SELECT id FROM sm_jobdesc_plan")) return [[{id: "PLAN-1"}]];
        return [[{countdownId: "CD-1", carId: "UNIT-1", divisionId: 12,
          status: "PROSES", extensionRequestStatus: null, targetHours: 8,
          targetHoursInitial: 8, totalActualHours: 1, remainingHours: 7}]];
      },
      execute: async (sql: string, params: unknown[] = []) => {
        statements.push({sql, params}); return [{}];
      },
    };
    const repository = new CountdownRepository(() => ({getConnection: async () => connection}) as never);
    const result = await repository.requestCountdownRevision({
      employeeId: "KD-1",
      scope: {canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: []},
      countdownId: "CD-1", input: {requestedHours: 2, requestedDeadline: "2026-12-20",
        reason: "Tambahan lingkup pekerjaan", sourceType: "MONITORING", referenceId: "PLAN-1"},
    });
    expect(result.status).toBe("REQUESTED");
    expect(statements.some(({sql}) => sql.includes("INSERT INTO sm_jobdesc_countdown_revisions"))).toBe(true);
    expect(statements.some(({sql}) => /UPDATE\s+sm_jobdesc_countdown\s/iu.test(sql))).toBe(false);
  });

  it("allows a child team to request revision on its centralized parent countdown", async () => {
    const statements: string[] = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      query: async (sql: string) => {
        statements.push(sql);
        if (sql.includes("FROM sm_divisi")) return [[{ id: "11" }]];
        return [[{
          countdownId: "CD-1", carId: "UNIT-1", divisionId: 7, status: "PROSES",
          extensionRequestStatus: null, timeExtensionHours: 0, targetHoursInitial: 8,
        }]];
      },
      execute: async () => [{}],
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);

    const result = await repository.requestCountdownRevision({
      employeeId: "KD-1",
      scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [11], managedDivisionIds: [], unitIds: [] },
      countdownId: "CD-1",
      input: { requestedHours: 2, requestedDeadline: "2026-08-20", reason: "Tambahan" },
    });

    expect(result.status).toBe("REQUESTED");
    expect(statements.some((sql) => sql.includes("parent_id = ?"))).toBe(true);
  });

  it("expands both unit budgets and applies an MO-approved revision atomically", async () => {
    const statements: Array<{ sql: string; params?: unknown[] }> = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      query: async (sql: string) => {
        statements.push({ sql });
        return [[{
          countdownId: "CD-1",
          carId: "UNIT-1",
          divisionId: 7,
          status: "PROSES",
          extensionRequestStatus: "MO_REVIEW",
          timeExtensionHours: 1,
          targetHoursInitial: 8,
          targetHoursRevised: 9,
          targetHours: 9,
          deadlineDate: "2026-08-18",
          picPlan: "PIC-1",
          requiredGrade: "SENIOR",
          revisionReason: "ADDITIONAL_DAMAGE",
        }]];
      },
      execute: async (sql: string, params?: unknown[]) => {
        statements.push({ sql, params });
        return [{ affectedRows: sql.includes("UPDATE sm_unit_budgets") ? 1 : 0 }];
      },
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);

    const result = await repository.decideCountdownRevision({
      employeeId: "MO-1",
      scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
      countdownId: "CD-1",
      isMo: true,
      input: { isApproved: true, approvedHours: 2, approvedDeadline: "2026-08-20" },
    });

    expect(result.status).toBe("APPROVED");
    expect(statements.some(({ sql }) => sql.includes("pm_allocated_hours = pm_allocated_hours + ?"))).toBe(true);
    expect(statements.some(({ sql }) => sql.includes("target_hours = ?"))).toBe(true);
    expect(statements.some(({ sql }) => sql.includes("approval_status"))).toBe(true);
    const auditInsert = statements.find(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_countdown_revisions"));
    expect(auditInsert?.sql).toContain("old_target_hours");
    expect(auditInsert?.params).toEqual([
      "CD-1", "EXTENSION", "ADDITIONAL_DAMAGE",
      9, 11, 2,
      "2026-08-18", "2026-08-20",
      "PIC-1", "PIC-1",
      "SENIOR", "SENIOR",
      "MO_APPROVAL", "CD-1", "ADDITIONAL_DAMAGE", "MO-1", "APPROVED",
    ]);
    expect(statements.some(({ sql }) => sql.includes("UPDATE sm_jobdesc_countdown_revisions"))).toBe(false);
    expect(statements.some(({ sql }) => sql.includes("DELETE FROM sm_jobdesc_countdown_revisions"))).toBe(false);
  });

  it("rolls back the approved revision when audit insert fails", async () => {
    let rollbackCalled = false;
    let commitCalled = false;
    const statements: string[] = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => { commitCalled = true; },
      rollback: async () => { rollbackCalled = true; },
      release: () => undefined,
      query: async () => [[{
        countdownId: "CD-1",
        carId: "UNIT-1",
        divisionId: 7,
        status: "PROSES",
        extensionRequestStatus: "MO_REVIEW",
        timeExtensionHours: 0,
        targetHoursInitial: 20,
        targetHoursRevised: 20,
        targetHours: 20,
        deadlineDate: "2026-08-18",
        revisionReason: "INPUT_ERROR",
      }]],
      execute: async (sql: string) => {
        statements.push(sql);
        if (sql.includes("INSERT INTO sm_jobdesc_countdown_revisions")) {
          throw new Error("AUDIT_INSERT_FAILED");
        }
        return [{ affectedRows: sql.includes("UPDATE sm_unit_budgets") ? 1 : 0 }];
      },
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);

    let message = "";
    try {
      await repository.decideCountdownRevision({
        employeeId: "MO-1",
        scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
        countdownId: "CD-1",
        isMo: true,
        input: { isApproved: true, approvedHours: -180, approvedDeadline: "2026-08-20" },
      });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toBe("AUDIT_INSERT_FAILED");
    expect(rollbackCalled).toBe(true);
    expect(commitCalled).toBe(false);
    expect(statements.some((sql) => sql.includes("target_hours = ?"))).toBe(true);
    expect(statements.some((sql) => sql.includes("approval_status"))).toBe(true);
    expect(statements.some((sql) => sql.includes("INSERT INTO sm_jobdesc_countdown_revisions"))).toBe(true);
  });

  it("forwards a KP approval to MO_REVIEW when the revised total exceeds budget", async () => {
    const statements: string[] = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      query: async (sql: string) => {
        statements.push(sql);
        if (sql.includes("pm_allocated_hours AS allocatedHours")) return [[{ allocatedHours: 10 }]];
        if (sql.includes("SUM(target_hours)")) return [[{ totalUsed: 5 }]];
        return [[{
          countdownId: "CD-1", carId: "UNIT-1", divisionId: 7, status: "PROSES",
          extensionRequestStatus: "REQUESTED", timeExtensionHours: 0, targetHoursInitial: 8,
        }]];
      },
      execute: async (sql: string) => { statements.push(sql); return [{}]; },
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);

    const result = await repository.decideCountdownRevision({
      employeeId: "KP-1",
      scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [7], managedDivisionIds: [7], unitIds: [] },
      countdownId: "CD-1",
      isMo: false,
      input: { isApproved: true, approvedHours: 2, approvedDeadline: "2026-08-20" },
    });

    expect(result.status).toBe("MO_REVIEW");
    expect(statements.some((sql) => sql.includes("LIMIT 1 FOR UPDATE"))).toBe(true);
    expect(statements.some((sql) => sql.includes("UPDATE sm_jobdesc_countdown_revisions"))).toBe(false);
    expect(statements.some((sql) => sql.includes("INSERT INTO sm_jobdesc_countdown_revisions"))).toBe(true);
  });

  it("forwards KP approval to MO when the unit budget row is missing", async () => {
    const statements: string[] = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      query: async (sql: string) => {
        statements.push(sql);
        if (sql.includes("pm_allocated_hours AS allocatedHours")) return [[]];
        if (sql.includes("SUM(target_hours)")) return [[{ totalUsed: 0 }]];
        return [[{
          countdownId: "CD-1", carId: "UNIT-1", divisionId: 7, status: "PROSES",
          extensionRequestStatus: "REQUESTED", timeExtensionHours: 0, targetHoursInitial: 8,
        }]];
      },
      execute: async (sql: string) => { statements.push(sql); return [{}]; },
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);

    const result = await repository.decideCountdownRevision({
      employeeId: "KP-1",
      scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
      countdownId: "CD-1",
      isMo: false,
      input: { isApproved: true, approvedHours: 2, approvedDeadline: "2026-08-20" },
    });

    expect(result.status).toBe("MO_REVIEW");
    expect(statements.some((sql) => sql.includes("UPDATE sm_jobdesc_countdown_revisions"))).toBe(false);
    expect(statements.some((sql) => sql.includes("INSERT INTO sm_jobdesc_countdown_revisions"))).toBe(true);
  });

  it("does not approve an MO revision when its unit budget row is missing", async () => {
    let rollbackCalled = false;
    const statements: string[] = [];
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => { rollbackCalled = true; },
      release: () => undefined,
      query: async () => [[{
        countdownId: "CD-1", carId: "UNIT-1", divisionId: 7, status: "PROSES",
        extensionRequestStatus: "MO_REVIEW", timeExtensionHours: 0, targetHoursInitial: 8,
      }]],
      execute: async (sql: string) => {
        statements.push(sql);
        return [{ affectedRows: 0 }];
      },
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);

    let message = "";
    try {
      await repository.decideCountdownRevision({
        employeeId: "MO-1",
        scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
        countdownId: "CD-1",
        isMo: true,
        input: { isApproved: true, approvedHours: 2, approvedDeadline: "2026-08-20" },
      });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toBe("COUNTDOWN_UNIT_BUDGET_NOT_FOUND");
    expect(rollbackCalled).toBe(true);
    expect(statements.some((sql) => sql.includes("approval_status"))).toBe(false);
  });

  it("blocks a new request while MO review is pending", async () => {
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      query: async () => [[{
        countdownId: "CD-1", carId: "UNIT-1", divisionId: 7, status: "PROSES",
        extensionRequestStatus: "MO_REVIEW", timeExtensionHours: 0, targetHoursInitial: 8,
      }]],
      execute: async () => [{}],
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);
    let message = "";
    try {
      await repository.requestCountdownRevision({
        employeeId: "KD-1",
        scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
        countdownId: "CD-1",
        input: { requestedHours: 2, requestedDeadline: "2026-08-20", reason: "Tambahan" },
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("COUNTDOWN_REVISION_ALREADY_REQUESTED");
  });

  it("allows a reviewer within division scope without requiring the assigned KP identity", async () => {
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      query: async (sql: string) => sql.includes("FROM car_project_assignment")
        ? [[]]
        : [[{
            countdownId: "CD-1", carId: "UNIT-1", divisionId: 7, status: "PROSES",
            extensionRequestStatus: "REQUESTED", timeExtensionHours: 0, targetHoursInitial: 8,
          }]],
      execute: async () => [{}],
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);
    let message = "";
    try {
      await repository.decideCountdownRevision({
        employeeId: "KP-OTHER",
        scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [7], managedDivisionIds: [7], unitIds: [] },
        countdownId: "CD-1",
        isMo: false,
        input: { isApproved: false, approvedHours: 0, approvedDeadline: "2026-08-20" },
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("");
  });
});

describe("CountdownRepository update mapping", () => {
  it("writes every clearable column and stores note on the keterangan column", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const detailRow = {
      countdownId: "CD-1", carId: "UNIT-1", unitName: "Unit 1", customerName: null,
      divisionId: 10, divisionName: "Body Work", panelId: 457, panelName: "Panel A",
      sectionName: "BODY WORK", taskCategory: "MAIN", prerequisiteCoreId: null, refWoId: null,
      picPlan: null, requiredGrade: null, kpName: null, kdName: null, picName: null,
      note: null, temuanAwal: null, keterangan: null, jobTypeId: null, jobTypeName: "Fitting",
      targetHoursInitial: 8, timeExtensionHours: 0, targetHoursRevised: 8,
      totalActualHours: 0, remainingHours: 8, actualProgressPercent: 0, status: "PLAN",
      extensionRequestStatus: null, requestedExtensionHours: 0, requestedDeadline: null,
      revisionReason: null, countRevision: 0, startDate: null, deadlineDate: "2026-09-30",
      createdAt: null, updatedAt: null, isOverdue: 0,
    };
    const queryRows = async (sql: string) => {
      if (sql.includes("FOR UPDATE")) {
        return [[{
          targetHours: 6,
          targetHoursInitial: 8,
          deadlineDate: "2026-09-30",
          picPlan: null,
          requiredGrade: null,
        }]];
      }
      if (sql.includes("FROM cars")) return [[{ id: "UNIT-1" }]];
      if (sql.includes("COALESCE(parent_id, id)")) return [[{ workDivisionId: 10 }]];
      if (sql.includes("FROM sm_jobdesc_countdown_detail")) return [[]];
      if (sql.includes("sm_work_photos_temp")) return [[]];
      if (sql.includes("AS revisionId")) return [[]];
      return [[detailRow]];
    };
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined,
      query: queryRows,
      execute: async (sql: string, params: unknown[]) => {
        executed.push({ sql, params });
        return [{}];
      },
    };
    const repository = new CountdownRepository(() => ({
      query: queryRows,
      getConnection: async () => connection,
    }) as never);

    await repository.updateCountdown(
      {
        employeeId: "EMP-1",
        scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
      },
      "CD-1",
      {
        carId: "UNIT-1",
        divisionId: 10,
        sectionName: "BODY WORK",
        taskCategory: "MAIN",
        targetHoursInitial: 8,
        deadlineDate: "2026-09-30",
        status: "PLAN",
        panelId: 457,
        jobTypeId: null,
        startDate: null,
        prerequisiteCoreId: null,
        refWoId: null,
        picPlan: null,
        requiredGrade: null,
        temuanAwal: null,
        note: "catatan dari form",
      },
    );

    const update = executed[0];
    if (!update) throw new Error("UPDATE statement was not executed");
    for (const column of [
      "panel_id",
      "job_type_id",
      "start_date",
      "prerequisite_core_id",
      "ref_taks_id",
      "pic_plan",
      "required_grade",
      "temuan_awal",
      "keterangan",
    ]) {
      expect(update.sql).toContain(`${column} = ?`);
    }
    const assignments = [...update.sql.matchAll(/(\w+) = \?/gu)].map(match => match[1]);
    const bound = Object.fromEntries(assignments.map((column, index) => [column, update.params[index]]));
    expect(bound).toMatchObject({ finding_id: null, work_description: null, panel_id: 457,
      temuan_awal: null, keterangan: "catatan dari form", id: "CD-1", target_hours_initial: 8, target_hours: 6, remaining_hours: 6 });

  });

  it("requires the revision workflow to change the initial target", async () => {
    let writes = 0;
    const connection = {
      beginTransaction: async () => undefined, commit: async () => undefined,
      rollback: async () => undefined, release: () => undefined,
      query: async (sql: string) => {
        if (sql.includes("FOR UPDATE")) return [[{ targetHours: 6, targetHoursInitial: 8 }]];
        if (sql.includes("FROM cars")) return [[{ id: "UNIT-1" }]];
        if (sql.includes("COALESCE(parent_id, id)")) return [[{ workDivisionId: 10 }]];
        return [[{ countdownId: "CD-1", carId: "UNIT-1", divisionId: 10 }]];
      },
      execute: async () => { writes++; return [{}]; },
    };
    const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);
    let message = "";
    try {
      await repository.updateCountdown({ employeeId: "EMP-1", scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } }, "CD-1", {
        carId: "UNIT-1", divisionId: 10, sectionName: "Fitting", taskCategory: "MAIN", targetHoursInitial: 9, deadlineDate: "2026-12-20",
      } as never);
    } catch (error) { message = (error as Error).message; }
    expect(message).toBe("COUNTDOWN_REVISION_REQUIRED");
    expect(writes).toBe(0);
  });

});

describe("CountdownRepository board filters", () => {
  it("treats percent and underscore as literal text in column filters", async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const repository = new CountdownRepository(() => ({ query: async (sql: string, params: unknown[]) => {
      statements.push({ sql, params }); return statements.length === 1 ? [[{ total: 0 }]] : [[]];
    } }) as never);
    await repository.findCountdownBoard({ employeeId: "EMP-1", scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] }, query: {
      page: 1, limit: 25, search: "", sortBy: "updatedAt", sortDirection: "desc", view: null,
      filters: [{ field: "panelName", operator: "contains", value: "PANEL_A%!" }],
    } });
    expect(statements[0]?.sql).toContain("COALESCE(mp.panel_name, mp.name_part, '') LIKE ? ESCAPE '!'");
    expect(statements[0]?.params).toEqual(["%PANEL!_A!%!!%"]);
    expect(statements[1]?.params).toEqual(["%PANEL!_A!%!!%", 25, 0]);
  });

  it("supports lazy column filters and sorts with a stable row tiebreaker", async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const repository = new CountdownRepository(() => ({ query: async (sql: string, params: unknown[]) => {
      statements.push({ sql, params }); return statements.length === 1 ? [[{ total: 0 }]] : [[]];
    } }) as never);
    const query = sanitizeCountdownGridQuery({ page: 2, limit: 100, search: "", sortBy: "componentName", sortDirection: "asc", view: null, filters: [
      { field: "unitId", operator: "eq", value: "UNIT-1" },
      { field: "componentName", operator: "contains", value: "ENGINE" },
      { field: "panelName", operator: "contains", value: "COVER" },
      { field: "divisionName", operator: "contains", value: "MECH" },
      { field: "jobTypeName", operator: "contains", value: "PERBAIKAN" },
      { field: "picName", operator: "contains", value: "BUDI" },
      { field: "startDate", operator: "contains", value: "2026-11" },
      { field: "status", operator: "contains", value: "QC_READY" },
      { field: "targetHoursRevised", operator: "eq", value: "01:30" },
    ] });
    expect(query.filters.length).toBe(9);
    expect(query.sortBy).toBe("componentName");
    await repository.findCountdownBoard({ employeeId: "KD-1", scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [7], managedDivisionIds: [], unitIds: [] }, query });
    const sql = statements[1]!.sql;
    for (const field of ["mp.component_name", "mp.panel_name", "sd.name", "mjt.job_name", "pic.full_name", "cd.start_date"]) expect(sql).toContain(field);
    expect(sql).toContain("ORDER BY componentName ASC, c.unit_name ASC, cd.updated_at DESC, cd.id ASC");
    expect(statements[1]?.params.slice(-10)).toEqual(["%ENGINE%", "%COVER%", "%MECH%", "%PERBAIKAN%", "%BUDI%", "%2026-11%", "%QC READY%", 90, "UNIT-1", 100, 100].slice(-10));
    expect(statements[1]?.params.slice(0, -2)).toEqual(statements[0]?.params);
    expect(sql).toContain("cd.division_id IN (?)");
  });

  it("returns the master panel component on board rows", async () => {
    const statements: string[] = [];
    const repository = new CountdownRepository(() => ({
      query: async (sql: string) => {
        statements.push(sql);
        return statements.length === 1 ? [[{ total: 1 }]] : [[{ countdownId: "CD-1", componentName: "ENGINE" }]];
      },
    }) as never);
    const result = await repository.findCountdownBoard({
      employeeId: "EMP-1",
      scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
      query: { page: 1, limit: 25, search: "", sortBy: "updatedAt", sortDirection: "desc", view: null, filters: [] },
    });
    expect(result.rows[0]?.componentName).toBe("ENGINE");
    expect(statements[1]).toContain("mp.component_name");
  });

  it("maps smart view filters, search, and multi unit scope into SQL", async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params: unknown[]) => {
        statements.push({ sql, params });
        return sql.includes("COUNT(*)") ? [[{ total: 0 }]] : [[]];
      },
    };
    const repository = new CountdownRepository(() => pool as never);

    await repository.findCountdownBoard({
      employeeId: "EMP-1",
      scope: {
        canViewAllUnits: true,
        canViewAssignedUnits: false,
        divisionIds: [],
        managedDivisionIds: [],
        unitIds: [],
      },
      query: {
        page: 1,
        limit: 25,
        search: "asep",
        sortBy: "updatedAt",
        sortDirection: "desc",
        view: null,
        filters: [
          { field: "picPlan", operator: "eq", value: "SM-09.001" },
          { field: "requiredGrade", operator: "eq", value: "TK. II" },
          { field: "deadlineDate", operator: "gte", value: "2026-09-01" },
          { field: "deadlineDate", operator: "lte", value: "2026-09-30" },
          { field: "actualProgressPercent", operator: "gt", value: "0" },
          { field: "actualProgressPercent", operator: "lt", value: "100" },
          { field: "unitId", operator: "eq", value: "UNIT-1" },
          { field: "unitId", operator: "eq", value: "UNIT-2" },
          { field: "divisionId", operator: "eq", value: "10" },
          { field: "divisionId", operator: "eq", value: "11" },
        ],
      },
    });

    const boardQuery = statements[1];
    if (!boardQuery) throw new Error("board query was not executed");

    expect(boardQuery.sql).toContain("COALESCE(pic.full_name, cd.pic_plan, '') LIKE ?");
    expect(boardQuery.sql).toContain("COALESCE(mp.component_name, '') LIKE ?");
    expect(boardQuery.sql).toContain("COALESCE(sd.name, '') LIKE ?");
    expect(boardQuery.sql).toContain("COALESCE(cd.required_grade, '') LIKE ?");
    expect(boardQuery.sql).toContain("DATE_FORMAT(cd.start_date, '%Y-%m-%d') LIKE ?");
    expect(boardQuery.sql).toContain("DATE_FORMAT(cd.deadline_date, '%Y-%m-%d') LIKE ?");
    expect(boardQuery.sql).toContain("cd.pic_plan = ?");
    expect(boardQuery.sql).toContain("cd.required_grade = ?");
    expect(boardQuery.sql).toContain("cd.deadline_date >= ?");
    expect(boardQuery.sql).toContain("cd.deadline_date <= ?");
    expect(boardQuery.sql).toContain("COALESCE(cd.actual_progress_percent, 0) > ?");
    expect(boardQuery.sql).toContain("COALESCE(cd.actual_progress_percent, 0) < ?");
    expect(boardQuery.sql).toContain("cd.car_id IN (?, ?)");
    expect(boardQuery.sql).toContain("selected_division.parent_id = cd.division_id");

    expect(boardQuery.sql.includes("c.unit_name LIKE ?")).toBe(false);
    expect(boardQuery.sql.includes("cd.car_id LIKE ?")).toBe(false);
    expect(boardQuery.params.slice(0, 21)).toEqual(Array(21).fill("%asep%"));
    expect(boardQuery.params.slice(21)).toEqual([
      "SM-09.001", "TK. II", "2026-09-01", "2026-09-30", 0, 100,
      "UNIT-1", "UNIT-2", "10", "10", "11", "11", 25, 0,
    ]);
    expect(statements[0]?.params).toEqual(boardQuery.params.slice(0, -2));
  });

  it("applies a global search before pagination and retains the employee scope", async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const repository = new CountdownRepository(() => ({
      query: async (sql: string, params: unknown[]) => {
        statements.push({ sql, params });
        return statements.length === 1 ? [[{ total: 0 }]] : [[]];
      },
    }) as never);
    await repository.findCountdownBoard({
      employeeId: "KD-1",
      scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [7], managedDivisionIds: [], unitIds: [] },
      query: { page: 3, limit: 25, search: "ENGINE", sortBy: "updatedAt", sortDirection: "desc", view: null, filters: [] },
    });
    const [count, board] = statements;
    expect(count?.sql).toContain("cd.division_id IN (?)");
    expect(count?.sql).toContain("COALESCE(mp.component_name, '') LIKE ?");
    expect(count?.sql.includes("LIMIT ? OFFSET ?")).toBe(false);
    expect(board?.sql).toContain("LIMIT ? OFFSET ?");
    expect(board?.params.slice(0, -2)).toEqual(count?.params);
    expect(board?.params.slice(-2)).toEqual([25, 50]);
    expect(count?.params).toContain(7);
    expect(count?.params.filter((value) => value === "%ENGINE%").length).toBe(23);
    expect(count?.sql).toContain("c.unit_name LIKE ?");
    expect(count?.sql).toContain("cd.car_id LIKE ?");
  });

  it("matches displayed HH:MM durations using rounded minutes without a daily-hour cap", async () => {
    for (const [search, minutes] of [["01:30", 90], ["100:05", 6005], ["00:00", 0], ["01:60", null]] as const) {
      const statements: Array<{ sql: string; params: unknown[] }> = [];
      const repository = new CountdownRepository(() => ({
        query: async (sql: string, params: unknown[]) => {
          statements.push({ sql, params });
          return statements.length === 1 ? [[{ total: 0 }]] : [[]];
        },
      }) as never);
      await repository.findCountdownBoard({
        employeeId: "EMP-1",
        scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
        query: { page: 1, limit: 25, search, sortBy: "updatedAt", sortDirection: "desc", view: null, filters: [] },
      });
      const count = statements[0]!;
      expect(count.params.slice(0, 23)).toEqual(Array(23).fill(`%${search}%`));
      expect(count.params.slice(23)).toEqual(minutes === null ? [] : [minutes, minutes, minutes]);
      expect(count.sql.includes("ROUND(ROUND(COALESCE(cd.target_hours, cd.target_hours_initial, 0), 2) * 60) = ?")).toBe(minutes !== null);
      expect(statements[1]?.params.slice(0, -2)).toEqual(count.params);
    }
  });
});
