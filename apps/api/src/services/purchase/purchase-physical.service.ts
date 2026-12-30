import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { formatQuantity, parseQuantity } from "@/services/transactions/decimal";
import type { InventoryBalance } from "@/services/inventory/inventory-engine";
import { PurchaseError } from "./purchase-policy";

export interface ReceiptPhysicalItem { itemType: "INDIVIDUAL" | "CONTAINER"; quantity: string; serialNumber?: string }
export async function preparePhysicalReceipt(connection: PoolConnection, env: ApiEnv, actorId: string, itemId: string,
  quantity: string, physicalItems?: ReceiptPhysicalItem[]): Promise<Array<{ quantity: string; inventoryItemId?: string; presenceMove: boolean }>> {
  const wh = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  const [masters] = await connection.query<RowDataPacket[]>(`SELECT tracking_policy FROM ${wh("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`, [itemId]);
  const policy = masters[0]?.tracking_policy;
  if (!policy) throw new PurchaseError("ITEM_NOT_FOUND", 404);
  if (!["QUANTITY", "INDIVIDUAL", "CONTAINER"].includes(policy)) throw new PurchaseError("ITEM_TRACKING_POLICY_UNSUPPORTED");
  if (!physicalItems?.length) {
    if (policy !== "QUANTITY") throw new PurchaseError("RECEIPT_PHYSICAL_ITEMS_REQUIRED", 400);
    return [{ quantity: formatQuantity(parseQuantity(quantity)), presenceMove: false }];
  }
  if (physicalItems.length > 100 || physicalItems.reduce((sum, item) => sum + parseQuantity(item.quantity), 0n) !== parseQuantity(quantity)) throw new PurchaseError("RECEIPT_PHYSICAL_QUANTITY_MISMATCH", 400);
  const serials = physicalItems.flatMap(item => item.serialNumber ? [item.serialNumber] : []);
  if (new Set(serials).size !== serials.length) throw new PurchaseError("RECEIPT_DUPLICATE_SERIAL", 400);
  const result: Array<{ quantity: string; inventoryItemId: string; presenceMove: boolean }> = [];
  for (const item of physicalItems) {
    if (policy !== "QUANTITY" && item.itemType !== policy) throw new PurchaseError("RECEIPT_PHYSICAL_TYPE_MISMATCH", 400);
    if (parseQuantity(item.quantity) <= 0n || item.itemType === "INDIVIDUAL" && parseQuantity(item.quantity) !== 1000000n) throw new PurchaseError("RECEIPT_PHYSICAL_QUANTITY_MISMATCH", 400);
    const id = randomUUID();
    await connection.execute(`INSERT INTO ${wh("wh_inventory_items")} (id,item_id,item_type,serial_number,created_by,created_at,updated_at) VALUES (?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [id, itemId, item.itemType, item.serialNumber ?? null,actorId]);
    result.push({ quantity: formatQuantity(parseQuantity(item.quantity)), inventoryItemId: id, presenceMove: true });
  }
  return result;
}

export function receiptPresenceMove(balance: InventoryBalance, quantity: string): boolean {
  if (!balance.inventory_item_id) return false;
  if (!balance.presence_active || parseQuantity(quantity) !== parseQuantity(String(balance.qty))) throw new PurchaseError("PURCHASE_PHYSICAL_WHOLE_POSITION_REQUIRED", 400);
  return true;
}
