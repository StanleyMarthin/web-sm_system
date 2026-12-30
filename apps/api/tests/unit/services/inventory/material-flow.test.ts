import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { PoolConnection } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import { inventoryCommandSchema } from "@smsystem/contracts/inventory";
import type { ApiEnv } from "@/config/env";
import { getAvailability, preservePhysicalPosition, type InventoryBalance } from "@/services/inventory/inventory-engine";
import { recordMaterialIssue, settleMaterialIssue } from "@/services/inventory/material.service";

const env = { WAREHOUSE_DB_NAME: "sms_warehouse" } as ApiEnv;
const identity = { operationKey: "material:test", businessEventKey: "material:test", materialIssueId: "issue", sourceBalanceId: "field", quantity: "7" };

test("typed physical transfers preserve omitted identity and reject relabeling while pooled positions stay flexible", () => {
  const source={inventory_item_id:"physical",stock_card_item_id:"card",lot_id:null} as InventoryBalance;
  const destination={locationId:2,ownerPartyId:"owner",conditionCode:"GOOD",availabilityState:"AVAILABLE"} as const;
  expect(preservePhysicalPosition(source,destination)).toEqual({...destination,inventoryItemId:"physical",stockCardItemId:"card",lotId:null});
  for(const change of [{inventoryItemId:null},{inventoryItemId:"other"},{stockCardItemId:null},{stockCardItemId:"other"},{lotId:"other"}])expect(()=>preservePhysicalPosition(source,{...destination,...change})).toThrow("INVENTORY_PHYSICAL_IDENTITY_MISMATCH");
  expect(preservePhysicalPosition({...source,inventory_item_id:null},destination)).toBe(destination);
});

test("material settlement accepts exact quantities and refuses untyped fields", () => {
  const parsed = inventoryCommandSchema.parse({ ...identity, action: "CONSUME_MATERIAL" });
  if (parsed.action !== "CONSUME_MATERIAL") throw new Error("INVALID_TEST_COMMAND");
  expect(parsed.quantity).toBe("7");
  for (const quantity of ["0", "-1", "1e3", "0.0000001"]) expect(() => inventoryCommandSchema.parse({ ...identity, action: "CONSUME_MATERIAL", quantity })).toThrow();
  expect(() => inventoryCommandSchema.parse({ ...identity, action: "RETURN_MATERIAL" })).toThrow();
  expect(() => inventoryCommandSchema.parse({ ...identity, action: "CONSUME_MATERIAL", requesterId: "forged" })).toThrow();
});

test("field material obligations reduce free stock with exact decimal arithmetic", async () => {
  let calls = 0;
  const connection = { async query() { return [++calls === 1 ? [{ id: "field", qty: "10.000001", material_qty: "7.000001", reserved_qty: "0.500000", availability_state: "AVAILABLE", assembly_bound: 0,condition_usable:1,physical_active:1 }] : []]; } } as unknown as PoolConnection;
  const [available] = await getAvailability(connection, ["field"]);
  expect(available.material_qty).toBe("7.000001");
  expect(available.free_qty).toBe("2.500000");
});

test("material issue cannot be recorded without its canonical destination balance", async () => {
  await rejects(recordMaterialIssue({} as PoolConnection, env, "request-item", "10", { movementId: "movement", items: [] }, "actor"), /INVENTORY_MATERIAL_DESTINATION_REQUIRED/u);
});

test("settlement rejects another position or excess before posting or changing usage", async () => {
  const issue = { id: "issue", transaction_item_id: "request-item", balance_id: "field", issued_qty: "10.000000", consumed_qty: "7.000000", returned_qty: "0.000000" };
  const connection = { async query() { return [[issue]]; } } as unknown as PoolConnection;
  const request = { item: { id: "request-item", purpose: "MATERIAL" }, header: {}, makerId: "requester" } as Parameters<typeof settleMaterialIssue>[4];
  const command = inventoryCommandSchema.parse({ ...identity, action: "CONSUME_MATERIAL" });
  if (command.action !== "CONSUME_MATERIAL") throw new Error("INVALID_TEST_COMMAND");
  await rejects(settleMaterialIssue(connection, env, command, {} as AuthUser, request, { id: "another" } as InventoryBalance), /INVENTORY_MATERIAL_POSITION_MISMATCH/u);
  await rejects(settleMaterialIssue(connection, env, command, {} as AuthUser, request, { id: "field" } as InventoryBalance), /INVENTORY_MATERIAL_QUANTITY_EXCEEDED/u);
});
