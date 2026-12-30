import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { findPartMaterials } from "@/repositories/units/part-materials";
const scope = { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [12], managedDivisionIds: [], unitIds: [] };
const params = { unitId: "CAR-A", panelId: 7, scope, canViewMaterials: true };
test("material read is permission gated and scoped by exact unit, part and division", async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const pool = { query: async (sql: string, values: unknown[]) => { calls.push({ sql, values }); return [[{ id: "usage-1", countdownId: "core-a", itemName: "Glue", uom: "ml", consumedQuantity: "2.000001", reversedQuantity: "1.000000", netQuantity: "1.000001", employeeName: "PIC", usageDate: "2026-12-21" }]]; } };
  expect(await findPartMaterials(pool as never, "warehouse", { ...params, canViewMaterials: false })).toEqual({});
  expect(calls.length).toBe(0);
  const result = await findPartMaterials(pool as never, "warehouse", params);
  expect(calls[0].values).toEqual(["CAR-A", 7, 12]);
  expect(calls[0].sql).toContain("cd.panel_id=?");
  expect(calls[1].sql).toContain("h.movement_status='POSTED'");
  expect(calls[1].sql).toContain("original.movement_type='CONSUMPTION'");
  expect(calls[1].sql).toContain("m.uom");
  expect(result.materials?.[0].netQuantity).toBe("1.000001");
});

test("legacy usage stays visible without inventing return or net quantities", async () => {
  const pool = { query: async (sql: string) => {
    if (sql.includes('wh_inventory_movement_items')) throw Object.assign(new Error('Not migrated'), { code: 'ER_NO_SUCH_TABLE' });
    return [[{ id: 'old-1', countdownId: 'core-a', itemName: 'Glue', uom: 'ml', consumedQuantity: '2.000001', reversedQuantity: null, netQuantity: null, employeeName: 'PIC', usageDate: '2026-12-21' }]];
  } };
  const result = await findPartMaterials(pool as never, 'warehouse', params);
  expect(result.materials?.[0]).toMatchObject({ consumedQuantity: '2.000001', reversedQuantity: null, netQuantity: null });
  expect(result.warnings?.length).toBe(1);
});
test("unavailable inventory is explicit; connectivity errors remain failures", async () => {
  const pool = (code: string) => ({ query: async () => { throw Object.assign(new Error("Unavailable"), { code }); } });
  expect((await findPartMaterials(pool("ER_NO_SUCH_TABLE") as never, "warehouse", params)).warnings?.length).toBe(1);
  await assert.rejects(findPartMaterials(pool("ECONNREFUSED") as never, "warehouse", params));
});
