import { describe, expect, it } from "bun:test";
import assert from "node:assert/strict";
import { MySqlWoRepository } from "../../../../src/repositories/wo/wo.repo";
import { permissionCodes } from "@smsystem/permissions";

const scope = {
  canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [],
};

function fixture(options: { existingCountdown?: boolean; missingPanel?: boolean; budgets?: number; failBudget?: boolean } = {}) {
  const writes: { sql: string; values: unknown[] }[] = [];
  const events: string[] = [];
  const row = { woId: "WO-1", status: "PENDING_PM_APPROVAL", carId: "UNIT-1", toDivisionId: 2,
    fromDivisionId: 1, masterPanelId: 42, panelName: "Panel", estimatedHours: 3.25, woNumber: "WO/001/11/2026",
    requestDate: "2026-11-27", issueNote: null, jobDetail: "Repair", picId: "MECH-1" };
  const connection = {
    beginTransaction: async () => { events.push("begin"); },
    commit: async () => { events.push("commit"); },
    rollback: async () => { events.push("rollback"); }, release: () => { events.push("release"); },
    query: async (sql: string, values: unknown[] = []) => {
      events.push(sql);
      if (sql.includes("AS woId")) return [[row]];
      if (sql.includes("FROM sm_employee")) return [[{ employee_id: "MECH-1" }]];
      if (sql.includes("FROM cars")) return [[{ id: "UNIT-1" }]];
      if (sql.includes("SELECT id FROM sm_jobdesc_wo")) return [[{ id: "WO-1" }]];
      if (sql.includes("SELECT id AS coreId")) return [options.existingCountdown ? [{ coreId: "CD-OLD" }] : []];
      if (sql.includes("FROM master_panels")) {
        expect(values).toEqual([42, "UNIT-1"]);
        return [options.missingPanel ? [] : [{ id: 42 }]];
      }
      if (sql.includes("FROM sm_unit_budgets")) return [Array.from({ length: options.budgets ?? 1 }, (_, i) => ({ id: `BUDGET-${i}` }))];
      return [[]];
    },
    execute: async (sql: string, values: unknown[]) => {
      writes.push({ sql, values });
      if (options.failBudget && sql.includes("sm_unit_budgets")) throw new Error("BUDGET_WRITE_FAILED");
      return [{ affectedRows: 1 }];
    },
  };
  const repository = new MySqlWoRepository(() => ({ getConnection: async () => connection }) as never);
  const approve = (permissions: string[] = [permissionCodes.woApprovePm]) => repository.applyFinalApproval(
    connection as never, "WO-1", "APPROVED",
    { employeeId: "PM-1", permissions, scope } as never,
    { picId: "MECH-1", estimatedHours: "3.250000" },
  );
  return { writes, events, approve };
}

describe("WO final side effects", () => {
  it("locks WO and unit, resolves the operational panel ID and updates budget with the new Countdown", async () => {
    const f = fixture();
    const result = await f.approve();
    expect(result?.status).toBe("APPROVED");
    expect(f.events.some(e => e.includes("FROM cars") && e.includes("FOR UPDATE"))).toBe(true);
    expect(f.events.some(e => e.includes("WHERE name ="))).toBe(false);
    expect(f.writes.find(w => w.sql.includes("INSERT INTO sm_jobdesc_countdown"))?.values[4]).toBe(42);
    expect(f.writes.find(w => w.sql.includes("UPDATE sm_unit_budgets"))?.values).toEqual(["3.250000", "BUDGET-0"]);
    expect(f.events.includes("commit")).toBe(false);
    expect(f.events.includes("rollback")).toBe(false);
  });

  it("does not increment the budget when a Countdown is already linked", async () => {
    const f = fixture({ existingCountdown: true });
    expect(await f.approve()).toEqual({ status: "APPROVED", linkedCountdownId: "CD-OLD" });
    expect(f.writes.some(w => w.sql.includes("sm_unit_budgets"))).toBe(false);
    expect(f.writes.some(w => w.sql.includes("INSERT INTO sm_jobdesc_countdown"))).toBe(false);
  });

  it("creates missing budget in the same transaction", async () => {
    const f = fixture({ budgets: 0 });
    await f.approve();
    expect(f.writes.find(w => w.sql.includes("INSERT INTO sm_unit_budgets"))?.values.slice(1)).toEqual(["UNIT-1", 2, "3.250000"]);
  });

  it("propagates a budget failure to the outer atomic transaction owner", async () => {
    const f = fixture({ failBudget: true });
    await assert.rejects(f.approve(), /BUDGET_WRITE_FAILED/u);
    expect(f.events.includes("commit")).toBe(false);
    expect(f.events.includes("rollback")).toBe(false);
    expect(f.events.includes("release")).toBe(false);
  });

  it("blocks ambiguous budget rows and invalid cross-unit panel before final approval", async () => {
    for (const options of [{ budgets: 2 }, { missingPanel: true }]) {
      const f = fixture(options);
      await assert.rejects(f.approve(), new RegExp(options.missingPanel ? "WO_MASTER_PANEL_NOT_FOUND" : "WO_BUDGET_AMBIGUOUS"));
      expect(f.events.includes("commit")).toBe(false);
      expect(f.writes.some(w => w.sql.includes("status = 'APPROVED'"))).toBe(false);
    }
  });

  it("denies final side effects to a caller without final-stage permission", async () => {
    const f = fixture();
    await assert.rejects(f.approve(["WO_APPROVE"]), /WO_APPROVAL_FORBIDDEN/u);
    expect(f.writes).toEqual([]);
    expect(f.events.includes("commit")).toBe(false);
  });
});
