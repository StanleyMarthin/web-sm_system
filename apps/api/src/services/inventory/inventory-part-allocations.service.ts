import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { InventoryPartAllocationCommand } from "../../../../../packages/contracts/src/inventory/part-allocation";
import { qualifyTable } from "@/db/identifier";
import { formatQuantity, parseQuantity } from "@/services/transactions/decimal";
import { InventoryError } from "./inventory-error";
import type { InventoryBalance } from "./inventory-engine";

export async function partAllocationContext(connection: PoolConnection, warehouseDb: string, coreDb: string, command: InventoryPartAllocationCommand) {
  const [rows] = command.action === "ALLOCATE_PART"
    ? await connection.query<RowDataPacket[]>(`SELECT ? balanceId,p.car_id carId FROM ${qualifyTable(coreDb, "master_panels")} p WHERE p.id=?`, [command.balanceId, command.masterPanelId])
    : await connection.query<RowDataPacket[]>(`SELECT a.balance_id balanceId,p.car_id carId FROM ${qualifyTable(warehouseDb, "wh_part_allocations")} a JOIN ${qualifyTable(coreDb, "master_panels")} p ON p.id=a.master_panel_id WHERE a.id=?`, [command.allocationId]);
  if (!rows[0]) throw new InventoryError("INVENTORY_PART_ALLOCATION_NOT_FOUND", 404);
  return { balanceId: String(rows[0].balanceId), carId: String(rows[0].carId) };
}

export async function applyPartAllocation(connection: PoolConnection, warehouseDb: string, coreDb: string, command: InventoryPartAllocationCommand, actorId: string) {
  const wh = (table: string) => qualifyTable(warehouseDb, table);
  const context = await partAllocationContext(connection, warehouseDb, coreDb, command);
  const [balances] = await connection.query<RowDataPacket[]>(`SELECT b.id,b.qty,p.item_type physicalType,COALESCE(p.current_car_id,c.car_id) currentCarId
    FROM ${wh("wh_inventory_balances")} b LEFT JOIN ${wh("wh_inventory_items")} p ON p.id=b.inventory_item_id
    LEFT JOIN ${wh("wh_stock_card_items")} ci ON ci.id=b.stock_card_item_id LEFT JOIN ${wh("wh_stock_card")} c ON c.id=ci.stock_card_id
    WHERE b.id=? FOR UPDATE`, [context.balanceId]);
  const balance = balances[0];
  if (!balance) throw new InventoryError("INVENTORY_BALANCE_NOT_FOUND", 404);
  if (balance.currentCarId && String(balance.currentCarId) !== context.carId) throw new InventoryError("INVENTORY_PART_ALLOCATION_UNIT_MISMATCH");
  const [active] = await connection.query<RowDataPacket[]>(`SELECT id,master_panel_id,qty FROM ${wh("wh_part_allocations")} WHERE balance_id=? AND ended_at IS NULL ORDER BY id FOR UPDATE`, [context.balanceId]);
  if (command.action === "RELEASE_PART_ALLOCATION") {
    if (!active.some(row => row.id === command.allocationId)) throw new InventoryError("INVENTORY_PART_ALLOCATION_CLOSED");
    await connection.execute(`UPDATE ${wh("wh_part_allocations")} SET ended_at=UTC_TIMESTAMP(3),allocation_status='RELEASED',closed_by=? WHERE id=?`, [actorId, command.allocationId]);
    return { id: command.allocationId, status: "RELEASED" };
  }
  const quantity = parseQuantity(command.quantity);
  if(balance.physicalType==="INDIVIDUAL"&&quantity!==1000000n)throw new InventoryError("INVENTORY_INDIVIDUAL_QUANTITY");
  const allocated = active.reduce((sum, row) => sum + parseQuantity(String(row.qty)), 0n);
  if (active.some(row => Number(row.master_panel_id) === command.masterPanelId)) throw new InventoryError("INVENTORY_PART_ALLOCATION_ALREADY_ACTIVE");
  if (quantity <= 0n || allocated + quantity > parseQuantity(String(balance.qty))) throw new InventoryError("INVENTORY_PART_ALLOCATION_EXCEEDS_STOCK");
  const id = randomUUID();
  await connection.execute(`INSERT INTO ${wh("wh_part_allocations")} (id,master_panel_id,balance_id,qty,allocated_by) VALUES (?,?,?,?,?)`, [id, command.masterPanelId, context.balanceId, formatQuantity(quantity), actorId]);
  return { id, status: "ACTIVE" };
}

interface AllocationMovement {
  movementItemId: string; source: InventoryBalance; destination?: InventoryBalance; sourceQuantityBefore: string;
  quantity: string; movementType: string; actorId: string; partAllocationId?: string; destinationMasterPanelId?: number;
  destinationCarId?: string;
}

export async function followPartAllocationMovement(connection: PoolConnection, warehouseDb: string, coreDb: string, input: AllocationMovement) {
  const table = qualifyTable(warehouseDb, "wh_part_allocations");
  const [allocations] = await connection.query<RowDataPacket[]>(`SELECT a.*,p.car_id carId FROM ${table} a JOIN ${qualifyTable(coreDb, "master_panels")} p ON p.id=a.master_panel_id WHERE a.balance_id=? AND a.ended_at IS NULL ORDER BY a.id FOR UPDATE`, [input.source.id]);
  if (!allocations.length) {
    if (input.partAllocationId || input.destinationMasterPanelId) throw new InventoryError("INVENTORY_PART_ALLOCATION_NOT_FOUND", 404);
    return;
  }
  const quantity = parseQuantity(input.quantity), before = parseQuantity(input.sourceQuantityBefore);
  const allocated = allocations.reduce((sum, allocation) => sum + parseQuantity(String(allocation.qty)), 0n);
  const touchesAllocation=Boolean(input.partAllocationId)||quantity>before-allocated;
  if (!input.destination && touchesAllocation && input.movementType !== "INSTALLATION") throw new InventoryError("INVENTORY_PART_ALLOCATION_DISPOSITION_REQUIRES_RELEASE");
  if (!input.destination && touchesAllocation && !input.partAllocationId) throw new InventoryError("INVENTORY_PART_ALLOCATION_SELECTION_REQUIRED");
  let affected: Array<{ allocation: RowDataPacket; quantity: bigint }> = [];
  if (input.partAllocationId) {
    const allocation = allocations.find(row => row.id === input.partAllocationId);
    if (!allocation) throw new InventoryError("INVENTORY_PART_ALLOCATION_NOT_FOUND", 404);
    if (quantity > parseQuantity(String(allocation.qty))) throw new InventoryError("INVENTORY_PART_ALLOCATION_EXCEEDED");
    affected = [{ allocation, quantity }];
  } else if (quantity === before) affected = allocations.map(allocation => ({ allocation, quantity: parseQuantity(String(allocation.qty)) }));
  else if (quantity > before - allocated) throw new InventoryError("INVENTORY_PART_ALLOCATION_SELECTION_REQUIRED");
  if (!affected.length) return;
  if (input.movementType === "UNIT_TRANSFER" && (!input.destinationMasterPanelId || affected.length !== 1)) throw new InventoryError("INVENTORY_PART_ALLOCATION_DESTINATION_PANEL_REQUIRED");
  let targetPanel: RowDataPacket | undefined;
  if (input.destinationMasterPanelId) {
    const [panels] = await connection.query<RowDataPacket[]>(`SELECT id,car_id carId FROM ${qualifyTable(coreDb, "master_panels")} WHERE id=? FOR SHARE`, [input.destinationMasterPanelId]);
    targetPanel = panels[0];
    if (!targetPanel || !input.destination || affected.length !== 1) throw new InventoryError("INVENTORY_PART_ALLOCATION_DESTINATION_PANEL_REQUIRED");
    if (input.movementType === "UNIT_TRANSFER" ? targetPanel.carId !== input.destinationCarId : targetPanel.carId !== affected[0]!.allocation.carId) throw new InventoryError("INVENTORY_PART_ALLOCATION_UNIT_MISMATCH");
  }
  if (input.destination) {
    const [units] = await connection.query<RowDataPacket[]>(`SELECT COALESCE(p.current_car_id,c.car_id) carId FROM ${qualifyTable(warehouseDb, "wh_inventory_balances")} b LEFT JOIN ${qualifyTable(warehouseDb, "wh_inventory_items")} p ON p.id=b.inventory_item_id LEFT JOIN ${qualifyTable(warehouseDb, "wh_stock_card_items")} ci ON ci.id=b.stock_card_item_id LEFT JOIN ${qualifyTable(warehouseDb, "wh_stock_card")} c ON c.id=ci.stock_card_id WHERE b.id=?`, [input.destination.id]);
    const destinationCarId = input.movementType === "UNIT_TRANSFER" ? input.destinationCarId : units[0]?.carId;
    if (destinationCarId && affected.some(({ allocation }) => (targetPanel?.carId ?? allocation.carId) !== destinationCarId)) throw new InventoryError("INVENTORY_PART_ALLOCATION_UNIT_MISMATCH");
  }
  for (const { allocation, quantity: moved } of affected) {
    const remaining = parseQuantity(String(allocation.qty)) - moved;
    await connection.execute(`UPDATE ${table} SET ended_at=UTC_TIMESTAMP(3),allocation_status=?,closed_by=?,closed_movement_item_id=? WHERE id=?`, [input.destination ? remaining > 0n ? "SPLIT" : "MOVED" : "FULFILLED", input.actorId, input.movementItemId, allocation.id]);
    if (remaining > 0n) await connection.execute(`INSERT INTO ${table} (id,master_panel_id,balance_id,qty,allocated_by,parent_allocation_id,movement_item_id) VALUES (?,?,?,?,?,?,?)`, [randomUUID(), allocation.master_panel_id, input.source.id, formatQuantity(remaining), input.actorId, allocation.id, input.movementItemId]);
    if (input.destination) {
      const panelId = targetPanel?.id ?? allocation.master_panel_id;
      const [existing] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${table} WHERE balance_id=? AND master_panel_id=? AND ended_at IS NULL FOR UPDATE`, [input.destination.id, panelId]);
      if (existing.length) throw new InventoryError("INVENTORY_PART_ALLOCATION_DESTINATION_ALREADY_ACTIVE");
      await connection.execute(`INSERT INTO ${table} (id,master_panel_id,balance_id,qty,allocated_by,parent_allocation_id,movement_item_id) VALUES (?,?,?,?,?,?,?)`, [randomUUID(), panelId, input.destination.id, formatQuantity(moved), input.actorId, allocation.id, input.movementItemId]);
    }
  }
}

export async function reversePartAllocationMovement(connection: PoolConnection, warehouseDb: string, originalMovementId: string, reversalMovementId: string, actorId: string) {
  const table = qualifyTable(warehouseDb, "wh_part_allocations"), items = qualifyTable(warehouseDb, "wh_inventory_movement_items");
  const [parents] = await connection.query<RowDataPacket[]>(`SELECT a.*,i.item_id itemId,i.source_balance_id sourceId,i.destination_balance_id destinationId,i.base_qty movementQuantity FROM ${table} a JOIN ${items} i ON i.id=a.closed_movement_item_id WHERE i.movement_id=? ORDER BY a.id FOR UPDATE`, [originalMovementId]);
  const [reversalItems] = await connection.query<RowDataPacket[]>(`SELECT id,item_id,source_balance_id,destination_balance_id,base_qty,reversal_of_item_id FROM ${items} WHERE movement_id=? ORDER BY id`, [reversalMovementId]);
  const sourceIds = [...new Set(reversalItems.map(item => item.source_balance_id).filter(Boolean))];
  const [activeSources] = sourceIds.length ? await connection.query<RowDataPacket[]>(`SELECT id FROM ${table} WHERE balance_id IN (${sourceIds.map(() => "?").join(",")}) AND ended_at IS NULL ORDER BY id FOR UPDATE`, sourceIds) : [[] as RowDataPacket[]];
  const [children] = parents.length ? await connection.query<RowDataPacket[]>(`SELECT * FROM ${table} WHERE parent_allocation_id IN (${parents.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, parents.map(parent => parent.id)) : [[] as RowDataPacket[]];
  if (activeSources.some(source => !children.some(child => child.id === source.id))) throw new InventoryError("INVENTORY_PART_ALLOCATION_REVERSAL_COORDINATION_REQUIRED");
  if (!parents.length) return;
  if (parents.some(parent => !["MOVED", "SPLIT", "FULFILLED"].includes(parent.allocation_status)) || children.some(child => child.ended_at || child.allocation_status !== "ACTIVE")) throw new InventoryError("INVENTORY_PART_ALLOCATION_REVERSAL_COORDINATION_REQUIRED");
  for (const child of children) await connection.execute(`UPDATE ${table} SET ended_at=UTC_TIMESTAMP(3),allocation_status='REVERSED',closed_by=? WHERE id=?`, [actorId, child.id]);
  for (const parent of parents) {
    const matched = reversalItems.filter(item => item.reversal_of_item_id === parent.closed_movement_item_id && item.item_id === parent.itemId && item.source_balance_id === parent.destinationId && item.destination_balance_id === parent.sourceId && parseQuantity(String(item.base_qty)) === parseQuantity(String(parent.movementQuantity)));
    if (matched.length !== 1) throw new InventoryError("INVENTORY_PART_ALLOCATION_REVERSAL_COORDINATION_REQUIRED");
    const [existing] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${table} WHERE balance_id=? AND master_panel_id=? AND ended_at IS NULL FOR UPDATE`, [parent.balance_id, parent.master_panel_id]);
    if (existing.length) throw new InventoryError("INVENTORY_PART_ALLOCATION_REVERSAL_COORDINATION_REQUIRED");
    await connection.execute(`INSERT INTO ${table} (id,master_panel_id,balance_id,qty,allocated_by,parent_allocation_id,movement_item_id) VALUES (?,?,?,?,?,?,?)`, [randomUUID(), parent.master_panel_id, parent.balance_id, String(parent.qty), actorId, parent.id, matched[0]!.id]);
  }
  const balanceIds = [...new Set(parents.map(parent => parent.balance_id))];
  const [totals] = await connection.query<RowDataPacket[]>(`SELECT b.id,b.qty,CAST(SUM(a.qty) AS CHAR) allocated FROM ${qualifyTable(warehouseDb, "wh_inventory_balances")} b JOIN ${table} a ON a.balance_id=b.id AND a.ended_at IS NULL WHERE b.id IN (${balanceIds.map(() => "?").join(",")}) GROUP BY b.id,b.qty`, balanceIds);
  if (totals.some(row => parseQuantity(String(row.allocated)) > parseQuantity(String(row.qty)))) throw new InventoryError("INVENTORY_PART_ALLOCATION_REVERSAL_COORDINATION_REQUIRED");
}
