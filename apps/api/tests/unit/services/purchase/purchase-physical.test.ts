import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { PoolConnection } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import type { InventoryBalance } from "@/services/inventory/inventory-engine";
import { preparePhysicalReceipt, receiptPresenceMove } from "@/services/purchase/purchase-physical.service";
import { prepareReturnLineage } from "@/services/purchase/purchase-return.service";

const env = { WAREHOUSE_DB_NAME: "sms_warehouse", PURCHASE_DB_NAME: "sms_purchase" } as ApiEnv;
test("tracked receipt requires matching identity quantities before creating physical items", async () => {
  const connection = { async query() { return [[{ tracking_policy: "INDIVIDUAL" }]]; } } as unknown as PoolConnection;
  await rejects(preparePhysicalReceipt(connection, env, "synthetic-actor", "item", "2"), /RECEIPT_PHYSICAL_ITEMS_REQUIRED/u);
  await rejects(preparePhysicalReceipt(connection, env, "synthetic-actor", "item", "2", [{ itemType: "INDIVIDUAL", quantity: "1" }]), /RECEIPT_PHYSICAL_QUANTITY_MISMATCH/u);
  await rejects(preparePhysicalReceipt(connection, env, "synthetic-actor", "item", "2", [{ itemType: "CONTAINER", quantity: "2" }]), /RECEIPT_PHYSICAL_TYPE_MISMATCH/u);
  await rejects(preparePhysicalReceipt(connection, env, "synthetic-actor", "item", "2", [{ itemType: "INDIVIDUAL", quantity: "2" }]), /RECEIPT_PHYSICAL_QUANTITY_MISMATCH/u);
});
test("physical transport preserves whole identity while pooled quantities can split", () => {
  expect(receiptPresenceMove({ inventory_item_id: null } as InventoryBalance, "0.25")).toBe(false);
  expect(receiptPresenceMove({ inventory_item_id: "identity", presence_active: 1, qty: "1.000000" } as InventoryBalance, "1")).toBe(true);
  expect(() => receiptPresenceMove({ inventory_item_id: "identity", presence_active: 1, qty: "1.000000" } as InventoryBalance, "0.5")).toThrow("PURCHASE_PHYSICAL_WHOLE_POSITION_REQUIRED");
});
test("new receipt physical identities bind their creator to the authenticated command actor",async()=>{
 const writes:Array<{sql:string;values:unknown[]}>=[];
 const connection={async query(){return [[{tracking_policy:"INDIVIDUAL"}]];},async execute(sql:string,values:unknown[]){writes.push({sql,values});return [{affectedRows:1}];}} as unknown as PoolConnection;
 const created=await preparePhysicalReceipt(connection,env,"synthetic-session-actor","item","1",[{itemType:"INDIVIDUAL",quantity:"1",serialNumber:"SYN-IDENTITY"}]);
 expect(created.length).toBe(1);expect(writes[0]!.values.slice(1)).toEqual(["item","INDIVIDUAL","SYN-IDENTITY","synthetic-session-actor"]);
 expect(writes[0]!.sql).toContain("created_by");
});
test("return lineage caps Warehouse stock and each handed source independently", async () => {
  const item = { id: "gr1", accepted_qty: "10", handed_qty: "10", accepted_returned_qty: "0", accepted_balance_id: "warehouse" };
  const connection = { async query(sql: string) {
    if (sql.includes("pur_gr_allocations")) return [[]];
    if (sql.includes("pur_handover_items")) return [[{ gr_allocation_id: null, qty: "5" }]];
    if (sql.includes("pur_return_items")) return [[{ gr_allocation_id: null, qty: "2" }]];
    throw new Error("UNEXPECTED_QUERY");
  } } as unknown as PoolConnection;
  await rejects(prepareReturnLineage(connection, env, item as never, "warehouse", "1", true), /RETURN_SOURCE_QUANTITY_EXCEEDED/u);
  await rejects(prepareReturnLineage(connection, env, item as never, "recipientA", "4", true), /RETURN_SOURCE_QUANTITY_EXCEEDED/u);
  expect((await prepareReturnLineage(connection, env, item as never, "recipientA", "3", true)).segments[0].quantity).toBe("3.000000");
});
