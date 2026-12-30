import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import type { ApiEnv } from "@/config/env";
import { UnitsRepository } from "@/repositories/units/units.repo";

test("Part list and detail aggregate Countdown once, with recorded progress and actual hours", async () => {
  const { Database } = createRequire(import.meta.url)("bun:sqlite");
  const db = new Database(":memory:");
  db.run("CREATE TABLE sm_jobdesc_countdown(panel_id INTEGER, status TEXT, target_hours REAL, target_hours_initial REAL, remaining_hours REAL, actual_progress_percent REAL, total_actual_hours REAL)");
  db.run("INSERT INTO sm_jobdesc_countdown VALUES(7,'PROSES',8,8,1,50,4),(7,'PLAN',2,2,0,0,2)");
  let aggregates = 0;
  const pool = { query: async (sql: string) => {
    if (sql.includes("information_schema.columns")) return [[{ columnName: "parent_id" }, { columnName: "qty" }]];
    const aggregate = sql.match(/SELECT\s+panel_id,[\s\S]*?FROM sm_jobdesc_countdown\s+GROUP BY panel_id/);
    if (!aggregate) throw Error("Unexpected query");
    aggregates++;
    // SQLite names scalar LEAST/GREATEST as MIN/MAX; the aggregate expression stays unchanged.
    const hours = db.query(aggregate[0].replaceAll("LEAST(", "MIN(").replaceAll("GREATEST(", "MAX(")).get() as Record<string, unknown>;
    return [[{ ...hours, id: 7, carId: "CAR", section: "DEPAN", name: "PART", category: "INTERIOR", parentId: null, operationalStatus: "PROSES", isActive: 1 }]];
  } };
  const repository = new UnitsRepository(() => pool as never, { PURCHASE_DB_NAME: "purchase", WAREHOUSE_DB_NAME: "warehouse" } as ApiEnv);
  repository.findUnitSummary = async () => ({ unitId: "CAR" }) as never;
  const scope = { canViewAllUnits: true, canViewAssignedUnits: false, unitIds: [], divisionIds: [], managedDivisionIds: [] };
  try {
    const list = await repository.findUnitPanels({ unitId: "CAR", employeeId: "PIC", scope });
    expect(list?.tree[0]).toMatchObject({ totalHours: 10, totalActualHours: 6, remainingHours: 1, progressPercent: 40 });
    const row = await (repository as unknown as { findUnitPanelRow: (pool: unknown, unitId: string, id: number) => Promise<Record<string, unknown>> }).findUnitPanelRow(pool, "CAR", 7);
    expect(row).toMatchObject({ totalHours: 10, totalActualHours: 6, remainingHours: 1, progressPercent: 40 });
    expect(aggregates).toBe(2);
  } finally { db.close(); }
});
