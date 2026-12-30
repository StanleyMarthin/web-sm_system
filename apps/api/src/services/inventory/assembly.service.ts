import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { AssemblyCommand, InventoryCommandResult } from "@smsystem/contracts/inventory";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { formatQuantity, parseQuantity } from "@/services/transactions/decimal";
import { InventoryError, postInventory, positionFromBalance, type InventoryBalance } from "./inventory-engine";

export async function configureAssemblyComponent(connection: PoolConnection, env: ApiEnv,
  command: Extract<AssemblyCommand, { action: "SET_ASSEMBLY_COMPONENT" }>): Promise<InventoryCommandResult> {
  if (command.parentItemId === command.componentItemId) throw new InventoryError("INVENTORY_ASSEMBLY_CYCLE");
  const wh = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  const [masters] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${wh("wh_item_master")} WHERE id IN (?,?) AND is_active=1 ORDER BY id FOR UPDATE`, [command.parentItemId, command.componentItemId].sort());
  if (masters.length !== 2) throw new InventoryError("INVENTORY_ITEM_NOT_FOUND", 404);
  const [standards] = await connection.query<RowDataPacket[]>(`SELECT parent_item_id,component_item_id FROM ${wh("wh_item_components")} ORDER BY parent_item_id,component_item_id FOR UPDATE`);
  const pending = [command.componentItemId], seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === command.parentItemId) throw new InventoryError("INVENTORY_ASSEMBLY_CYCLE");
    if (seen.has(id)) continue;
    seen.add(id); pending.push(...standards.filter(row => row.parent_item_id === id).map(row => String(row.component_item_id)));
  }
  await connection.execute(`INSERT INTO ${wh("wh_item_components")} (parent_item_id,component_item_id,qty) VALUES (?,?,?)
    ON DUPLICATE KEY UPDATE qty=VALUES(qty)`, [command.parentItemId, command.componentItemId, formatQuantity(parseQuantity(command.quantity))]);
  return { id: command.parentItemId, status: "ASSEMBLY_CONFIGURED" };
}

export async function assemblyLoanReference(connection: PoolConnection, env: ApiEnv, parentId: string) {
  const wh = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  const [loans] = await connection.query<RowDataPacket[]>(`SELECT l.id,l.transaction_item_id,i.movement_id FROM ${wh("wh_loans")} l
    JOIN ${wh("wh_inventory_movement_items")} i ON i.id=l.issue_movement_item_id
    JOIN ${wh("wh_inventory_balances")} b ON b.id=i.destination_balance_id
    WHERE b.inventory_item_id=? AND l.status IN ('OPEN','PARTIAL') ORDER BY l.id`, [parentId]);
  if (loans.length !== 1) throw new InventoryError("INVENTORY_ASSEMBLY_LOAN_NOT_FOUND", 404);
  return { id: String(loans[0].id), requestItemId: String(loans[0].transaction_item_id), movementId: String(loans[0].movement_id) };
}

export async function postAssembly(connection: PoolConnection, env: ApiEnv, command: Exclude<AssemblyCommand, { action: "SET_ASSEMBLY_COMPONENT" }>,
  actor: AuthUser, group: InventoryBalance[], request?: { item: RowDataPacket; header: RowDataPacket; makerId: string }): Promise<InventoryCommandResult> {
  const wh = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  const root = group.find(balance => balance.inventory_item_id === command.parentInventoryItemId)!;
  if (!root) throw new InventoryError("INVENTORY_ASSEMBLY_ROOT_REQUIRED");
  let parentLoanId: string | undefined;
  const loans = new Map<string, RowDataPacket>();
  if (command.action === "FULFILL_ASSEMBLY") {
    if (!request || request.item.purpose !== "LOAN" || request.item.item_id !== root.item_id) throw new InventoryError("INVENTORY_ASSEMBLY_LOAN_REQUEST_REQUIRED");
    if (Number(request.item.document_version) !== command.expectedVersion) throw new InventoryError("INVENTORY_DOCUMENT_CHANGED");
    if (parseQuantity(String(root.qty)) !== 1000000n) throw new InventoryError("INVENTORY_ASSEMBLY_PARENT_QUANTITY");
    if (parseQuantity(String(request.item.revised_qty)) - parseQuantity(String(request.item.fulfilled_qty)) - parseQuantity(String(request.item.baseline_fulfilled_qty)) < 1000000n) throw new InventoryError("INVENTORY_FULFILLMENT_EXCEEDED");
    const [custodians] = await connection.query<RowDataPacket[]>(`SELECT employee_id FROM ${wh("wh_inventory_parties")} WHERE id=? AND is_active=1`, [command.custodianPartyId]);
    if (custodians[0]?.employee_id !== request.makerId) throw new InventoryError("INVENTORY_LOAN_CUSTODIAN_MISMATCH");
  } else if (command.action === "RETURN_ASSEMBLY") {
    if (!request) throw new InventoryError("INVENTORY_ASSEMBLY_LOAN_NOT_FOUND", 404);
    const parent = await assemblyLoanReference(connection, env, command.parentInventoryItemId);
    parentLoanId = parent.id;
    const [issued] = await connection.query<RowDataPacket[]>(`SELECT l.*,b.inventory_item_id FROM ${wh("wh_loans")} l
      JOIN ${wh("wh_inventory_movement_items")} i ON i.id=l.issue_movement_item_id
      JOIN ${wh("wh_inventory_balances")} b ON b.id=i.destination_balance_id
      WHERE i.movement_id=? AND l.transaction_item_id=? AND l.status IN ('OPEN','PARTIAL') ORDER BY l.id FOR UPDATE`, [parent.movementId, request.item.id]);
    if (issued.length !== group.length) throw new InventoryError("INVENTORY_ASSEMBLY_LOAN_MISMATCH");
    for (const loan of issued) loans.set(String(loan.inventory_item_id), loan);
    const [custodians] = await connection.query<RowDataPacket[]>(`SELECT employee_id FROM ${wh("wh_inventory_parties")} WHERE id=? AND is_active=1`, [root.custodian_party_id]);
    for (const balance of group) {
      const loan = loans.get(balance.inventory_item_id!);
      if (!loan || loan.borrower_id !== custodians[0]?.employee_id || parseQuantity(String(loan.issued_qty)) + parseQuantity(String(loan.baseline_qty)) - parseQuantity(String(loan.returned_qty)) !== parseQuantity(String(balance.qty))) throw new InventoryError("INVENTORY_ASSEMBLY_LOAN_MISMATCH");
    }
  }
  const posting = await postInventory(connection, { businessEventKey: command.businessEventKey,
    movementType: command.action === "FULFILL_ASSEMBLY" ? "LOAN_ISSUE" : command.action === "RETURN_ASSEMBLY" ? "LOAN_RETURN" : "TRANSFER",
    items: group.map(balance => ({ itemId: balance.item_id, quantity: String(balance.qty), sourceBalanceId: balance.id,
      destination: { ...positionFromBalance(balance), locationId: command.destinationLocationId, custodianPartyId: command.custodianPartyId ?? null },
      presenceMove: true, ...(request ? { transactionItemId: String(request.item.id) } : {}),
      ...(loans.has(balance.inventory_item_id!) ? { loanId: String(loans.get(balance.inventory_item_id!)!.id) } : {}),
    })) }, actor.employeeId, env.WAREHOUSE_DB_NAME, { assemblyRootId: command.parentInventoryItemId });
  if (command.action === "FULFILL_ASSEMBLY") {
    for (const [index, balance] of group.entries()) {
      const loanId = randomUUID();
      await connection.execute(`INSERT INTO ${wh("wh_loans")}
        (id,transaction_item_id,issue_movement_item_id,borrower_id,issued_qty,returned_qty,baseline_qty,return_deadline_at,status,created_at)
        VALUES (?,?,?,?,?,0,0,?,'OPEN',UTC_TIMESTAMP(3))`, [loanId, request!.item.id, posting.items[index].movementItemId,
        request!.makerId, String(balance.qty), request!.item.return_deadline_at]);
      if (balance.inventory_item_id === command.parentInventoryItemId) parentLoanId = loanId;
    }
    await connection.execute(`UPDATE ${wh("wh_transaction_items")} SET fulfilled_qty=fulfilled_qty+1,item_status=IF(fulfilled_qty+baseline_fulfilled_qty>=revised_qty,'FULFILLED','PARTIAL') WHERE id=?`, [request!.item.id]);
    await connection.execute(`UPDATE ${wh("wh_transactions")} SET item_status='RELEASED',actual_release_date=UTC_TIMESTAMP(3) WHERE id=?`, [request!.header.id]);
  } else if (command.action === "RETURN_ASSEMBLY") {
    for (const loan of loans.values()) await connection.execute(`UPDATE ${wh("wh_loans")} SET returned_qty=issued_qty+baseline_qty,status='RETURNED' WHERE id=?`, [loan.id]);
  }
  return { id: parentLoanId ?? posting.movementId, status: command.action === "RETURN_ASSEMBLY" ? "RETURNED" : command.action === "FULFILL_ASSEMBLY" ? "FULFILLED" : "POSTED", movementId: posting.movementId };
}
