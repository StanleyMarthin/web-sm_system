import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { PoolConnection } from "mysql2/promise";
import { catalogCommands } from "../../../../../../packages/contracts/src/inventory/catalog";
import { resolveCatalogQuantity, validateCatalogCapacity, validateCatalogPosition } from "@/services/inventory/inventory-catalog.service";

test("catalog commands reject numeric factors, forged actors, impossible dates and unknown properties", () => {
  const keys = { operationKey: "synthetic-operation", businessEventKey: "synthetic-event" };
  const conversion = catalogCommands.find(schema => schema.shape.action.value === "SET_ITEM_UOM_CONVERSION")!;
  expect(conversion.parse({ ...keys, action: "SET_ITEM_UOM_CONVERSION", itemId: "item", alternativeUomId: "box", factor: "2.5000000001" })).toMatchObject({ factor: "2.5000000001" });
  for (const factor of [2.5, "0", "-1", "1e3", "1.00000000001"]) expect(() => conversion.parse({ ...keys, action: "SET_ITEM_UOM_CONVERSION", itemId: "item", alternativeUomId: "box", factor })).toThrow();
  expect(() => conversion.parse({ ...keys, action: "SET_ITEM_UOM_CONVERSION", itemId: "item", alternativeUomId: "box", factor: "1", actorId: "forged" })).toThrow();
  const lot = catalogCommands.find(schema => schema.shape.action.value === "CREATE_LOT")!;
  expect(() => lot.parse({ ...keys, action: "CREATE_LOT", itemId: "item", lotNumber: "synthetic", expiryDate: "2026-02-30" })).toThrow();
});

test("conversion uses exact scaled integers, rejects rounding, and retains omitted legacy UOM snapshots", async () => {
  let calls = 0, factor = "2.5000000000", inputDecimal = 1;
  const connection = { async query() { calls += 1; return [[{ id: "base", uom:"PCS", base_id: "base", dimension: "COUNT", base_dimension: "COUNT", decimal_allowed: inputDecimal, base_decimal: 1, factor }]]; } } as unknown as PoolConnection;
  expect(await resolveCatalogQuantity(connection, "sms_warehouse", "item", "999999999999.123456")).toEqual({ quantity: "999999999999.123456", inputQuantity: null, inputUomId: null, conversionFactor: null });
  expect(calls).toBe(2);
  expect(await resolveCatalogQuantity(connection, "sms_warehouse", "item", "0.1", "box")).toEqual({ quantity: "0.250000", inputQuantity: "0.100000", inputUomId: "box", conversionFactor: "2.5000000000" });
  factor = "0.3333333333";
  await rejects(resolveCatalogQuantity(connection, "sms_warehouse", "item", "1", "box"), /INVENTORY_UOM_PRECISION_EXCEEDED/u);
  inputDecimal = 0; factor = "2";
  await rejects(resolveCatalogQuantity(connection, "sms_warehouse", "item", "0.5", "box"), /INVENTORY_UOM_FRACTION_FORBIDDEN/u);
});

test("default-base posting rejects missing or inactive canonical UOM and forbidden fractions before mutation", async () => {
  let available = false, decimal = 1;
  const queries: string[] = [];
  const connection = { async query(sql:string) { queries.push(sql); return [sql.includes("wh_item_master") ? [{uom:"PCS"}] : available ? [{id:"base",code:"PCS",decimal_allowed:decimal}] : []]; } } as unknown as PoolConnection;
  await rejects(resolveCatalogQuantity(connection,"sms_warehouse","item","1"),/INVENTORY_UOM_NOT_CONFIGURED/u);
  available=true;decimal=0;
  await rejects(resolveCatalogQuantity(connection,"sms_warehouse","item","0.5"),/INVENTORY_UOM_FRACTION_FORBIDDEN/u);
  expect(await resolveCatalogQuantity(connection,"sms_warehouse","item","2")).toEqual({quantity:"2.000000",inputQuantity:null,inputUomId:null,conversionFactor:null});
  expect(queries.every(sql=>sql.includes("FOR SHARE"))).toBe(true);
});

test("lot validation retains quarantined expired stock while denying another SKU and available expired stock", async () => {
  let item = "item";
  const connection = { async query() { return [[{ item_id: item, expired: 1 }]]; } } as unknown as PoolConnection;
  const position = { locationId: 1, ownerPartyId: "company", conditionCode: "GOOD", availabilityState: "HOLD", lotId: "lot" } as const;
  await validateCatalogPosition(connection, "sms_warehouse", "item", position);
  await rejects(validateCatalogPosition(connection, "sms_warehouse", "item", { ...position, availabilityState: "AVAILABLE" }), /INVENTORY_LOT_EXPIRED/u);
  item = "other";
  await rejects(validateCatalogPosition(connection, "sms_warehouse", "item", position), /INVENTORY_LOT_ITEM_MISMATCH/u);
});

test("capacity checks use net location changes and retain manual full separately from available stock", async () => {
  const connection = { async query() { return [[{ quantity: "10.000000" }]]; } } as unknown as PoolConnection;
  const rows = new Map([[1, { capacity_method: "QUANTITY", capacity_item_id: "item", capacity_quantity: "10", manual_occupancy: "FULL" }]]) as never;
  await validateCatalogCapacity(connection, "sms_warehouse", rows, [{ locationId: 1, itemId: "item", quantity: "-5", presenceDelta: -1 }, { locationId: 1, itemId: "item", quantity: "5", presenceDelta: 1 }]);
  await rejects(validateCatalogCapacity(connection, "sms_warehouse", rows, [{ locationId: 1, itemId: "item", quantity: "0", presenceDelta: 1 }]), /INVENTORY_LOCATION_MANUALLY_FULL/u);
  const free = new Map([[1, { capacity_method: "QUANTITY", capacity_item_id: "item", capacity_quantity: "10", manual_occupancy: "AVAILABLE" }]]) as never;
  await rejects(validateCatalogCapacity(connection, "sms_warehouse", free, [{ locationId: 1, itemId: "item", quantity: "0.000001" }]), /INVENTORY_LOCATION_CAPACITY_EXCEEDED/u);
  await rejects(validateCatalogCapacity(connection, "sms_warehouse", free, [{ locationId: 1, itemId: "other", quantity: "1" }]), /INVENTORY_LOCATION_CAPACITY_ITEM_MISMATCH/u);
});
