import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { formatQuantity, parseQuantity } from "@/services/transactions/decimal";
import { PurchaseError } from "./purchase-policy";

interface ReturnSegment { allocation: RowDataPacket | null; quantity: string }
export async function prepareReturnLineage(connection: PoolConnection, env: ApiEnv, item: RowDataPacket,
  sourceBalanceId: string, quantity: string, accepted: boolean): Promise<{ fromHandover: boolean; segments: ReturnSegment[] }> {
  const p = (table: string) => qualifyTable(env.PURCHASE_DB_NAME, table), w = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  const q = (value: unknown) => parseQuantity(String(value));
  const expected = accepted ? item.accepted_balance_id : item.rejected_balance_id;
  const fromHandover = sourceBalanceId !== expected;
  if (fromHandover && !accepted) throw new PurchaseError("RETURN_SOURCE_LINEAGE_MISMATCH");
  const [allocations] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("pur_gr_allocations")} WHERE gr_item_id=? ORDER BY id FOR UPDATE`, [item.id]);
  const available = new Map<string | null, bigint>();
  if (fromHandover) {
    const [handovers] = await connection.query<RowDataPacket[]>(`SELECT h.id,h.gr_allocation_id,h.qty FROM ${p("pur_handover_items")} h
      JOIN ${w("wh_inventory_movement_items")} m ON m.id=h.movement_item_id
      WHERE h.gr_item_id=? AND m.destination_balance_id=? ORDER BY h.id FOR UPDATE`, [item.id, sourceBalanceId]);
    if (!handovers.length) throw new PurchaseError("RETURN_SOURCE_LINEAGE_MISMATCH");
    for (const row of handovers) available.set(row.gr_allocation_id ?? null, (available.get(row.gr_allocation_id ?? null) ?? 0n) + q(row.qty));
    const [returns] = await connection.query<RowDataPacket[]>(`SELECT gr_allocation_id,qty FROM ${p("pur_return_items")} WHERE gr_item_id=? AND source_balance_id=? AND disposition='ACCEPTED' ORDER BY id FOR UPDATE`, [item.id, sourceBalanceId]);
    for (const row of returns) {
      const key = row.gr_allocation_id ?? null;
      available.set(key, (available.get(key) ?? 0n) - q(row.qty));
    }
    if ([...available.values()].some(value => value < 0n)) throw new PurchaseError("RETURN_ALLOCATION_LINEAGE_UNAVAILABLE");
    if (q(quantity) > [...available.values()].reduce((sum, value) => sum + value, 0n)) throw new PurchaseError("RETURN_SOURCE_QUANTITY_EXCEEDED");
  } else {
    const remaining = accepted ? q(item.accepted_qty) - q(item.handed_qty) - q(item.accepted_returned_qty) : q(item.rejected_qty) - q(item.rejected_returned_qty);
    if (q(quantity) > remaining) throw new PurchaseError("RETURN_SOURCE_QUANTITY_EXCEEDED");
    for (const allocation of allocations) available.set(String(allocation.id), q(allocation.qty) - q(allocation.handed_qty) - q(allocation.returned_qty));
  }
  const segments: ReturnSegment[] = [];
  let remaining = q(quantity);
  for (const allocation of allocations) {
    const amount = (available.get(String(allocation.id)) ?? 0n) < remaining ? (available.get(String(allocation.id)) ?? 0n) : remaining;
    if (amount <= 0n) continue;
    const maximum = fromHandover ? q(allocation.handed_qty) : q(allocation.qty) - q(allocation.handed_qty) - q(allocation.returned_qty);
    if (amount > maximum) throw new PurchaseError("RETURN_ALLOCATION_LINEAGE_UNAVAILABLE");
    segments.push({ allocation, quantity: formatQuantity(amount) }); remaining -= amount;
  }
  if (remaining > 0n) {
    if (fromHandover && remaining > (available.get(null) ?? 0n)) throw new PurchaseError("RETURN_ALLOCATION_LINEAGE_UNAVAILABLE");
    segments.push({ allocation: null, quantity: formatQuantity(remaining) });
  }
  return { fromHandover, segments };
}
