import { expect, test } from "bun:test";
import { MySqlDashboardRepository, buildDashboardQueryParams } from "@/repositories/dashboard/dashboard.repo";

test("vehicle KPI and progress queries exclude virtual units without filtering procurement data", async () => {
  const queries: string[] = [];
  const pool = { query: async (sql: string) => { queries.push(sql); return [[], []]; } };
  const repository = new MySqlDashboardRepository(pool as never, { CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse" } as never, {} as never, {} as never);
  const params = buildDashboardQueryParams({ employeeId: "SYN-KPI", scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } }, "2026-11-28");
  await repository.getKpis(params);
  await repository.listUnitProgress(params);
  expect(queries[0]).toContain("c.unit_type = 'PHYSICAL'");
  expect(queries[1]).not.toContain("unit_type");
  expect(queries[2]).toContain("c.unit_type = 'PHYSICAL'");
  expect(queries[2]).toContain("c.id = source.carId");
});
