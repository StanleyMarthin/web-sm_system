import { expect, test } from "bun:test";
import { UnitsRepository } from "@/repositories/units/units.repo";
import type { UnitBomNode } from "@smsystem/contracts/unit-bom";

const env = { CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", CLIENT_DB_NAME: "sms_client" };
const scope = { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
const actor = { employeeId: "SYN-BOM", scope, unitId: "UNIT-A" };
const legacy = { panelId: 7, category: "Engine", section: "Fuel", partName: "Pump", stockStatus: "IN_STORAGE", conditionType: "BARU", locationName: "Old rack", locationDetail: "Old note", takenByName: "Old custodian", dateOut: "2020-01-01", isLocked: 0, hasInstalled: 0 };
const position = { panelId: 7, balanceId: "balance-a", currentPosition: 1, locationName: "New rack", locationType: "GUDANG", conditionCode: "GOOD", custodianName: "Current custodian", stockCardId: "card-a", entryNo: 3 };
function fixture(canonical: object[] = [], availability = "AVAILABLE", free = "1.000000") {
  let queries = 0, released = false;
  const pool = {
    getConnection: async () => pool,
    release: () => { released = true; },
    query: async (sql: string) => {
      queries++;
      if (sql.includes("WITH canonical_links AS")) return [canonical];
      if (sql.includes("b.*,CAST(b.row_version")) return [[{ id: "balance-a", qty: free, reserved_qty: "0.000000", material_qty: "0.000000", availability_state: availability, condition_usable: 1, physical_active: 1, assembly_bound: 0, lot_expired: 0 }, { id: "balance-b", qty: free, reserved_qty: "0.000000", material_qty: "0.000000", availability_state: availability, condition_usable: 1, physical_active: 1, assembly_bound: 0, lot_expired: 0 }]];
      if (sql.includes("mp.id AS panelId")) return [[{ ...legacy }]];
      if (sql.includes("sc.id AS stockCardId")) return [[{ stockCardId: "old-card", partName: "Pump", locationLabel: "Old rack", entryNo: 2 }]];
      return [[]];
    },
  };
  const repository = new UnitsRepository(() => pool as never, env as never);
  repository.findUnitSummary = async () => ({ unitId: actor.unitId } as never);
  return { repository, queryCount: () => queries, released: () => released };
}
function parts(nodes: UnitBomNode[]): UnitBomNode[] {
  return nodes.flatMap(node => node.nodeType === "PART" ? [node] : parts(node.children));
}

test("BOM uses canonical positions and custody instead of stale StockCard header snapshots", async () => {
  const f = fixture([position]);
  const row = parts((await f.repository.findUnitBom(actor))!.tree)[0]!;
  expect(row).toMatchObject({ locationName: "New rack", stockStatus: "IN_STORAGE", takenByName: "Current custodian", conditionType: null, locationDetail: null, dateOut: null, logisticStatus: "READY_GUDANG", physicalStatus: "DISASSEMBLED" });
  expect(row.logisticReference).toContain("New rack");
  expect(f.released()).toBe(true);
});

test("BOM shows split canonical locations and retains work progress semantics", async () => {
  const f = fixture([position, { ...position, balanceId: "balance-b", locationName: "Workshop bay", locationType: "WORKSHOP" }]);
  const row = parts((await f.repository.findUnitBom(actor))!.tree)[0]!;
  expect(row.locationName).toBe("New rack · Workshop bay");
  expect(row.stockStatus).toBe("RETRIEVED");
  expect(row.physicalStatus).toBe("DISASSEMBLED");
});

test("BOM does not resurrect legacy storage after canonical position has left the panel", async () => {
  const f = fixture([{ ...position, currentPosition: 0 }]);
  const row = parts((await f.repository.findUnitBom(actor))!.tree)[0]!;
  expect(row.locationName).toBe(null);
  expect(row.stockStatus).toBe(null);
  expect(row.logisticStatus).toBe(null);
  expect(row.takenByName).toBe(null);
});

test("BOM preserves physical presence but does not label HOLD or zero quantity ready", async () => {
  for (const state of ["HOLD", "zero"] as const) {
    const f = fixture([position], state === "zero" ? "AVAILABLE" : "HOLD", state === "zero" ? "0.000000" : "1.000000");
    const row = parts((await f.repository.findUnitBom(actor))!.tree)[0]!;
    expect(row.locationName).toBe("New rack");
    expect(row.logisticStatus).toBe(null);
  }
});

test("BOM retains legacy fallback only without canonical identity/history", async () => {
  const row = parts((await fixture().repository.findUnitBom(actor))!.tree)[0]!;
  expect(row.locationName).toBe("Old rack");
  expect(row.takenByName).toBe("Old custodian");
  expect(row.logisticStatus).toBe("READY_GUDANG");
});

test("BOM denied unit scope exits before any inventory query", async () => {
  const f = fixture([position]);
  f.repository.findUnitSummary = async () => null;
  expect(await f.repository.findUnitBom(actor)).toBe(null);
  expect(f.queryCount()).toBe(0);
});
