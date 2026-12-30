import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { InventoryCatalogCommand } from "../../../../../packages/contracts/src/inventory/catalog";
import type { InventoryCommandResult, InventoryPosition } from "@smsystem/contracts/inventory";
import { permissionCodes } from "@smsystem/permissions";
import { qualifyTable } from "@/db/identifier";
import { formatDecimal, formatQuantity, parseDecimal, parseQuantity } from "@/services/transactions/decimal";
import { InventoryError } from "./inventory-error";

export class InventoryCatalogError extends InventoryError {}
export const catalogCommandPermission = {
  REGISTER_PARTY: permissionCodes.warehouseStockCardManage,
  SAVE_ITEM_GROUP: permissionCodes.warehouseStockCardManage,
  SAVE_ITEM_CATEGORY: permissionCodes.warehouseStockCardManage,
  SET_ITEM_CLASSIFICATION: permissionCodes.warehouseStockCardManage,
  SAVE_ITEM_CONDITION: permissionCodes.warehouseStockCardManage,
  MAP_ITEM_PANEL: permissionCodes.warehouseStockCardManage,
  SET_ITEM_ALTERNATIVE: permissionCodes.warehouseStockCardManage,
  SAVE_UOM: permissionCodes.warehouseStockCardManage,
  SET_ITEM_UOM_CONVERSION: permissionCodes.warehouseStockCardManage,
  CREATE_LOT: permissionCodes.warehouseStockCardManage,
  CONFIGURE_LOCATION_CAPACITY: permissionCodes.warehouseLocationManage,
} as const;

export async function applyInventoryCatalog(connection: PoolConnection, warehouseDb: string, command: InventoryCatalogCommand, actorId: string, coreDb = "sms_db", purchaseDb = "sms_purchase", clientDb = "sms_client"): Promise<InventoryCommandResult> {
  const wh = (table: string) => qualifyTable(warehouseDb, table);
  if (command.action === "REGISTER_PARTY") {
    if (command.partyType === "DIVISION" && !/^[1-9]\d{0,9}$/u.test(command.referenceId)) throw new InventoryCatalogError("INVENTORY_PARTY_REFERENCE_INVALID", 400);
    const definitions = {
      EMPLOYEE: { table: qualifyTable(coreDb,"sm_employee"), id: "employee_id", name: "full_name", column: "employee_id", active: " AND is_active=1" },
      CUSTOMER: { table: qualifyTable(clientDb,"sm_portal_accounts"), id: "id", name: "owner_name", column: "customer_account_id", active: " AND is_active=1" },
      DIVISION: { table: qualifyTable(coreDb,"sm_divisi"), id: "id", name: "name", column: "division_id", active: "" },
      VENDOR: { table: qualifyTable(purchaseDb,"pur_vendors"), id: "id", name: "vendor_name", column: "vendor_id", active: " AND is_active=1" },
    } as const;
    const definition = definitions[command.partyType];
    const [native] = await connection.query<RowDataPacket[]>(`SELECT ${definition.id} id,${definition.name} name FROM ${definition.table} WHERE ${definition.id}=?${definition.active} FOR UPDATE`, [command.referenceId]);
    if (!native[0]) throw new InventoryCatalogError("INVENTORY_PARTY_REFERENCE_NOT_FOUND", 404);
    const [existing] = await connection.query<RowDataPacket[]>(`SELECT id,party_type FROM ${wh("wh_inventory_parties")} WHERE ${definition.column}=? FOR UPDATE`, [native[0].id]);
    if (existing[0] && existing[0].party_type !== command.partyType) throw new InventoryCatalogError("INVENTORY_PARTY_REFERENCE_INVALID", 409);
    const id = String(existing[0]?.id ?? randomUUID());
    if (existing[0]) await connection.execute(`UPDATE ${wh("wh_inventory_parties")} SET name=?,is_active=1,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [native[0].name,id]);
    else await connection.execute(`INSERT INTO ${wh("wh_inventory_parties")} (id,party_type,${definition.column},name,is_active,created_at,updated_at) VALUES (?,?,?,?,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`, [id,command.partyType,native[0].id,native[0].name]);
    return { id, status: "REGISTERED" };
  }
  if (command.action === "SAVE_ITEM_GROUP" || command.action === "SAVE_ITEM_CATEGORY") {
    const table = wh(command.action === "SAVE_ITEM_GROUP" ? "wh_item_groups" : "wh_item_categories");
    await connection.execute(`INSERT INTO ${table} (id,code,name,is_active) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),is_active=VALUES(is_active)`, [randomUUID(), command.code, command.name, command.active ? 1 : 0]);
    const [saved] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${table} WHERE code=?`, [command.code]);
    return { id: String(saved[0]!.id), status: command.active ? "ACTIVE" : "INACTIVE" };
  }
  if (command.action === "SAVE_ITEM_CONDITION") {
    await connection.execute(`INSERT INTO ${wh("wh_item_conditions")} (code,name,is_active,is_usable) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),is_active=VALUES(is_active),is_usable=VALUES(is_usable)`, [command.code, command.name, command.active ? 1 : 0, command.usable ? 1 : 0]);
    return { id: command.code, status: command.active ? "ACTIVE" : "INACTIVE" };
  }
  if (command.action === "SET_ITEM_CLASSIFICATION" || command.action === "MAP_ITEM_PANEL" || command.action === "SET_ITEM_ALTERNATIVE") {
    const ids = command.action === "SET_ITEM_ALTERNATIVE" ? [...new Set([command.itemId, command.alternativeItemId])].sort() : [command.itemId];
    const [items] = await connection.query<RowDataPacket[]>(`SELECT id,document_version,item_category,uom FROM ${wh("wh_item_master")} WHERE id IN (${ids.map(() => "?").join(",")}) AND is_active=1 AND canonical_item_id IS NULL ORDER BY id FOR UPDATE`, ids);
    if (items.length !== ids.length) throw new InventoryCatalogError("INVENTORY_ITEM_NOT_FOUND", 404);
    if (command.action === "SET_ITEM_CLASSIFICATION") {
      if (Number(items[0]!.document_version) !== command.expectedVersion) throw new InventoryCatalogError("INVENTORY_DOCUMENT_CHANGED");
      if (command.groupId) { const [groups] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${wh("wh_item_groups")} WHERE id=? AND is_active=1 FOR SHARE`, [command.groupId]); if (!groups[0]) throw new InventoryCatalogError("INVENTORY_ITEM_GROUP_NOT_FOUND", 404); }
      if (command.categoryId) { const [categories] = await connection.query<RowDataPacket[]>(`SELECT code FROM ${wh("wh_item_categories")} WHERE id=? AND is_active=1 FOR SHARE`, [command.categoryId]); if (!categories[0] || categories[0].code !== items[0]!.item_category) throw new InventoryCatalogError("INVENTORY_ITEM_CATEGORY_MISMATCH"); }
      await connection.execute(`UPDATE ${wh("wh_item_master")} SET item_group_id=?,category_id=?,document_version=document_version+1 WHERE id=?`, [command.groupId, command.categoryId, command.itemId]);
      return { id: command.itemId, status: "CLASSIFIED", version: command.expectedVersion + 1 };
    }
    if (command.action === "MAP_ITEM_PANEL") {
      const [panels] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(coreDb, "master_panels")} WHERE id=? FOR SHARE`, [command.masterPanelId]);
      if (!panels[0]) throw new InventoryCatalogError("INVENTORY_MASTER_PANEL_NOT_FOUND", 404);
      await connection.execute(`INSERT INTO ${wh("wh_item_panel_mapping")} (id,item_id,master_panel_id,compatibility_type,verification_status,verified_by,verified_at) VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE compatibility_type=VALUES(compatibility_type),verification_status=VALUES(verification_status),verified_by=VALUES(verified_by),verified_at=VALUES(verified_at)`, [randomUUID(), command.itemId, command.masterPanelId, command.compatibilityType, command.verified ? "VERIFIED" : "UNVERIFIED", command.verified ? actorId : null, command.verified ? new Date() : null]);
      const [saved] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${wh("wh_item_panel_mapping")} WHERE item_id=? AND master_panel_id=?`, [command.itemId, command.masterPanelId]);
      return { id: String(saved[0]!.id), status: command.verified ? "VERIFIED" : "UNVERIFIED" };
    }
    if (command.itemId === command.alternativeItemId) throw new InventoryCatalogError("INVENTORY_SUBSTITUTION_SAME_ITEM");
    if (items.some(item => item.uom !== items[0]!.uom)) throw new InventoryCatalogError("INVENTORY_SUBSTITUTION_UNIT_MISMATCH");
    await connection.execute(`INSERT INTO ${wh("wh_item_alternatives")} (id,item_id,alternative_item_id,is_active,notes,configured_by) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE is_active=VALUES(is_active),notes=VALUES(notes),configured_by=VALUES(configured_by)`, [randomUUID(), command.itemId, command.alternativeItemId, command.active ? 1 : 0, command.notes, actorId]);
    const [saved] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${wh("wh_item_alternatives")} WHERE item_id=? AND alternative_item_id=?`, [command.itemId, command.alternativeItemId]);
    return { id: String(saved[0]!.id), status: command.active ? "ACTIVE" : "INACTIVE" };
  }
  if (command.action === "SAVE_UOM") {
    const [existing] = await connection.query<RowDataPacket[]>(`SELECT id,dimension,decimal_allowed FROM ${wh("wh_uom")} WHERE code=? FOR UPDATE`, [command.code]);
    if (existing[0] && (existing[0].dimension !== command.dimension || Boolean(existing[0].decimal_allowed) !== command.decimalAllowed)) throw new InventoryCatalogError("INVENTORY_UOM_DEFINITION_IMMUTABLE");
    const id = existing[0]?.id ?? randomUUID();
    await connection.execute(`INSERT INTO ${wh("wh_uom")} (id,code,name,dimension,decimal_allowed,is_active,created_by) VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),is_active=VALUES(is_active)`, [id, command.code, command.name, command.dimension, command.decimalAllowed ? 1 : 0, command.active ? 1 : 0, actorId]);
    const [saved] = await connection.query<RowDataPacket[]>(`SELECT id,dimension,decimal_allowed FROM ${wh("wh_uom")} WHERE code=? FOR UPDATE`, [command.code]);
    if (saved[0]!.dimension !== command.dimension || Boolean(saved[0]!.decimal_allowed) !== command.decimalAllowed) throw new InventoryCatalogError("INVENTORY_UOM_DEFINITION_IMMUTABLE");
    return { id: String(saved[0]!.id), status: command.active ? "ACTIVE" : "INACTIVE" };
  }
  if (command.action === "CREATE_LOT" || command.action === "SET_ITEM_UOM_CONVERSION") {
    const [items] = await connection.query<RowDataPacket[]>(`SELECT id,uom FROM ${wh("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR UPDATE`, [command.itemId]);
    if (!items[0]) throw new InventoryCatalogError("INVENTORY_ITEM_NOT_FOUND", 404);
    if (command.action === "CREATE_LOT") {
      if (command.manufacturedDate && command.expiryDate && command.expiryDate < command.manufacturedDate) throw new InventoryCatalogError("INVENTORY_LOT_DATE_INVALID", 400);
      const id = randomUUID();
      await connection.execute(`INSERT INTO ${wh("wh_inventory_lots")} (id,item_id,lot_number,manufactured_date,expiry_date,created_by) VALUES (?,?,?,?,?,?)`, [id, command.itemId, command.lotNumber, command.manufacturedDate ?? null, command.expiryDate ?? null, actorId]);
      return { id, status: "RECORDED" };
    }
    const [units] = await connection.query<RowDataPacket[]>(`SELECT id,code,dimension FROM ${wh("wh_uom")} WHERE (id=? OR code=?) AND is_active=1 ORDER BY id FOR SHARE`, [command.alternativeUomId, items[0].uom]);
    const alternative = units.find(row => row.id === command.alternativeUomId), base = units.find(row => String(row.code).toUpperCase() === String(items[0].uom ?? "").toUpperCase());
    if (!alternative || !base) throw new InventoryCatalogError("INVENTORY_UOM_NOT_CONFIGURED");
    if (base.id === alternative.id || base.dimension !== alternative.dimension) throw new InventoryCatalogError("INVENTORY_UOM_DIMENSION_MISMATCH");
    const factor = parseDecimal(command.factor, 10);
    if (factor <= 0n) throw new InventoryCatalogError("INVENTORY_UOM_FACTOR_INVALID", 400);
    const id = randomUUID();
    await connection.execute(`INSERT INTO ${wh("wh_item_uom_conversions")} (id,item_id,alternative_uom_id,factor,updated_by) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE factor=VALUES(factor),updated_by=VALUES(updated_by)`, [id, command.itemId, command.alternativeUomId, formatDecimal(factor, 10), actorId]);
    const [saved] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${wh("wh_item_uom_conversions")} WHERE item_id=? AND alternative_uom_id=?`, [command.itemId, command.alternativeUomId]);
    return { id: String(saved[0]!.id), status: "CONFIGURED" };
  }
  const location = (await lockCatalogLocations(connection, warehouseDb, [command.locationId])).get(command.locationId)!;
  if (Number(location.capacity_version) !== command.expectedVersion) throw new InventoryCatalogError("INVENTORY_LOCATION_CHANGED");
  if (command.parentLocationId !== undefined && command.parentLocationId !== null) {
    const seen = new Set([command.locationId]); let parent: number | null = command.parentLocationId;
    while (parent !== null) {
      if (seen.has(parent) || seen.size > 100) throw new InventoryCatalogError("INVENTORY_LOCATION_CYCLE");
      seen.add(parent);
      const parentRows: RowDataPacket[] = (await connection.query<RowDataPacket[]>(`SELECT id,parent_location_id FROM ${wh("wh_storage_locations")} WHERE id=? AND is_active=1 FOR UPDATE`, [parent]))[0];
      if (!parentRows[0]) throw new InventoryCatalogError("INVENTORY_LOCATION_NOT_FOUND", 404);
      parent = parentRows[0].parent_location_id == null ? null : Number(parentRows[0].parent_location_id);
    }
  }
  if (command.capacityMethod === "QUANTITY") {
    if (!command.capacityItemId || command.capacityQuantity == null) throw new InventoryCatalogError("INVENTORY_LOCATION_CAPACITY_CONTEXT_REQUIRED", 400);
    const [items] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${wh("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`, [command.capacityItemId]);
    if (!items[0]) throw new InventoryCatalogError("INVENTORY_ITEM_NOT_FOUND", 404);
    const [balances] = await connection.query<RowDataPacket[]>(`SELECT item_id,CAST(SUM(qty) AS CHAR) quantity FROM ${wh("wh_inventory_balances")} WHERE location_id=? GROUP BY item_id`, [command.locationId]);
    if (balances.some(row => row.item_id !== command.capacityItemId && parseQuantity(String(row.quantity)) > 0n) || balances.filter(row => row.item_id === command.capacityItemId).some(row => parseQuantity(String(row.quantity)) > parseQuantity(command.capacityQuantity!))) throw new InventoryCatalogError("INVENTORY_LOCATION_CAPACITY_EXCEEDED");
  } else if (command.capacityItemId != null || command.capacityQuantity != null) throw new InventoryCatalogError("INVENTORY_LOCATION_CAPACITY_CONTEXT_REQUIRED", 400);
  await connection.execute(`UPDATE ${wh("wh_storage_locations")} SET capacity_method=?,capacity_item_id=?,capacity_quantity=?,manual_occupancy=?,occupancy_reason=?,occupancy_verified_by=?,occupancy_verified_at=UTC_TIMESTAMP(3),capacity_version=capacity_version+1${command.parentLocationId === undefined ? "" : ",parent_location_id=?"} WHERE id=?`, [command.capacityMethod, command.capacityItemId ?? null, command.capacityQuantity == null ? null : formatQuantity(parseQuantity(command.capacityQuantity)), command.manualOccupancy, command.notes, actorId, ...(command.parentLocationId === undefined ? [] : [command.parentLocationId]), command.locationId]);
  return { id: String(command.locationId), status: "CONFIGURED", version: command.expectedVersion + 1 };
}

export async function lockActiveBaseUom(connection: Pick<PoolConnection, "query">, warehouseDb: string, code: string | null | undefined) {
  if (!code?.trim()) throw new InventoryCatalogError("INVENTORY_UOM_NOT_CONFIGURED");
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT id,code,decimal_allowed FROM ${qualifyTable(warehouseDb, "wh_uom")} WHERE code=? AND is_active=1 FOR SHARE`, [code.trim()]);
  if (!rows[0]) throw new InventoryCatalogError("INVENTORY_UOM_NOT_CONFIGURED");
  return rows[0];
}

export async function resolveCatalogQuantity(connection: PoolConnection, warehouseDb: string, itemId: string, quantity: string, inputUomId?: string | null) {
  const original = parseQuantity(quantity);
  const wh = (table: string) => qualifyTable(warehouseDb, table);
  if (!inputUomId) {
    const [items] = await connection.query<RowDataPacket[]>(`SELECT uom FROM ${wh("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`, [itemId]);
    const base = await lockActiveBaseUom(connection, warehouseDb, items[0]?.uom);
    if (!Number(base.decimal_allowed) && original % 1000000n !== 0n) throw new InventoryCatalogError("INVENTORY_UOM_FRACTION_FORBIDDEN");
    return { quantity: formatQuantity(original), inputQuantity: null, inputUomId: null, conversionFactor: null };
  }
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT input.code,input.dimension,input.decimal_allowed,base.id base_id,base.dimension base_dimension,base.decimal_allowed base_decimal,conversion.factor
    FROM ${wh("wh_item_master")} item JOIN ${wh("wh_uom")} input ON input.id=? AND input.is_active=1 JOIN ${wh("wh_uom")} base ON base.code=item.uom AND base.is_active=1
    LEFT JOIN ${wh("wh_item_uom_conversions")} conversion ON conversion.item_id=item.id AND conversion.alternative_uom_id=input.id WHERE item.id=? AND item.is_active=1 AND item.canonical_item_id IS NULL FOR SHARE`, [inputUomId, itemId]);
  const row = rows[0]; if (!row) throw new InventoryCatalogError("INVENTORY_UOM_NOT_CONFIGURED");
  if (row.dimension !== row.base_dimension) throw new InventoryCatalogError("INVENTORY_UOM_DIMENSION_MISMATCH");
  if (!Number(row.decimal_allowed) && original % 1000000n !== 0n) throw new InventoryCatalogError("INVENTORY_UOM_FRACTION_FORBIDDEN");
  const factor = row.base_id === inputUomId ? 10000000000n : row.factor == null ? 0n : parseDecimal(String(row.factor), 10);
  if (factor <= 0n) throw new InventoryCatalogError("INVENTORY_UOM_NOT_CONFIGURED");
  const product = original * factor;
  if (product % 10000000000n !== 0n) throw new InventoryCatalogError("INVENTORY_UOM_PRECISION_EXCEEDED");
  const converted = product / 10000000000n;
  if(converted>999999999999999999n)throw new InventoryCatalogError("INVENTORY_UOM_QUANTITY_EXCEEDED",400);
  if (!Number(row.base_decimal) && converted % 1000000n !== 0n) throw new InventoryCatalogError("INVENTORY_UOM_FRACTION_FORBIDDEN");
  return { quantity: formatQuantity(converted), inputQuantity: formatQuantity(original), inputUomId, conversionFactor: formatDecimal(factor, 10) };
}

export async function validateCatalogPosition(connection: PoolConnection, warehouseDb: string, itemId: string, position: InventoryPosition) {
  if (!position.lotId) return;
  const [lots] = await connection.query<RowDataPacket[]>(`SELECT item_id,expiry_date<UTC_DATE() expired FROM ${qualifyTable(warehouseDb, "wh_inventory_lots")} WHERE id=? FOR SHARE`, [position.lotId]);
  if (!lots[0] || lots[0].item_id !== itemId) throw new InventoryCatalogError("INVENTORY_LOT_ITEM_MISMATCH");
  if (position.availabilityState === "AVAILABLE" && Number(lots[0].expired) === 1) throw new InventoryCatalogError("INVENTORY_LOT_EXPIRED");
}

export async function lockCatalogLocations(connection: PoolConnection, warehouseDb: string, locationIds: number[]) {
  const ids = [...new Set(locationIds)].sort((a, b) => a - b);
  const [rows] = ids.length ? await connection.query<RowDataPacket[]>(`SELECT * FROM ${qualifyTable(warehouseDb, "wh_storage_locations")} WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, ids) : [[] as RowDataPacket[]];
  if (rows.length !== ids.length || rows.some(row => !row.is_active)) throw new InventoryCatalogError("INVENTORY_LOCATION_NOT_FOUND", 404);
  return new Map(rows.map(row => [Number(row.id), row]));
}

export async function validateCatalogCapacity(connection: PoolConnection, warehouseDb: string, locations: Map<number, RowDataPacket>, deltas: Array<{ locationId: number; itemId: string; quantity: string; presenceDelta?: number }>) {
  for (const [id, location] of locations) {
    const changes = deltas.filter(delta => delta.locationId === id), byItem = new Map<string, bigint>();
    let presence = 0;
    for (const change of changes) { byItem.set(change.itemId, (byItem.get(change.itemId) ?? 0n) + parseQuantity(change.quantity)); presence += change.presenceDelta ?? 0; }
    if (location.manual_occupancy === "FULL" && (presence > 0 || [...byItem.values()].some(quantity => quantity > 0n))) throw new InventoryCatalogError("INVENTORY_LOCATION_MANUALLY_FULL");
    if (location.capacity_method !== "QUANTITY") continue;
    if ([...byItem].some(([item, quantity]) => item !== location.capacity_item_id && quantity > 0n)) throw new InventoryCatalogError("INVENTORY_LOCATION_CAPACITY_ITEM_MISMATCH");
    const [totals] = await connection.query<RowDataPacket[]>(`SELECT CAST(COALESCE(SUM(qty),0) AS CHAR) quantity FROM ${qualifyTable(warehouseDb, "wh_inventory_balances")} WHERE location_id=? AND item_id=?`, [id, location.capacity_item_id]);
    if (parseQuantity(String(totals[0]!.quantity)) + (byItem.get(String(location.capacity_item_id)) ?? 0n) > parseQuantity(String(location.capacity_quantity))) throw new InventoryCatalogError("INVENTORY_LOCATION_CAPACITY_EXCEEDED");
  }
}
