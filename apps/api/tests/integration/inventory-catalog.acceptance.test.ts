import { randomInt, randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createWarehouseFixture, commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { executeInventory } from "../../../../tools/acceptance/inventory-fixture";
import {getAvailability} from "@/services/inventory/inventory-engine";
import {syntheticFixture} from "../../../../tools/local/synthetic";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
async function rows(pool: Pool, sql: string, values: unknown[] = []) { return (await pool.query<RowDataPacket[]>(sql, values))[0]; }

actual("catalog panel mapping retains canonical identity and rejects another unit despite master permission", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis);
    const actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE"],
      scope: { canViewAllUnits: false, canViewAssignedUnits: false, unitIds: [syntheticFixture.virtualUnitId], divisionIds: [], managedDivisionIds: [] } };
    const otherUnit = randomUUID(), ownPanel = randomInt(100_000_000, 2_000_000_000), otherPanel = randomInt(100_000_000, 2_000_000_000);
    await pool.execute("INSERT INTO sms_db.cars(id,unit_name,unit_type,status) VALUES (?,'Synthetic unmapped unit','VIRTUAL','PLAN')", [otherUnit]);
    for (const [panelId, carId] of [[ownPanel, syntheticFixture.virtualUnitId], [otherPanel, otherUnit]]) {
      await pool.execute("INSERT INTO sms_db.master_panels(id,car_id,panel_name,name_part) VALUES (?,?,'Synthetic catalog panel',?)", [panelId, carId, randomUUID()]);
    }
    const command = { ...keys(), action: "MAP_ITEM_PANEL", itemId: f.inventory.itemId, masterPanelId: ownPanel, compatibilityType: "COMPATIBLE", verified: true };
    const saved = await f.service.execute(command, actor);
    expect(saved.status).toBe("VERIFIED");
    expect(await f.service.execute({ ...command, operationKey: keys().operationKey }, actor)).toEqual(saved);
    const mapping = await rows(pool, "SELECT id,master_panel_id,verified_by,verification_status FROM sms_warehouse.wh_item_panel_mapping WHERE item_id=?", [f.inventory.itemId]);
    expect(mapping.length).toBe(1);
    expect(mapping[0]).toMatchObject({ id: saved.id, master_panel_id: ownPanel, verified_by: actor.employeeId, verification_status: "VERIFIED" });
    const denied = { ...command, ...keys(), masterPanelId: otherPanel };
    await rejects(f.service.execute(denied, actor), /INVENTORY_UNIT_SCOPE_DENIED/u);
    expect((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_item_panel_mapping WHERE item_id=? AND master_panel_id=?", [f.inventory.itemId, otherPanel]))[0]!.n).toBe("0");
    expect((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [denied.businessEventKey]))[0]!.n).toBe("0");
    await rejects(f.service.execute({ ...command, ...keys() }, { ...actor, permissions: ["WAREHOUSE_VIEW"] }), /INVENTORY_FORBIDDEN/u);
  });
});

actual("catalog UOM: exact conversion snapshot survives later factor changes and retries, while unauthorized and inexact conversions cannot post", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE"] };
    const marker = randomUUID().slice(0, 8).toUpperCase(), baseCode = `U${marker}`, alternateCode = `B${marker}`;
    await pool.execute("UPDATE sms_warehouse.wh_item_master SET uom=? WHERE id=?", [baseCode, f.inventory.itemId]);
    const save = (code: string, decimalAllowed = true) => f.service.execute({ ...keys(), action: "SAVE_UOM", code, name: `Synthetic ${code}`, dimension: "SYNTHETIC_COUNT", decimalAllowed, active: true }, actor);
    const base = await save(baseCode), box = await save(alternateCode);
    await rejects(f.service.execute({ ...keys(), action: "SAVE_UOM", code: `N${marker}`, name: "Unauthorized synthetic", dimension: "COUNT", decimalAllowed: true, active: true }, { ...actor, permissions: ["WAREHOUSE_VIEW"] }), /INVENTORY_FORBIDDEN/u);
    await f.service.execute({ ...keys(), action: "SET_ITEM_UOM_CONVERSION", itemId: f.inventory.itemId, alternativeUomId: box.id, factor: "2.5000000000" }, actor);
    const command = { ...keys(), action: "POST", movementType: "TRANSFER", reason: "Synthetic exact alternate unit", items: [{ itemId: f.inventory.itemId, sourceBalanceId: f.inventory.firstBalanceId, destination: f.inventory.second, quantity: "2", inputUomId: box.id }] };
    const result = await f.service.execute(command, actor);
    const movement = (await rows(pool, "SELECT CAST(base_qty AS CHAR) qty,CAST(input_quantity AS CHAR) inputQty,input_uom_id,CAST(conversion_factor AS CHAR) factor FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?", [result.movementId]))[0];
    expect(movement).toMatchObject({ qty: "5.000000", inputQty: "2.000000", input_uom_id: box.id, factor: "2.5000000000" });
    await f.service.execute({ ...keys(), action: "SET_ITEM_UOM_CONVERSION", itemId: f.inventory.itemId, alternativeUomId: box.id, factor: "3" }, actor);
    expect(await f.service.execute({ ...command, operationKey: keys().operationKey }, actor)).toEqual(result);
    expect((await rows(pool, "SELECT CAST(conversion_factor AS CHAR) factor FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?", [result.movementId]))[0].factor).toBe("2.5000000000");
    await f.service.execute({ ...keys(), action: "SET_ITEM_UOM_CONVERSION", itemId: f.inventory.itemId, alternativeUomId: box.id, factor: "0.3333333333" }, actor);
    await rejects(f.service.execute({ ...command, ...keys(), items: [{ ...command.items[0], quantity: "1" }] }, actor), /INVENTORY_UOM_PRECISION_EXCEEDED/u);
    expect((await rows(pool, "SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0].qty).toBe("5.000000");
    expect(base.id === box.id).toBe(false);
  });
});

actual("catalog lots: duplicate lot and foreign SKU are rejected, expired stock stays quarantined and valid lot remains in the canonical balance", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE"] };
    const create = (expiryDate: string) => f.service.execute({ ...keys(), action: "CREATE_LOT", itemId: f.inventory.itemId, lotNumber: `SYN-${randomUUID()}`, manufacturedDate: "2020-01-01", expiryDate }, actor);
    const expired = await create("2020-01-02"), valid = await create("2099-12-31");
    const opening = (lotId: string, itemId = f.inventory.itemId, state = "AVAILABLE") => executeInventory(pool, { businessEventKey: keys().businessEventKey, movementType: "OPENING_BALANCE", items: [{ itemId, quantity: "1", destination: { ...f.inventory.first, lotId, availabilityState: state as "AVAILABLE" | "HOLD" } }] });
    await rejects(opening(expired.id), /INVENTORY_LOT_EXPIRED/u);
    await opening(expired.id, f.inventory.itemId, "HOLD");
    const posted = await opening(valid.id);
    expect((await rows(pool, "SELECT lot_id FROM sms_warehouse.wh_inventory_balances WHERE id=?", [posted.items[0].destinationBalanceId]))[0].lot_id).toBe(valid.id);
    const otherId = randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_name,item_category,uom,is_active) VALUES (?,'Synthetic other lot SKU','SPARE_PART','pcs',1)", [otherId]);
    await rejects(opening(valid.id, otherId), /INVENTORY_LOT_ITEM_MISMATCH/u);
    await rejects(opening(randomUUID()), /INVENTORY_LOT_ITEM_MISMATCH/u);
    await rejects(f.service.execute({ ...keys(), action: "CREATE_LOT", itemId: f.inventory.itemId, lotNumber: "Synthetic invalid dates", manufacturedDate: "2026-11-30", expiryDate: "2026-11-29" }, actor), /INVENTORY_LOT_DATE_INVALID/u);
  });
});

actual("catalog capacity: concurrent incoming stock respects one-SKU limits, manual full permits same-location custody changes and rejects new occupancy", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_LOCATION_MANAGE"] };
    const configured = await f.service.execute({ ...keys(), action: "CONFIGURE_LOCATION_CAPACITY", locationId: f.inventory.first.locationId, expectedVersion: 1, capacityMethod: "QUANTITY", capacityItemId: f.inventory.itemId, capacityQuantity: "12", manualOccupancy: "AVAILABLE", notes: "Synthetic same-SKU rack capacity" }, actor);
    expect(configured.version).toBe(2);
    const transfer = () => f.service.execute({ ...keys(), action: "POST", movementType: "TRANSFER", reason: "Synthetic rack concurrency", items: [{ itemId: f.inventory.itemId, quantity: "1.5", sourceBalanceId: f.inventory.secondBalanceId, destination: f.inventory.first }] }, actor);
    const simultaneous = await Promise.allSettled([transfer(), transfer()]);
    expect(simultaneous.filter(result => result.status === "fulfilled").length).toBe(1);
    expect(simultaneous.filter(result => result.status === "rejected").length).toBe(1);
    expect((await rows(pool, "SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0].qty).toBe("11.500000");
    await f.service.execute({ ...keys(), action: "CONFIGURE_LOCATION_CAPACITY", locationId: f.inventory.first.locationId, expectedVersion: 2, capacityMethod: "QUANTITY", capacityItemId: f.inventory.itemId, capacityQuantity: "12", manualOccupancy: "FULL", notes: "Synthetic manual occupancy verified full" }, actor);
    await rejects(transfer(), /INVENTORY_LOCATION_MANUALLY_FULL/u);
    const party = randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic same-rack custody',1)", [party, actor.employeeId]);
    await f.service.execute({ ...keys(), action: "POST", movementType: "CUSTODY_TRANSFER", reason: "Synthetic same-location custody", items: [{ itemId: f.inventory.itemId, sourceBalanceId: f.inventory.firstBalanceId, quantity: "1", destination: { ...f.inventory.first, custodianPartyId: party } }] }, actor);
    await rejects(f.service.execute({ ...keys(), action: "CONFIGURE_LOCATION_CAPACITY", locationId: f.inventory.first.locationId, expectedVersion: 2, capacityMethod: "NONE", manualOccupancy: "UNKNOWN", notes: "Synthetic stale location edit" }, actor), /INVENTORY_LOCATION_CHANGED/u);
  });
});

actual("catalog location hierarchy rejects self-parent and ancestor cycles without changing capacity versions",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),actor={...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_LOCATION_MANAGE"]};
  const parent=f.inventory.first.locationId,child=f.inventory.second.locationId;
  const configure=(locationId:number,parentLocationId:number)=>f.service.execute({...keys(),action:"CONFIGURE_LOCATION_CAPACITY",locationId,parentLocationId,expectedVersion:1,capacityMethod:"NONE",manualOccupancy:"UNKNOWN",notes:"Synthetic location ancestry"},actor);
  await expect(configure(parent,parent)).rejects.toThrow("INVENTORY_LOCATION_CYCLE");
  expect((await configure(child,parent)).version).toBe(2);
  await expect(configure(parent,child)).rejects.toThrow("INVENTORY_LOCATION_CYCLE");
  const unchanged=(await rows(pool,"SELECT parent_location_id,capacity_version FROM sms_warehouse.wh_storage_locations WHERE id=?",[parent]))[0];
  expect(unchanged).toMatchObject({parent_location_id:null,capacity_version:1});
 });
});

actual("catalog classification, conditions, panel mappings and alternatives reuse masters without granting substitute issue approval", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE"] };
    const group = await f.service.execute({ ...keys(), action: "SAVE_ITEM_GROUP", code: `SYN-${randomUUID()}`, name: "Synthetic product group", active: true }, actor);
    const category = await f.service.execute({ ...keys(), action: "SAVE_ITEM_CATEGORY", code: "SPARE_PART", name: "Synthetic sparepart category", active: true }, actor);
    const classified = await f.service.execute({ ...keys(), action: "SET_ITEM_CLASSIFICATION", itemId: f.inventory.itemId, expectedVersion: 1, groupId: group.id, categoryId: category.id }, actor);
    expect(classified.version).toBe(2);
    expect((await rows(pool, "SELECT item_group_id,category_id,item_category FROM sms_warehouse.wh_item_master WHERE id=?", [f.inventory.itemId]))[0]).toMatchObject({ item_group_id: group.id, category_id: category.id, item_category: "SPARE_PART" });
    await f.service.execute({ ...keys(), action: "SAVE_ITEM_CONDITION", code: `SYN_${randomUUID().slice(0, 8).toUpperCase()}`, name: "Synthetic quarantined condition", active: true, usable: false }, actor);
    const other = randomUUID(); await pool.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_name,item_category,uom,is_active) VALUES (?,'Synthetic configured alternative','SPARE_PART','pcs',1)", [other]);
    await f.service.execute({ ...keys(), action: "SET_ITEM_ALTERNATIVE", itemId: f.inventory.itemId, alternativeItemId: other, active: true, notes: "Synthetic catalog equivalence; requester approval is still required" }, actor);
    const request = await f.createRequest("1", "INSTALL"); await f.approve(request.id);
    const opening = await executeInventory(pool, { businessEventKey: keys().businessEventKey, movementType: "OPENING_BALANCE", items: [{ itemId: other, quantity: "1", destination: f.inventory.first }] });
    await rejects(f.service.execute({ ...keys(), action: "FULFILL", requestItemId: request.itemId, expectedVersion: 1, sourceBalanceId: opening.items[0].destinationBalanceId, quantity: "1", destination: f.inventory.second }, actor), /INVENTORY_SUBSTITUTION_APPROVAL_REQUIRED/u);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_item_alternatives WHERE item_id=?", [f.inventory.itemId]))[0].n)).toBe(1);
  });
});

actual("catalog reads are pageable actual data and condition eligibility cannot be bypassed by an available position",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),actor={...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_VIEW","WAREHOUSE_STOCK_CARD_MANAGE"]};
  for(const catalog of ["uoms","lots","conversions","groups","categories","conditions","panelMappings","alternatives","locationRules"] as const){const result=await f.service.read("catalog",actor,false,{catalog,limit:1});expect(result.pagination?.limit).toBe(1);expect(result.rows.length).toBeLessThanOrEqual(1);}
  await expect(f.service.read("catalog",f.maker,true,{catalog:"lots"})).rejects.toThrow("INVENTORY_FORBIDDEN");
  const code=`SYN_${randomUUID().slice(0,8).toUpperCase()}`;
  await f.service.execute({...keys(),action:"SAVE_ITEM_CONDITION",code,name:"Synthetic unusable condition",active:true,usable:false},actor);
  await expect(executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",destination:{...f.inventory.first,conditionCode:code}}]})).rejects.toThrow("INVENTORY_CONDITION_NOT_USABLE");
  const lot=await f.service.execute({...keys(),action:"CREATE_LOT",itemId:f.inventory.itemId,lotNumber:`Expiry-${randomUUID()}`,expiryDate:"2099-12-31"},actor);
  const posted=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",destination:{...f.inventory.first,lotId:lot.id}}]});
  await pool.execute("UPDATE sms_warehouse.wh_inventory_lots SET expiry_date='2020-01-01' WHERE id=?",[lot.id]);
  const connection=await pool.getConnection();try{expect((await getAvailability(connection,[posted.items[0].destinationBalanceId!]))[0].free_qty).toBe("0.000000");}finally{connection.release();}
 });
});
