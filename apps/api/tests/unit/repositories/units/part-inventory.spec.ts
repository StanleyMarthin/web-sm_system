import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { findPartInventory } from "../../../../src/repositories/units/part-inventory";
import { DefaultUnitsService } from "../../../../src/services/units/units.service";
import { permissionCodes } from "@smsystem/permissions";

const params = { unitId: "UNIT-1", panelId: 42, canViewInventory: true };
test("part detail forwards existing warehouse or inventory read access while preserving unit and employee scope", async () => {
  for (const [permissions, allowed] of [[[], false], [[permissionCodes.unitCatalogSurvey], false], [[permissionCodes.warehouseView], true], [[permissionCodes.inventoryView], true]] as const) {
    let received: Record<string, unknown> = {};
    const service = new DefaultUnitsService({ findUnitPanelDetail: async (input: Record<string, unknown>) => { received = input; return null; } } as never, {} as never);
    const scope = { canViewAllUnits: false, unitIds: ["UNIT-1"] };
    await service.getUnitPanelDetail({ user: { employeeId: "EMP-1", permissions, scope } } as never, "UNIT-1", 42);
    expect(received).toMatchObject({ unitId: "UNIT-1", panelId: 42, employeeId: "EMP-1", scope, canViewInventory: allowed });
  }
});
test("part inventory requires the existing warehouse read permission before any query", async () => {
  expect(await findPartInventory({ query: () => { throw Error("must not read"); } } as never, "warehouse", { ...params, canViewInventory: false })).toEqual({});
});
test("part inventory keeps quantity precision and reads explicit part identity, allocation periods and posted movements", async () => {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const pool = { query: async (sql: string, values: unknown[]) => {
    statements.push({ sql, values });
    return [statements.length === 1 ? [{ id: "balance", quantity: "0.000001", uom: "PCS", location: "Gudang a", custodian: "Pemegang", condition: "BEKAS" }] : [{ id: "item", type: "REVERSAL", occurredAt: "2026-12-22 10:00:00", recordedAt: "2026-12-22 10:30:00", quantity: "0.000001", uom: "PCS", actor: "Petugas", fromLocation: null, toLocation: "Gudang a", fromCustodian: "Teknisi", toCustodian: null, reversalOf: "original" }]];
  } };
  const result = await findPartInventory(pool as never, "warehouse", params);
  expect(result.inventory?.positions[0]).toMatchObject({ quantity: "0.000001", custodian: "PEMEGANG", location: "GUDANG A" });
  expect(result.inventory?.history[0]).toMatchObject({ quantity: "0.000001", fromLocation: null, toCustodian: null, reversalOf: "original", occurredAt: "2026-12-22 10:00:00", recordedAt: "2026-12-22 10:30:00" });
  expect(statements[0]?.values).toEqual(["UNIT-1", 42, "UNIT-1", 42, "UNIT-1"]);
  expect(statements[1]?.values).toEqual(["UNIT-1", 42, "UNIT-1", 42, 42, "UNIT-1"]);
  expect(statements[0]?.sql).toContain("a.ended_at IS NULL");
  expect(statements[0]?.sql).toContain("COALESCE(physical.current_car_id,sc.car_id)=?");
  expect(statements[1]?.sql).toContain("h.movement_status='POSTED'");
  expect(statements[1]?.sql).toContain("h.posted_at>=a.started_at");
  expect(statements[1]?.sql).toContain("h.posted_at<=a.ended_at");
  expect(statements[1]?.sql.includes("item_name=")).toBe(false);
});
test("warehouse query failure is reported without hiding part detail or inventing location", async () => {
  const pool = { query: async () => { throw Object.assign(Error("missing"), { code: "ER_NO_SUCH_TABLE" }); } };
  const result = await findPartInventory(pool as never, "warehouse", params);
  expect(result.inventory).toBe(undefined); expect(result.warnings?.length).toBe(1);
});
test("unexpected warehouse failures remain errors", async () => {
  const pool = { query: async () => { throw Error("connection lost"); } };
  await assert.rejects(findPartInventory(pool as never, "warehouse", params), /connection lost/);
});
