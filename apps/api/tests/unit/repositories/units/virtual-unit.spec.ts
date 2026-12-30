import { expect, test } from "bun:test";
import { createUnitRequestSchema } from "@smsystem/contracts/unit";
import { reportQuerySchema } from "@smsystem/contracts/reports";
import { UnitsRepository } from "@/repositories/units/units.repo";
import { MySqlCalendarRepository } from "@/repositories/calendar/calendar.repo";
import { MySqlReportsRepository } from "@/repositories/reports/reports.repo";
import { sanitizeUnitGridQuery } from "@/services/units/query";

const env = { CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", CLIENT_DB_NAME: "sms_client" };
const scope = { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
const grid = { page: 1, limit: 20, search: "", sortBy: "unitName", sortDirection: "asc" as const, view: null, filters: [] };
const actor = { employeeId: "SYN-VIRTUAL", scope };

test("virtual unit creation persists its discriminator without a vehicle assignment", async () => {
  const mutations: Array<{ sql: string; values: unknown[] }> = [];
  const pool = {
    getConnection: async () => pool,
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    query: async (sql: string) => sql.includes("FROM cars WHERE") ? [[]] : [[{ unitId: "OFFICE", unitName: "Office", unitType: "VIRTUAL", vehicleYear: null }]],
    execute: async (sql: string, values: unknown[]) => { mutations.push({ sql, values }); return [{ affectedRows: 1 }]; },
  };
  const repository = new UnitsRepository(() => pool as never, env as never);
  const unit = await repository.createUnit({ actorId: actor.employeeId, input: createUnitRequestSchema.parse({ unitId: "OFFICE", unitName: "Office", unitType: "VIRTUAL" }) });
  const insert = mutations.find(mutation => mutation.sql.includes("INSERT INTO cars"))!;
  expect((insert.sql.match(/\?/gu) ?? []).length).toBe(insert.values.length);
  expect(insert.values.at(-1)).toBe("VIRTUAL");
  expect(unit.unitType).toBe("VIRTUAL");
  expect(mutations.some(mutation => mutation.sql.includes("car_project_assignment"))).toBe(false);
});

test("vehicle board defaults to physical while explicit virtual management and detail reads remain possible", async () => {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const pool = { query: async (sql: string, values: unknown[]) => { queries.push({ sql, values }); return [[]]; } };
  const repository = new UnitsRepository(() => pool as never, env as never);
  await repository.findUnitBoard({ ...actor, query: sanitizeUnitGridQuery(grid) });
  expect(queries.slice(0, 2).every(query => query.sql.includes("ub.unitType = 'PHYSICAL'"))).toBe(true);
  queries.length = 0;
  await repository.findUnitBoard({ ...actor, query: sanitizeUnitGridQuery({ ...grid, filters: [{ field: "unitType", operator: "eq", value: "VIRTUAL" }] }) });
  expect(queries.every(query => query.sql.includes("ub.unitType = ?") && query.values.includes("VIRTUAL"))).toBe(true);
  queries.length = 0;
  await repository.findUnitSummary({ ...actor, unitId: "OFFICE" });
  expect(queries[0]!.sql.includes("ub.unitType = 'PHYSICAL'")).toBe(false);
  queries.length = 0;
  await repository.findUnitClients({ ...actor, selected: "Synthetic customer" });
  expect(queries.every(query => query.sql.includes("ub.unitType = 'PHYSICAL'"))).toBe(true);
});

test("delivery risk, capacity and vehicle planning demand exclude virtual units", async () => {
  const queries: string[] = [];
  const pool = { query: async (sql: string) => { queries.push(sql); return [[]]; } };
  const repository = new MySqlCalendarRepository(() => pool as never, env as never, {} as never);
  await repository.getUnitCapacitySnapshot({ ...actor, carId: "OFFICE" });
  await repository.listDeliveryRiskRows(actor);
  await repository.listPlanningUnitsForRisk({ ...actor, weekStartDate: "2026-11-23", weekEndDate: "2026-11-29" });
  await repository.listPlanningDivisionDemand({ ...actor, weekStartDate: "2026-11-23", weekEndDate: "2026-11-29" });
  expect(queries.length).toBe(4);
  expect(queries.every(sql => sql.includes("c.unit_type = 'PHYSICAL'"))).toBe(true);
});

test("vehicle report data, totals and exports apply the same physical-unit predicate", async () => {
  const queries: string[] = [];
  const pool = { query: async (sql: string) => { queries.push(sql); return [[]]; } };
  const repository = new MySqlReportsRepository(pool as never, env as never);
  const query = reportQuerySchema.parse(grid);
  for (const type of ["delivery-accuracy", "division-kpi"] as const) {
    queries.length = 0;
    await repository.getReportData({ ...actor, type, query, exportAll: true });
    expect(queries.slice(0, 3).every(sql => sql.includes("c.unit_type = 'PHYSICAL'"))).toBe(true);
  }
});
