import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { InventoryCommandResult, MaterialCommand } from "@smsystem/contracts/inventory";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { formatQuantity, parseQuantity } from "@/services/transactions/decimal";
import { InventoryError, postInventory, preservePhysicalPosition, type InventoryBalance, type InventoryPostingResult } from "./inventory-engine";

export async function recordMaterialIssue(connection: PoolConnection, env: ApiEnv, transactionItemId: string,
  quantity: string, posting: InventoryPostingResult, actorId: string): Promise<string> {
  const id = randomUUID(), movement = posting.items[0];
  if (!movement?.destinationBalanceId) throw new InventoryError("INVENTORY_MATERIAL_DESTINATION_REQUIRED");
  await connection.execute(`INSERT INTO ${qualifyTable(env.WAREHOUSE_DB_NAME, "wh_material_issues")}
    (id,transaction_item_id,issue_movement_item_id,balance_id,issued_qty,created_by)
    VALUES (?,?,?,?,?,?)`, [id, transactionItemId, movement.movementItemId, movement.destinationBalanceId,
    formatQuantity(parseQuantity(quantity)), actorId]);
  return id;
}

export async function settleMaterialIssue(connection: PoolConnection, env: ApiEnv, command: MaterialCommand,
  actor: AuthUser, request: { header: RowDataPacket; item: RowDataPacket; makerId: string }, source: InventoryBalance): Promise<InventoryCommandResult> {
  const wh = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  const [issues] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${wh("wh_material_issues")} WHERE id=? FOR UPDATE`, [command.materialIssueId]);
  const issue = issues[0];
  if (!issue || issue.transaction_item_id !== request.item.id || request.item.purpose !== "MATERIAL") throw new InventoryError("INVENTORY_MATERIAL_ISSUE_NOT_FOUND", 404);
  if (issue.balance_id !== source.id) throw new InventoryError("INVENTORY_MATERIAL_POSITION_MISMATCH");
  const quantity = parseQuantity(command.quantity), remaining = parseQuantity(String(issue.issued_qty)) -
    parseQuantity(String(issue.consumed_qty)) - parseQuantity(String(issue.returned_qty));
  if (quantity <= 0n || quantity > remaining) throw new InventoryError("INVENTORY_MATERIAL_QUANTITY_EXCEEDED");
  const [custodians] = await connection.query<RowDataPacket[]>(`SELECT employee_id FROM ${wh("wh_inventory_parties")} WHERE id=? AND is_active=1`, [source.custodian_party_id]);
  if (custodians[0]?.employee_id !== request.makerId) throw new InventoryError("INVENTORY_MATERIAL_CUSTODIAN_MISMATCH");
  const consumption = command.action === "CONSUME_MATERIAL", usageId = consumption ? randomUUID() : undefined;
  if (usageId) await connection.execute(`INSERT INTO ${wh("wh_material_usage")}
    (id,ledger_id,countdown_id,car_id,car_name,division_id,division_name,employee_id,employee_name,warehouse_trx_id,item_id,item_name,item_category,qty,uom,usage_date,occurred_at,notes)
    SELECT ?,NULL,?,?,?,?,?,?,?,?,m.id,m.item_name,m.item_category,?,m.uom,UTC_DATE(),UTC_TIMESTAMP(3),?
    FROM ${wh("wh_item_master")} m WHERE m.id=?`, [usageId, request.item.countdown_id,
    request.header.car_id, request.header.car_name, request.header.division_id, request.header.division_name,
    request.makerId, request.header.employee_name, request.header.id, formatQuantity(quantity), command.notes ?? null, source.item_id]);
  const posting = await postInventory(connection, { businessEventKey: command.businessEventKey,
    movementType: consumption ? "CONSUMPTION" : "STORE", items: [{ itemId: source.item_id,
      sourceBalanceId: source.id, quantity: command.quantity, transactionItemId: request.item.id,
      presenceMove: command.presenceMove,
      materialIssueId: issue.id, ...(usageId ? { materialUsageId: usageId } : {}),
      ...(command.action === "RETURN_MATERIAL" ? { destination: preservePhysicalPosition(source, command.destination) } : {}),
    }] }, actor.employeeId, env.WAREHOUSE_DB_NAME);
  if (usageId) await connection.execute(`UPDATE ${wh("wh_material_usage")} SET movement_item_id=? WHERE id=?`, [posting.items[0].movementItemId, usageId]);
  await connection.execute(`UPDATE ${wh("wh_material_issues")} SET ${consumption ? "consumed_qty" : "returned_qty"}=${consumption ? "consumed_qty" : "returned_qty"}+? WHERE id=?`, [formatQuantity(quantity), issue.id]);
  return { id: issue.id, status: quantity === remaining ? "CLOSED" : "PARTIAL", movementId: posting.movementId };
}
