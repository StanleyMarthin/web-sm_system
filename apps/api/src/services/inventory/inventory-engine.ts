import { randomUUID, createHash } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { inventoryActorIdSchema, inventoryPostSchema, type InventoryPosition, type InventoryPostCommand } from "@smsystem/contracts/inventory";
import { qualifyTable } from "@/db/identifier";
import { documentHash, getBusinessOperationId } from "@/services/transactions/business-transaction";
import { parseQuantity, formatQuantity } from "@/services/transactions/decimal";
import {resolveCatalogQuantity,validateCatalogPosition,lockCatalogLocations,validateCatalogCapacity} from "./inventory-catalog.service";
import { followPartAllocationMovement, reversePartAllocationMovement } from "./inventory-part-allocations.service";

import {InventoryError} from "./inventory-error";
export {InventoryError} from "./inventory-error";

export interface InventoryBalance extends RowDataPacket {
  id: string;
  item_id: string;
  location_id: number;
  owner_party_id: string;
  custodian_party_id: string | null;
  condition_code: string;
  availability_state: string;
  inventory_item_id: string | null;
  stock_card_item_id: string | null;
  lot_id: string | null;
  qty: string;
  presence_active: number;
  row_version: string;
}

export interface InventoryPostingResult {
  movementId: string;
  items: Array<{ movementItemId: string; sourceBalanceId: string | null; destinationBalanceId: string | null }>;
}

interface AssemblyMember { parent_inventory_item_id: string; component_inventory_item_id: string }
export function assemblyPhysicalIds(rootId: string, members: AssemblyMember[]): string[] {
  if (members.some(member => member.component_inventory_item_id === rootId)) throw new InventoryError("INVENTORY_ASSEMBLY_ROOT_REQUIRED");
  const ids = new Set<string>(), pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (ids.has(id)) throw new InventoryError("INVENTORY_ASSEMBLY_CYCLE");
    ids.add(id);
    if (ids.size > 100) throw new InventoryError("INVENTORY_ASSEMBLY_SIZE_EXCEEDED");
    pending.push(...members.filter(member => member.parent_inventory_item_id === id).map(member => member.component_inventory_item_id));
  }
  return [...ids].sort();
}

export async function lockAssemblyGroup(connection: PoolConnection, rootId: string, warehouseDb = "sms_warehouse", requireStandard = true): Promise<InventoryBalance[]> {
  const wh = (table: string) => qualifyTable(warehouseDb, table);
  const [snapshot] = await connection.query<Array<RowDataPacket & AssemblyMember>>(`SELECT parent_inventory_item_id,component_inventory_item_id FROM ${wh("wh_assembly_members")} WHERE detached_at IS NULL ORDER BY id`);
  if(snapshot.some(member=>member.component_inventory_item_id===rootId))throw new InventoryError("INVENTORY_ASSEMBLY_ROOT_REQUIRED");
  const ids = assemblyPhysicalIds(rootId, snapshot), placeholders = ids.map(() => "?").join(",");
  const [physical] = await connection.query<RowDataPacket[]>(`SELECT id,item_id,item_type FROM ${wh("wh_inventory_items")} WHERE id IN (${placeholders}) ORDER BY id FOR UPDATE`, ids);
  if (physical.length !== ids.length) throw new InventoryError("INVENTORY_IDENTITY_NOT_FOUND", 404);
  const [members] = await connection.query<Array<RowDataPacket & AssemblyMember>>(`SELECT parent_inventory_item_id,component_inventory_item_id FROM ${wh("wh_assembly_members")} WHERE detached_at IS NULL AND (parent_inventory_item_id IN (${placeholders}) OR component_inventory_item_id IN (${placeholders})) ORDER BY id FOR UPDATE`,[...ids,...ids]);
  if (JSON.stringify(assemblyPhysicalIds(rootId, members)) !== JSON.stringify(ids)) throw new InventoryError("INVENTORY_ASSEMBLY_CHANGED");
  const [balances] = await connection.query<InventoryBalance[]>(`SELECT *,CAST(row_version AS CHAR) row_version FROM ${wh("wh_inventory_balances")} WHERE inventory_item_id IN (${placeholders}) AND presence_active=1 ORDER BY id FOR UPDATE`, ids);
  if (ids.length < 2 || balances.length !== ids.length || new Set(balances.map(balance => balance.inventory_item_id)).size !== ids.length) throw new InventoryError("INVENTORY_ASSEMBLY_INCOMPLETE");
  const first = balances[0];
  if (balances.some(balance => balance.owner_party_id !== first.owner_party_id || balance.custodian_party_id !== first.custodian_party_id || balance.location_id !== first.location_id)) throw new InventoryError("INVENTORY_ASSEMBLY_CUSTODY_MISMATCH");
  if (requireStandard) {
    const itemIds = [...new Set(physical.map(item => String(item.item_id)))].sort();
    const [standards] = await connection.query<RowDataPacket[]>(`SELECT parent_item_id,component_item_id,qty FROM ${wh("wh_item_components")} WHERE parent_item_id IN (${itemIds.map(() => "?").join(",")}) ORDER BY parent_item_id,component_item_id FOR SHARE`, itemIds);
    const byPhysical = new Map(balances.map(balance => [balance.inventory_item_id!, balance]));
    for (const parent of physical) {
      const expected = standards.filter(standard => standard.parent_item_id === parent.item_id), children = members.filter(member => member.parent_inventory_item_id === parent.id);
      if (!expected.length && children.length) throw new InventoryError("INVENTORY_ASSEMBLY_STANDARD_REQUIRED");
      const actual = new Map<string, bigint>();
      for (const child of children) {
        const balance = byPhysical.get(child.component_inventory_item_id);
        if (!balance) throw new InventoryError("INVENTORY_ASSEMBLY_INCOMPLETE");
        actual.set(balance.item_id, (actual.get(balance.item_id) ?? 0n) + parseQuantity(String(balance.qty)));
      }
      if (actual.size !== expected.length || expected.some(standard => actual.get(String(standard.component_item_id)) !== parseQuantity(String(standard.qty)))) throw new InventoryError("INVENTORY_ASSEMBLY_INCOMPLETE");
    }
  }
  return balances;
}

export function inventoryPositionKey(itemId: string, position: InventoryPosition): string {
  return createHash("sha256").update(JSON.stringify([
    itemId, position.locationId, position.ownerPartyId, position.custodianPartyId ?? null,
    position.conditionCode, position.availabilityState, position.inventoryItemId ?? null,
    position.stockCardItemId ?? null, position.lotId ?? null,
  ])).digest("hex");
}

export function positionFromBalance(balance: InventoryBalance): InventoryPosition {
  return {
    locationId: balance.location_id, ownerPartyId: balance.owner_party_id,
    custodianPartyId: balance.custodian_party_id, conditionCode: balance.condition_code,
    availabilityState: balance.availability_state as InventoryPosition["availabilityState"],
    inventoryItemId: balance.inventory_item_id, stockCardItemId: balance.stock_card_item_id,
    lotId: balance.lot_id,
  };
}

export function preservePhysicalPosition(source: InventoryBalance, destination: InventoryPosition): InventoryPosition {
  if (!source.inventory_item_id) return destination;
  const identity = { inventoryItemId: source.inventory_item_id, stockCardItemId: source.stock_card_item_id, lotId: source.lot_id };
  for (const key of ["inventoryItemId", "stockCardItemId", "lotId"] as const) {
    if (destination[key] !== undefined && destination[key] !== identity[key]) throw new InventoryError("INVENTORY_PHYSICAL_IDENTITY_MISMATCH");
  }
  return { ...destination, ...identity };
}

export async function getAvailability(connection: PoolConnection, balanceIds: string[], warehouseDb = "sms_warehouse") {
  if (!balanceIds.length) return [];
  const ids = [...new Set(balanceIds)].sort();
  const [rows] = await connection.query<Array<InventoryBalance & { reserved_qty: string; loan_qty: string; assembly_bound: number }>>(`
    SELECT b.*,CAST(b.row_version AS CHAR) AS row_version,
      CAST(COALESCE((SELECT SUM(mi.issued_qty-mi.consumed_qty-mi.returned_qty)
        FROM ${qualifyTable(warehouseDb, "wh_material_issues")} mi WHERE mi.balance_id=b.id),0) AS DECIMAL(18,6)) AS material_qty,
      CAST(COALESCE((SELECT SUM(r.reserved_qty-r.fulfilled_qty-r.released_qty)
        FROM ${qualifyTable(warehouseDb, "wh_reservations")} r
        WHERE r.balance_id=b.id AND r.status IN ('ACTIVE','PARTIAL') AND (r.expires_at IS NULL OR r.expires_at>UTC_TIMESTAMP(3))),0) AS DECIMAL(18,6)) AS reserved_qty,
      (b.inventory_item_id IS NULL OR EXISTS(SELECT 1 FROM ${qualifyTable(warehouseDb,"wh_inventory_items")} physical WHERE physical.id=b.inventory_item_id AND physical.is_active=1)) physical_active,
      EXISTS(SELECT 1 FROM ${qualifyTable(warehouseDb,"wh_inventory_lots")} lot WHERE lot.id=b.lot_id AND lot.expiry_date<UTC_DATE()) lot_expired,
      EXISTS(SELECT 1 FROM ${qualifyTable(warehouseDb,"wh_item_conditions")} condition_master WHERE condition_master.code=b.condition_code AND condition_master.is_active=1 AND condition_master.is_usable=1) condition_usable,
      (EXISTS(SELECT 1 FROM ${qualifyTable(warehouseDb,"wh_assembly_members")} a WHERE a.detached_at IS NULL
        AND (a.parent_inventory_item_id=b.inventory_item_id OR a.component_inventory_item_id=b.inventory_item_id)) OR
        EXISTS(SELECT 1 FROM ${qualifyTable(warehouseDb,"wh_item_components")} c WHERE c.parent_item_id=b.item_id)) AS assembly_bound
    FROM ${qualifyTable(warehouseDb, "wh_inventory_balances")} b
    WHERE b.id IN (${ids.map(() => "?").join(",")}) ORDER BY b.id`, ids);
  const [loanItems]=await connection.query<RowDataPacket[]>(`SELECT i.source_balance_id,i.destination_balance_id,i.base_qty,m.movement_type
    FROM (
      SELECT id FROM ${qualifyTable(warehouseDb,"wh_inventory_movement_items")} WHERE source_balance_id IN (${ids.map(()=>"?").join(",")})
      UNION DISTINCT
      SELECT id FROM ${qualifyTable(warehouseDb,"wh_inventory_movement_items")} WHERE destination_balance_id IN (${ids.map(()=>"?").join(",")})
    ) relevant JOIN ${qualifyTable(warehouseDb,"wh_inventory_movement_items")} i ON i.id=relevant.id
    JOIN ${qualifyTable(warehouseDb,"wh_inventory_movements")} m ON m.id=i.movement_id
    WHERE m.movement_type IN ('LOAN_ISSUE','LOAN_RETURN','CUSTODY_TRANSFER')
    AND (i.loan_id IN (SELECT id FROM ${qualifyTable(warehouseDb,"wh_loans")} WHERE status IN ('OPEN','PARTIAL'))
      OR i.id IN (SELECT issue_movement_item_id FROM ${qualifyTable(warehouseDb,"wh_loans")} WHERE status IN ('OPEN','PARTIAL') AND issue_movement_item_id IS NOT NULL))`,[...ids,...ids]);
  const [openingLoans]=await connection.query<RowDataPacket[]>(`SELECT baseline_balance_id,baseline_qty FROM ${qualifyTable(warehouseDb,"wh_loans")} WHERE baseline_balance_id IN (${ids.map(()=>"?").join(",")}) AND status IN ('OPEN','PARTIAL')`,ids);
  const loanQuantities=new Map<string,bigint>();
  for(const loan of openingLoans)loanQuantities.set(loan.baseline_balance_id,(loanQuantities.get(loan.baseline_balance_id)??0n)+parseQuantity(String(loan.baseline_qty)));
  for(const item of loanItems){
    const quantity=parseQuantity(String(item.base_qty));
    if(item.destination_balance_id&&["LOAN_ISSUE","CUSTODY_TRANSFER"].includes(item.movement_type))loanQuantities.set(item.destination_balance_id,(loanQuantities.get(item.destination_balance_id)??0n)+quantity);
    if(item.source_balance_id&&["LOAN_RETURN","CUSTODY_TRANSFER"].includes(item.movement_type))loanQuantities.set(item.source_balance_id,(loanQuantities.get(item.source_balance_id)??0n)-quantity);
  }
  return rows.map(row=>{
    const loan=loanQuantities.get(row.id)??0n;
    const material = parseQuantity(String(row.material_qty ?? "0"));
    return {...row,qty:formatQuantity(parseQuantity(String(row.qty))),reserved_qty:formatQuantity(parseQuantity(String(row.reserved_qty))),loan_qty:formatQuantity(loan),material_qty:formatQuantity(material),
      free_qty:Number(row.physical_active)!==1||Number(row.assembly_bound)===1||Number(row.lot_expired)===1||Number(row.condition_usable)!==1||row.availability_state!=="AVAILABLE"?"0.000000":formatQuantity(parseQuantity(String(row.qty))-parseQuantity(String(row.reserved_qty))-loan-material)};
  });
}

async function ensureDestination(connection: PoolConnection, itemId: string, position: InventoryPosition, warehouseDb: string) {
  const id = randomUUID();
  const table = qualifyTable(warehouseDb, "wh_inventory_balances");
  const key = inventoryPositionKey(itemId, position);
  const [conditions]=await connection.query<RowDataPacket[]>(`SELECT is_usable FROM ${qualifyTable(warehouseDb,"wh_item_conditions")} WHERE code=? AND is_active=1 FOR SHARE`,[position.conditionCode]);
  if(!conditions.length)throw new InventoryError("INVENTORY_CONDITION_NOT_FOUND",404);
  if(position.availabilityState==="AVAILABLE"&&!conditions[0].is_usable)throw new InventoryError("INVENTORY_CONDITION_NOT_USABLE");
  const [locations] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(warehouseDb, "wh_storage_locations")} WHERE id=? AND is_active=1`, [position.locationId]);
  if (!locations.length) throw new InventoryError("INVENTORY_LOCATION_NOT_FOUND", 404);
  for (const party of new Set([position.ownerPartyId, position.custodianPartyId].filter(Boolean))) {
    const [parties] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(warehouseDb, "wh_inventory_parties")} WHERE id=? AND is_active=1`, [party]);
    if (!parties.length) throw new InventoryError("INVENTORY_PARTY_NOT_FOUND", 404);
  }
  if (position.inventoryItemId) {
    const [physical] = await connection.query<RowDataPacket[]>(`SELECT item_id,stock_card_item_id FROM ${qualifyTable(warehouseDb, "wh_inventory_items")} WHERE id=?`, [position.inventoryItemId]);
    if (!physical.length || physical[0].item_id !== itemId || physical[0].stock_card_item_id !== (position.stockCardItemId ?? null)) throw new InventoryError("INVENTORY_IDENTITY_MISMATCH");
  }
  if (position.stockCardItemId) {
    const [details] = await connection.query<RowDataPacket[]>(`SELECT item_id FROM ${qualifyTable(warehouseDb, "wh_stock_card_items")} WHERE id=?`, [position.stockCardItemId]);
    if (!details.length || details[0].item_id !== itemId) throw new InventoryError("INVENTORY_CARD_ITEM_MISMATCH");
  }
  await connection.execute(`INSERT INTO ${table}
    (id,position_key,item_id,location_id,owner_party_id,custodian_party_id,condition_code,availability_state,
     inventory_item_id,stock_card_item_id,lot_id,qty,presence_active,row_version,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,0,0,0,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE id=id`,
  [id, key, itemId, position.locationId, position.ownerPartyId, position.custodianPartyId ?? null, position.conditionCode,
    position.availabilityState, position.inventoryItemId ?? null, position.stockCardItemId ?? null, position.lotId ?? null]);
  const [rows] = await connection.query<Array<RowDataPacket & { id: string }>>(`SELECT id FROM ${table} WHERE position_key=?`, [key]);
  if (!rows[0]) throw new InventoryError("INVENTORY_POSITION_NOT_FOUND");
  return rows[0].id;
}

async function replayMovement(connection: PoolConnection, id: string, warehouseDb: string): Promise<InventoryPostingResult> {
  const [items] = await connection.query<Array<RowDataPacket & { id: string; source_balance_id: string | null; destination_balance_id: string | null }>>(`
    SELECT id,source_balance_id,destination_balance_id FROM ${qualifyTable(warehouseDb, "wh_inventory_movement_items")} WHERE movement_id=? ORDER BY id`, [id]);
  return { movementId: id, items: items.map((item) => ({ movementItemId: item.id, sourceBalanceId: item.source_balance_id, destinationBalanceId: item.destination_balance_id })) };
}

// The caller owns the transaction so GR, handover and source-document updates commit with the ledger.
export async function postInventory(connection: PoolConnection, input: InventoryPostCommand, actorId: string, warehouseDb = "sms_warehouse", internal?: { assemblyRootId?: string; destinationCarId?: string; coreDb?: string; purchaseSource?: true }): Promise<InventoryPostingResult> {
  const command = inventoryPostSchema.parse(input);
  inventoryActorIdSchema.parse(actorId);
  const operationId = getBusinessOperationId(connection);
  if (!operationId) throw new InventoryError("INVENTORY_OPERATION_REQUIRED");
  const movements = qualifyTable(warehouseDb, "wh_inventory_movements");
  const hash = documentHash({ command, actorId });
  const [existing] = await connection.query<Array<RowDataPacket & { id: string; request_hash: string; operation_id: string | null }>>(`SELECT id,request_hash,operation_id FROM ${movements} WHERE business_event_key=? FOR UPDATE`, [command.businessEventKey]);
  if (existing[0]) {
    if (existing[0].request_hash !== hash || existing[0].operation_id !== null && String(existing[0].operation_id) !== operationId) throw new InventoryError("INVENTORY_EVENT_CONFLICT");
    return replayMovement(connection, existing[0].id, warehouseDb);
  }
  const itemIds=[...new Set(command.items.map(item=>item.itemId))].sort();
  const [canonicalMasters]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(warehouseDb,"wh_item_master")}
    WHERE id IN (${itemIds.map(()=>"?").join(",")}) AND is_active=1 AND canonical_item_id IS NULL ORDER BY id FOR SHARE`,itemIds);
  if(canonicalMasters.length!==itemIds.length)throw new InventoryError("INVENTORY_ITEM_NOT_FOUND",404);
  const quantitySnapshots=[];
  for(const item of command.items){const converted=await resolveCatalogQuantity(connection,warehouseDb,item.itemId,item.quantity,item.inputUomId);item.quantity=converted.quantity;quantitySnapshots.push(converted);}
  if (command.movementType === "REVERSAL" && !command.reversesMovementId) throw new InventoryError("INVENTORY_REVERSAL_REFERENCE_REQUIRED");
  if (command.movementType !== "REVERSAL" && command.reversesMovementId) throw new InventoryError("INVENTORY_REVERSAL_TYPE_REQUIRED");
  const reversedItemIds = command.movementType === "REVERSAL" ? await validateReversal(connection, command, warehouseDb) : [];
  let assemblyIds: Set<string> | undefined;
  if (internal?.assemblyRootId) {
    if (!["TRANSFER", "LOAN_ISSUE", "LOAN_RETURN"].includes(command.movementType)) throw new InventoryError("INVENTORY_ASSEMBLY_MOVEMENT_INVALID");
    const group = await lockAssemblyGroup(connection, internal.assemblyRootId, warehouseDb, command.movementType !== "LOAN_RETURN");
    const sourceById = new Map(group.map(balance => [balance.id, balance]));
    if (command.items.length !== group.length || new Set(command.items.map(item => item.sourceBalanceId)).size !== group.length ||
        command.items.some(item => !item.sourceBalanceId || !sourceById.has(item.sourceBalanceId) || !item.presenceMove ||
          parseQuantity(item.quantity) !== parseQuantity(String(sourceById.get(item.sourceBalanceId)!.qty)) || !item.destination) ||
        new Set(command.items.map(item => item.destination!.locationId)).size !== 1 ||
        new Set(command.items.map(item => item.destination!.custodianPartyId ?? null)).size !== 1) throw new InventoryError("INVENTORY_ASSEMBLY_MOVEMENT_INVALID");
    assemblyIds = new Set(group.map(balance => balance.inventory_item_id!));
  }
  const sourceIds = [...new Set(command.items.flatMap(item => item.sourceBalanceId ? [item.sourceBalanceId] : []))].sort();
  const [sourceIdentities] = sourceIds.length ? await connection.query<InventoryBalance[]>(`SELECT * FROM ${qualifyTable(warehouseDb, "wh_inventory_balances")} WHERE id IN (${sourceIds.map(() => "?").join(",")}) ORDER BY id`, sourceIds) : [[] as InventoryBalance[]];
  const catalogLocations=await lockCatalogLocations(connection,warehouseDb,[...sourceIdentities.map(row=>Number(row.location_id)),...command.items.flatMap(item=>item.destination?[item.destination.locationId]:[])]);
  const sourceById=new Map(sourceIdentities.map(row=>[row.id,row]));
  const capacityDeltas=command.items.flatMap(item=>[
    ...(item.sourceBalanceId&&sourceById.has(item.sourceBalanceId)?[{locationId:Number(sourceById.get(item.sourceBalanceId)!.location_id),itemId:item.itemId,quantity:formatQuantity(-parseQuantity(item.quantity)),presenceDelta:item.presenceMove?-1:0}]:[]),
    ...(item.destination?[{locationId:item.destination.locationId,itemId:item.itemId,quantity:item.quantity,presenceDelta:item.presenceMove?1:0}]:[]),
  ]);
  await validateCatalogCapacity(connection,warehouseDb,catalogLocations,capacityDeltas);
  for(const item of command.items)if(item.destination)await validateCatalogPosition(connection,warehouseDb,item.itemId,item.destination);
  const physicalIds = [...new Set([...sourceIdentities.flatMap(row => row.inventory_item_id ? [row.inventory_item_id] : []), ...command.items.flatMap(item => item.destination?.inventoryItemId ? [item.destination.inventoryItemId] : [])])].sort();
  if (physicalIds.length) {
    // Lock identities before positions so two receipts cannot create competing physical presence.
    const [identities] = await connection.query<RowDataPacket[]>(`SELECT id,is_active FROM ${qualifyTable(warehouseDb, "wh_inventory_items")} WHERE id IN (${physicalIds.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, physicalIds);
    if (identities.length !== physicalIds.length || command.movementType !== "REVERSAL" && identities.some(identity => Number(identity.is_active) !== 1)) throw new InventoryError("INVENTORY_NOT_AVAILABLE");
  }
  const movementId = randomUUID();
  try {
    await connection.execute(`INSERT INTO ${movements}
      (id,business_event_key,movement_type,request_hash,actor_id,occurred_at,posted_at,movement_status,reverses_movement_id,operation_id)
      VALUES (?,?,?,?,?,?,UTC_TIMESTAMP(3),'POSTED',?,?)`,
    [movementId, command.businessEventKey, command.movementType, hash, actorId,
      new Date(command.occurredAt ?? Date.now()).toISOString().slice(0, 23).replace("T", " "), command.reversesMovementId ?? null, operationId]);
  } catch (error) {
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") throw error;
    const [raced] = await connection.query<Array<RowDataPacket & { id: string; request_hash: string; operation_id: string | null }>>(`SELECT id,request_hash,operation_id FROM ${movements} WHERE business_event_key=? FOR UPDATE`, [command.businessEventKey]);
    if (!raced[0] || raced[0].request_hash !== hash || raced[0].operation_id !== null && String(raced[0].operation_id) !== operationId) throw new InventoryError("INVENTORY_EVENT_CONFLICT");
    return replayMovement(connection, raced[0].id, warehouseDb);
  }
  const destinationIds = new Map<number, string>();
  const orderedDestinations = command.items.map((item, index) => ({ item, index }))
    .filter(({ item }) => item.destination).sort((a, b) => inventoryPositionKey(a.item.itemId, a.item.destination!).localeCompare(inventoryPositionKey(b.item.itemId, b.item.destination!)));
  for (const { item, index } of orderedDestinations) destinationIds.set(index, await ensureDestination(connection, item.itemId, item.destination!, warehouseDb));
  const balanceIds = [...new Set([...command.items.map((item) => item.sourceBalanceId).filter((id): id is string => Boolean(id)), ...destinationIds.values()])].sort();
  const [locked] = await connection.query<InventoryBalance[]>(`SELECT *,CAST(row_version AS CHAR) AS row_version
    FROM ${qualifyTable(warehouseDb, "wh_inventory_balances")} WHERE id IN (${balanceIds.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, balanceIds);
  const balances = new Map(locked.map((balance) => [balance.id, balance]));
  const occurredAt = new Date(command.occurredAt ?? Date.now());
  if (occurredAt.getTime() > Date.now() + 1000) throw new InventoryError("INVENTORY_FUTURE_POSTING");
  if (balanceIds.length && command.movementType !== "ADJUSTMENT") {
    const [lateCounts] = await connection.query<RowDataPacket[]>(`SELECT id,adjustment_movement_id FROM ${qualifyTable(warehouseDb, "wh_stock_opname_items")} WHERE balance_id IN (${balanceIds.map(() => "?").join(",")}) AND counted_at>=? ORDER BY id FOR UPDATE`, [...balanceIds, occurredAt]);
    if (lateCounts.some(row => row.adjustment_movement_id)) throw new InventoryError("INVENTORY_LATE_POSTING_REQUIRES_RECONCILIATION");
    for (const count of lateCounts) await connection.execute(`UPDATE ${qualifyTable(warehouseDb, "wh_stock_opname_items")} SET verification_status='RECOUNT_REQUIRED' WHERE id=?`, [count.id]);
  }
  const result: InventoryPostingResult = { movementId, items: [] };
  for (const [index, item] of command.items.entries()) {
    const quantity = parseQuantity(item.quantity);
    const source = item.sourceBalanceId ? balances.get(item.sourceBalanceId) : undefined;
    const destinationId = destinationIds.get(index);
    const destination = destinationId ? balances.get(destinationId) : undefined;
    const sourceQuantityBefore = source ? String(source.qty) : "0";
    if ((item.sourceBalanceId && !source) || (destinationId && !destination)) throw new InventoryError("INVENTORY_BALANCE_NOT_FOUND", 404);
    if (item.materialIssueId && !source) throw new InventoryError("INVENTORY_MATERIAL_MOVEMENT_MISMATCH");
    if (source?.id === destination?.id) throw new InventoryError("INVENTORY_SAME_POSITION");
    if ([source, destination].some((balance) => balance && balance.item_id !== item.itemId)) throw new InventoryError("INVENTORY_ITEM_MISMATCH");
    if (["OPENING_BALANCE", "CUSTOMER_RECEIPT", "PURCHASE_RECEIPT"].includes(command.movementType) && source) throw new InventoryError("INVENTORY_RECEIPT_SOURCE_FORBIDDEN");
    if (["CONSUMPTION", "INSTALLATION", "SCRAP", "LOSS", "PURCHASE_RETURN", "CUSTOMER_RETURN"].includes(command.movementType) && (!source || destination)) throw new InventoryError("INVENTORY_DISPOSITION_LEGS_INVALID");
    if (["QC_DISPOSITION", "HANDOVER", "STORE", "TRANSFER", "LOAN_ISSUE", "LOAN_RETURN", "CUSTODY_TRANSFER", "UNIT_TRANSFER","VENDOR_DISPATCH","VENDOR_RETURN"].includes(command.movementType) && (!source || !destination)) throw new InventoryError("INVENTORY_TRANSFER_LEGS_REQUIRED");
    const purchaseHandover = source?.availability_state === "PENDING_HANDOVER" && command.movementType === "HANDOVER" && internal?.purchaseSource === true;
    if (source?.availability_state === "PENDING_HANDOVER" && !purchaseHandover && command.movementType !== "REVERSAL" && !(command.movementType === "PURCHASE_RETURN" && internal?.purchaseSource)) throw new InventoryError("INVENTORY_HANDOVER_REQUIRED");
    if (destination?.availability_state === "PENDING_HANDOVER" && command.movementType !== "REVERSAL" && !(internal?.purchaseSource && ["QC_DISPOSITION", "OPENING_BALANCE"].includes(command.movementType))) throw new InventoryError("INVENTORY_PURCHASE_COMMAND_REQUIRED");
    if (purchaseHandover && destination?.availability_state !== "AVAILABLE") throw new InventoryError("INVENTORY_HANDOVER_DESTINATION_INVALID");
    const [masters] = await connection.query<Array<RowDataPacket & { qc_required: number; tracking_policy: string }>>(`SELECT m.qc_required,m.tracking_policy,
      EXISTS(SELECT 1 FROM ${qualifyTable(warehouseDb, "wh_item_components")} c WHERE c.parent_item_id=m.id) AS assembly_standard
      FROM ${qualifyTable(warehouseDb, "wh_item_master")} m WHERE m.id=? AND m.is_active=1`, [item.itemId]);
    if (!masters[0]) throw new InventoryError("INVENTORY_ITEM_NOT_FOUND", 404);
    if (command.movementType === "PURCHASE_RECEIPT" && masters[0].qc_required && destination?.availability_state === "AVAILABLE") throw new InventoryError("INVENTORY_QC_HOLD_REQUIRED");
    if (source && !["REVERSAL", "PURCHASE_RETURN", "CUSTOMER_RETURN", "SCRAP", "VENDOR_RETURN", "QC_DISPOSITION"].includes(command.movementType) && source.availability_state !== "AVAILABLE" && !purchaseHandover && !(command.movementType==="VENDOR_DISPATCH"&&source.availability_state==="UNVERIFIED")) throw new InventoryError("INVENTORY_NOT_AVAILABLE");
    if(command.movementType==="VENDOR_DISPATCH"&&destination?.availability_state!=="HOLD")throw new InventoryError("INVENTORY_VENDOR_HOLD_REQUIRED");
    if (source && destination && source.availability_state !== destination.availability_state && !purchaseHandover && !["QC_DISPOSITION", "REVERSAL", "VENDOR_RETURN","VENDOR_DISPATCH"].includes(command.movementType)) throw new InventoryError("INVENTORY_AVAILABILITY_CHANGE_REQUIRES_QC");
    if (source && destination && source.owner_party_id !== destination.owner_party_id) throw new InventoryError("INVENTORY_OWNER_CHANGE_REQUIRES_POLICY");
    if (item.presenceMove && !(source?.inventory_item_id || destination?.inventory_item_id)) throw new InventoryError("INVENTORY_PRESENCE_REQUIRES_IDENTITY");
    if (source && destination && (source.inventory_item_id !== destination.inventory_item_id||source.lot_id!==destination.lot_id)) throw new InventoryError("INVENTORY_PHYSICAL_IDENTITY_MISMATCH");
    const physicalId = source?.inventory_item_id ?? destination?.inventory_item_id;
    if ((masters[0].tracking_policy !== "QUANTITY" || Number(masters[0].assembly_standard) === 1) && !physicalId) throw new InventoryError("INVENTORY_IDENTITY_REQUIRED");
    if (physicalId) {
      const [physical] = await connection.query<RowDataPacket[]>(`SELECT item_type FROM ${qualifyTable(warehouseDb, "wh_inventory_items")} WHERE id=?`, [physicalId]);
      if (!physical[0]) throw new InventoryError("INVENTORY_IDENTITY_MISMATCH");
      if (physical[0].item_type === "INDIVIDUAL" && (quantity !== 1000000n || !item.presenceMove)) throw new InventoryError("INVENTORY_INDIVIDUAL_QUANTITY");
      if (source && !source.presence_active) throw new InventoryError("INVENTORY_PRESENCE_NOT_ACTIVE");
      if (source && destination && !item.presenceMove) throw new InventoryError("INVENTORY_IDENTITY_CANNOT_SPLIT");
      if (!source && !item.presenceMove) throw new InventoryError("INVENTORY_RECEIPT_PRESENCE_REQUIRED");
      if (item.presenceMove && destination?.presence_active) throw new InventoryError("INVENTORY_PRESENCE_ALREADY_ACTIVE");
      if (item.presenceMove && destination) {
        const [active] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(warehouseDb, "wh_inventory_balances")} WHERE inventory_item_id=? AND presence_active=1 FOR UPDATE`, [physicalId]);
        if (active.some(row => row.id !== source?.id)) throw new InventoryError("INVENTORY_PRESENCE_ALREADY_ACTIVE");
      }
      const [assemblies] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(warehouseDb, "wh_assembly_members")} WHERE (parent_inventory_item_id=? OR component_inventory_item_id=?) AND detached_at IS NULL LIMIT 1`, [physicalId, physicalId]);
      const [standards] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(warehouseDb, "wh_item_components")} WHERE parent_item_id=? LIMIT 1`, [item.itemId]);
      if (source && (assemblies.length || standards.length && command.movementType !== "QC_DISPOSITION") && !assemblyIds?.has(physicalId)) throw new InventoryError("INVENTORY_ASSEMBLY_GROUP_COMMAND_REQUIRED");
    }
    if (quantity === 0n) {
      const physicalId = source?.inventory_item_id ?? destination?.inventory_item_id;
      const [physical] = await connection.query<RowDataPacket[]>(`SELECT item_type FROM ${qualifyTable(warehouseDb, "wh_inventory_items")} WHERE id=?`, [physicalId]);
      if (physical[0]?.item_type !== "CONTAINER") throw new InventoryError("INVENTORY_ZERO_ONLY_CONTAINER");
    }
    if (item.presenceMove && source && (!source.presence_active || parseQuantity(String(source.qty)) !== quantity)) throw new InventoryError("INVENTORY_PRESENCE_QUANTITY_MISMATCH");
    if (source) {
      const [availability] = await getAvailability(connection, [source.id], warehouseDb);
      let free = assemblyIds?.has(source.inventory_item_id!) || purchaseHandover || source.availability_state !== "AVAILABLE" && ["QC_DISPOSITION","PURCHASE_RETURN","CUSTOMER_RETURN","SCRAP","VENDOR_RETURN","REVERSAL","VENDOR_DISPATCH"].includes(command.movementType)
        ? parseQuantity(source.qty)-parseQuantity(availability.reserved_qty)-parseQuantity(availability.loan_qty)-parseQuantity(availability.material_qty)
        : parseQuantity(availability.free_qty);
      if (item.materialIssueId) {
        const [issues] = await connection.query<RowDataPacket[]>(`SELECT balance_id,issued_qty-consumed_qty-returned_qty AS remaining
          FROM ${qualifyTable(warehouseDb,"wh_material_issues")} WHERE id=? AND transaction_item_id=? FOR UPDATE`, [item.materialIssueId,item.transactionItemId]);
        if (!issues[0] || issues[0].balance_id !== source.id || !["CONSUMPTION","STORE"].includes(command.movementType) ||
            command.movementType === "CONSUMPTION" && !item.materialUsageId || command.movementType === "STORE" && item.materialUsageId) throw new InventoryError("INVENTORY_MATERIAL_MOVEMENT_MISMATCH");
        const allocated = parseQuantity(String(issues[0].remaining));
        if (quantity > allocated) throw new InventoryError("INVENTORY_MATERIAL_QUANTITY_EXCEEDED");
        free += allocated;
      }
      if(item.loanId) {
        const [loan] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(warehouseDb,"wh_loans")} WHERE id=? AND transaction_item_id=? AND status IN ('OPEN','PARTIAL') FOR UPDATE`,[item.loanId,item.transactionItemId]);
        if(!loan.length || !["LOAN_RETURN","CUSTODY_TRANSFER","REVERSAL"].includes(command.movementType)) throw new InventoryError("INVENTORY_LOAN_MOVEMENT_MISMATCH");
        const [allocations] = await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(CASE WHEN i.destination_balance_id=? AND m.movement_type IN ('LOAN_ISSUE','CUSTODY_TRANSFER') THEN i.base_qty ELSE 0 END)-SUM(CASE WHEN i.source_balance_id=? AND m.movement_type IN ('LOAN_RETURN','CUSTODY_TRANSFER') THEN i.base_qty ELSE 0 END),0) quantity FROM ${qualifyTable(warehouseDb,"wh_inventory_movement_items")} i JOIN ${qualifyTable(warehouseDb,"wh_inventory_movements")} m ON m.id=i.movement_id JOIN ${qualifyTable(warehouseDb,"wh_loans")} l ON i.loan_id=l.id OR i.id=l.issue_movement_item_id WHERE l.id=?`,[source.id,source.id,item.loanId]);
        const [opening]=await connection.query<RowDataPacket[]>(`SELECT baseline_balance_id,baseline_qty FROM ${qualifyTable(warehouseDb,"wh_loans")} WHERE id=?`,[item.loanId]);
        const baseline=opening[0]?.baseline_balance_id===source.id?parseQuantity(String(opening[0].baseline_qty)):0n;
        const allocation=parseQuantity(String(allocations[0].quantity))+baseline;
        if(quantity>allocation) throw new InventoryError("INVENTORY_LOAN_ALLOCATION_EXCEEDED");
        free+=allocation;
      }
      if (item.reservationId) {
        const [reservations] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${qualifyTable(warehouseDb, "wh_reservations")} WHERE id=? FOR UPDATE`, [item.reservationId]);
        const reservation = reservations[0];
        if (!reservation || reservation.balance_id !== source.id || reservation.transaction_item_id !== item.transactionItemId || !["ACTIVE", "PARTIAL"].includes(reservation.status) || reservation.expires_at && new Date(reservation.expires_at).getTime() <= Date.now()) throw new InventoryError("INVENTORY_RESERVATION_MISMATCH");
        const outstanding = parseQuantity(String(reservation.reserved_qty)) - parseQuantity(String(reservation.fulfilled_qty)) - parseQuantity(String(reservation.released_qty));
        if (quantity > outstanding) throw new InventoryError("INVENTORY_RESERVATION_EXCEEDED");
        free += outstanding;
        await connection.execute(`UPDATE ${qualifyTable(warehouseDb, "wh_reservations")} SET fulfilled_qty=fulfilled_qty+?,status=? WHERE id=?`,
          [formatQuantity(quantity), quantity === outstanding ? "FULFILLED" : "PARTIAL", item.reservationId]);
      }
      if (quantity > free || quantity > parseQuantity(String(source.qty))) throw new InventoryError("INVENTORY_INSUFFICIENT_AVAILABLE");
      source.qty = formatQuantity(parseQuantity(String(source.qty)) - quantity);
      source.presence_active = item.presenceMove ? 0 : source.presence_active;
      source.row_version = (BigInt(source.row_version) + 1n).toString();
      await connection.execute(`UPDATE ${qualifyTable(warehouseDb, "wh_inventory_balances")} SET qty=?,presence_active=?,row_version=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [source.qty, source.presence_active, source.row_version, source.id]);
    }
    if (destination) {
      destination.qty = formatQuantity(parseQuantity(String(destination.qty)) + quantity);
      destination.presence_active = item.presenceMove ? 1 : destination.presence_active;
      destination.row_version = (BigInt(destination.row_version) + 1n).toString();
      await connection.execute(`UPDATE ${qualifyTable(warehouseDb, "wh_inventory_balances")} SET qty=?,presence_active=?,row_version=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [destination.qty, destination.presence_active, destination.row_version, destination.id]);
    }
    const movementItemId = randomUUID();
    await connection.execute(`INSERT INTO ${qualifyTable(warehouseDb, "wh_inventory_movement_items")}
      (id,movement_id,item_id,source_balance_id,destination_balance_id,base_qty,presence_move,
       source_version_after,destination_version_after,transaction_item_id,loan_id,material_usage_id,source_presence_after,destination_presence_after,material_issue_id,substitution_approval_id,input_quantity,input_uom_id,conversion_factor,reservation_id,reversal_of_item_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [movementItemId, movementId, item.itemId, source?.id ?? null, destination?.id ?? null, formatQuantity(quantity), item.presenceMove ? 1 : 0,
      source?.row_version ?? null, destination?.row_version ?? null, item.transactionItemId ?? null, item.loanId ?? null, item.materialUsageId ?? null, source?.presence_active ?? null, destination?.presence_active ?? null,item.materialIssueId ?? null,item.substitutionApprovalId ?? null,quantitySnapshots[index].inputQuantity,quantitySnapshots[index].inputUomId,quantitySnapshots[index].conversionFactor,item.reservationId ?? null,reversedItemIds[index] ?? null]);
    if (source && command.movementType !== "REVERSAL") await followPartAllocationMovement(connection, warehouseDb, internal?.coreDb ?? "sms_db", {
      movementItemId, source, destination, sourceQuantityBefore, quantity: formatQuantity(quantity), movementType: command.movementType,
      actorId, partAllocationId: item.partAllocationId, destinationMasterPanelId: item.destinationMasterPanelId, destinationCarId: internal?.destinationCarId,
    });
    else if (!source && (item.partAllocationId || item.destinationMasterPanelId)) throw new InventoryError("INVENTORY_PART_ALLOCATION_SOURCE_REQUIRED");
    result.items.push({ movementItemId, sourceBalanceId: source?.id ?? null, destinationBalanceId: destination?.id ?? null });
  }
  if (command.movementType === "REVERSAL") await reversePartAllocationMovement(connection, warehouseDb, command.reversesMovementId!, movementId, actorId);
  return result;
}

async function validateReversal(connection: PoolConnection, command: ReturnType<typeof inventoryPostSchema.parse>, warehouseDb: string) {
  const [headers] = await connection.query<RowDataPacket[]>(`SELECT movement_status,movement_type FROM ${qualifyTable(warehouseDb, "wh_inventory_movements")} WHERE id=? FOR UPDATE`, [command.reversesMovementId]);
  if (headers[0]?.movement_status !== "POSTED" || headers[0]?.movement_type === "REVERSAL") throw new InventoryError("INVENTORY_REVERSAL_NOT_ALLOWED");
  const [prior] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(warehouseDb, "wh_inventory_movements")} WHERE reverses_movement_id=? FOR UPDATE`, [command.reversesMovementId]);
  if (prior.length) throw new InventoryError("INVENTORY_ALREADY_REVERSED");
  const [replacementLinks]=await connection.query<RowDataPacket[]>(`SELECT r.id FROM ${qualifyTable(warehouseDb,"wh_part_replacements")} r WHERE r.disposition_movement_id=? OR EXISTS(SELECT 1 FROM ${qualifyTable(warehouseDb,"wh_inventory_movement_items")} i WHERE i.movement_id=? AND i.id IN (r.old_receipt_item_id,r.new_installation_item_id)) LIMIT 1`,[command.reversesMovementId,command.reversesMovementId]);
  if(replacementLinks.length)throw new InventoryError("INVENTORY_REPLACEMENT_REVERSAL_COORDINATION_REQUIRED");
  const [items] = await connection.query<RowDataPacket[]>(`SELECT i.*,b.position_key AS original_source_key FROM ${qualifyTable(warehouseDb, "wh_inventory_movement_items")} i LEFT JOIN ${qualifyTable(warehouseDb, "wh_inventory_balances")} b ON b.id=i.source_balance_id WHERE i.movement_id=? ORDER BY i.id`, [command.reversesMovementId]);
  const actual = command.items.map(item => documentHash({ itemId:item.itemId, quantity:formatQuantity(parseQuantity(item.quantity)), source:item.sourceBalanceId ?? null, destination:item.destination ? inventoryPositionKey(item.itemId,item.destination) : null, presence:Boolean(item.presenceMove), request:item.transactionItemId ?? null, loan:item.loanId ?? null, usage:item.materialUsageId ?? null, materialIssue:item.materialIssueId ?? null,substitution:item.substitutionApprovalId ?? null }));
  const expected = items.map(item => documentHash({ itemId:item.item_id, quantity:formatQuantity(parseQuantity(String(item.base_qty))), source:item.destination_balance_id, destination:item.original_source_key, presence:Boolean(item.presence_move), request:item.transaction_item_id, loan:item.loan_id, usage:item.material_usage_id,materialIssue:item.material_issue_id ?? null,substitution:item.substitution_approval_id ?? null }));
  const remaining = expected.map((hash,index)=>({hash,id:String(items[index].id)}));
  const matched = actual.map(hash=>{
    const index=remaining.findIndex(item=>item.hash===hash);
    if(index<0)throw new InventoryError("INVENTORY_REVERSAL_CONTENT_MISMATCH");
    return remaining.splice(index,1)[0]!.id;
  });
  if(remaining.length)throw new InventoryError("INVENTORY_REVERSAL_CONTENT_MISMATCH");
  return matched;
}

export async function reverseInventory(connection: PoolConnection, movementId: string, businessEventKey: string, actorId: string, warehouseDb = "sms_warehouse") {
  const [headers] = await connection.query<RowDataPacket[]>(`SELECT movement_status,movement_type FROM ${qualifyTable(warehouseDb, "wh_inventory_movements")} WHERE id=? FOR UPDATE`, [movementId]);
  if (headers[0]?.movement_status !== "POSTED" || headers[0]?.movement_type === "REVERSAL") throw new InventoryError("INVENTORY_REVERSAL_NOT_ALLOWED");
  const [items] = await connection.query<Array<RowDataPacket & { source_balance_id: string | null; destination_balance_id: string | null; item_id: string; base_qty: string; presence_move: number }>>(`
    SELECT * FROM ${qualifyTable(warehouseDb, "wh_inventory_movement_items")} WHERE movement_id=? ORDER BY id`, [movementId]);
  const originalSources = [...new Set(items.map((item) => item.source_balance_id).filter(Boolean))];
  const [positions] = originalSources.length ? await connection.query<InventoryBalance[]>(`SELECT * FROM ${qualifyTable(warehouseDb, "wh_inventory_balances")} WHERE id IN (${originalSources.map(() => "?").join(",")})`, originalSources) : [[] as InventoryBalance[]];
  const byId = new Map(positions.map((position) => [position.id, position]));
  return postInventory(connection, { businessEventKey, movementType: "REVERSAL", reversesMovementId: movementId,
    items: items.map((item) => ({ itemId: item.item_id, quantity: String(item.base_qty), sourceBalanceId: item.destination_balance_id,
      destination: item.source_balance_id ? positionFromBalance(byId.get(item.source_balance_id)!) : null,
      presenceMove: Boolean(item.presence_move),
      ...(item.transaction_item_id ? { transactionItemId: item.transaction_item_id } : {}),
      ...(item.loan_id ? { loanId: item.loan_id } : {}),
      ...(item.material_usage_id ? { materialUsageId: item.material_usage_id } : {}),
      ...(item.material_issue_id ? { materialIssueId: item.material_issue_id } : {}),
      ...(item.substitution_approval_id ? { substitutionApprovalId: item.substitution_approval_id } : {}),
    })) }, actorId, warehouseDb);
}
