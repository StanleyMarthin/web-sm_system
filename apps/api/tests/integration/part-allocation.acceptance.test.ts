import { randomInt, randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createWarehouseFixture, commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { syntheticFixture } from "../../../../tools/local/synthetic";
import { executeInventory } from "../../../../tools/acceptance/inventory-fixture";
import { UnitsRepository } from "../../src/repositories/units/units.repo";
import type { UnitBomNode } from "@smsystem/contracts/unit-bom";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const rows = async (pool: Pool, sql: string, params: unknown[] = []) => (await pool.query<RowDataPacket[]>(sql, params))[0];
async function panel(pool: Pool, carId = syntheticFixture.virtualUnitId) {
  const id = randomInt(100_000_000, 2_000_000_000);
  await pool.execute("INSERT INTO sms_db.master_panels(id,car_id,panel_name,name_part) VALUES (?,?,'Synthetic allocation panel',?)", [id, carId, randomUUID()]);
  return id;
}

actual("APP12: Units BOM follows canonical allocated and card positions through split, reversal and full move", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis);
    const actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE", "INVENTORY_ADJUST"] };
    const unitId = randomUUID();
    await pool.execute("INSERT INTO sms_db.cars(id,unit_name,status,unit_type) VALUES (?,'Synthetic BOM position test','PLAN','VIRTUAL')", [unitId]);
    const allocatedPanel = await panel(pool, unitId), linkedPanel = await panel(pool, unitId);
    const card = await f.service.execute({ ...keys(), action: "STOCK_CARD", carId: unitId, label: "Different from panel label", items: [{ itemId: f.inventory.itemId, masterPanelId: linkedPanel }] }, actor);
    const cardItem = String((await rows(pool, "SELECT id FROM sms_warehouse.wh_stock_card_items WHERE stock_card_id=?", [card.id]))[0]!.id);
    const position = { ...f.inventory.first, stockCardItemId: cardItem };
    const destination = { ...position, locationId: f.inventory.second.locationId };
    const opened = await executeInventory(pool, { businessEventKey: keys().businessEventKey, movementType: "OPENING_BALANCE", items: [{ itemId: f.inventory.itemId, quantity: "10", destination: position }] });
    const balanceId = opened.items[0]!.destinationBalanceId!;
    await pool.execute("UPDATE sms_warehouse.wh_stock_card SET status='IN_STORAGE',storage_location_id=?,location_detail='Synthetic stale header' WHERE id=?", [position.locationId, card.id]);
    const header = (await rows(pool, "SELECT status,storage_location_id,location_detail,updated_at FROM sms_warehouse.wh_stock_card WHERE id=?", [card.id]))[0]!;
    const labels = await rows(pool, "SELECT id,label FROM sms_warehouse.wh_storage_locations WHERE id IN (?,?)", [position.locationId, destination.locationId]);
    const firstLabel = String(labels.find(row => Number(row.id) === position.locationId)!.label), secondLabel = String(labels.find(row => Number(row.id) === destination.locationId)!.label);
    const repository = new UnitsRepository(() => pool, { CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", CLIENT_DB_NAME: "sms_client" } as never);
    const params = { employeeId: f.maker.employeeId, unitId, scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } };
    const flatten = (nodes: UnitBomNode[]): UnitBomNode[] => nodes.flatMap(node => node.nodeType === "PART" ? [node] : flatten(node.children));
    const part = async (panelId: number) => flatten((await repository.findUnitBom(params))!.tree).find(row => row.panelId === panelId)!;
    expect((await part(linkedPanel)).locationName).toBe(firstLabel);
    const allocation = await f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId, masterPanelId: allocatedPanel, quantity: "10" }, actor);
    expect((await part(allocatedPanel)).locationName).toBe(firstLabel);
    expect((await part(linkedPanel)).locationName).toBe(null);
    const move = { ...keys(), action: "POST", movementType: "TRANSFER", reason: "Synthetic BOM split move", items: [{ itemId: f.inventory.itemId, sourceBalanceId: balanceId, destination, quantity: "2", partAllocationId: allocation.id }] };
    const split = await f.service.execute(move, actor);
    expect((await part(allocatedPanel)).locationName).toBe([firstLabel, secondLabel].sort().join(" · "));
    await f.service.execute({ ...keys(), action: "REVERSE", movementId: split.id, reason: "Synthetic BOM reversal" }, actor);
    expect((await part(allocatedPanel)).locationName).toBe(firstLabel);
    const active = (await rows(pool, "SELECT id FROM sms_warehouse.wh_part_allocations WHERE master_panel_id=? AND ended_at IS NULL", [allocatedPanel]))[0]!;
    await f.service.execute({ ...move, ...keys(), items: [{ ...move.items[0]!, quantity: "10", partAllocationId: String(active.id) }] }, actor);
    expect((await part(allocatedPanel)).locationName).toBe(secondLabel);
    expect((await part(allocatedPanel)).logisticStatus).toBe("READY_GUDANG");
    expect((await rows(pool, "SELECT status,storage_location_id,location_detail,updated_at FROM sms_warehouse.wh_stock_card WHERE id=?", [card.id]))[0]).toEqual(header);
    expect(await repository.findUnitBom({ ...params, scope: { ...params.scope, canViewAllUnits: false } })).toBe(null);
  });
});

actual("part allocation: canonical stock supports scoped panel allocation, exact cap, release and idempotent replay without posting stock", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis);
    const actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE"] };
    const masterPanelId = await panel(pool), otherPanelId = await panel(pool);
    const command = { ...keys(), action: "ALLOCATE_PART", balanceId: f.inventory.firstBalanceId, masterPanelId, quantity: "6.000001" };
    await rejects(f.service.execute(command, f.maker), /INVENTORY_FORBIDDEN/u);
    const saved = await f.service.execute(command, actor);
    expect(saved.status).toBe("ACTIVE");
    expect(await f.service.execute(command, actor)).toEqual(saved);
    await rejects(f.service.execute({ ...command, quantity: "6" }, actor), /OPERATION_|IDEMPOTENCY_/u);
    await rejects(f.service.execute({ ...command, ...keys() }, actor), /INVENTORY_PART_ALLOCATION_ALREADY_ACTIVE/u);
    await rejects(f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId: f.inventory.firstBalanceId, masterPanelId: otherPanelId, quantity: "4" }, actor), /INVENTORY_PART_ALLOCATION_EXCEEDS_STOCK/u);
    const next = await f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId: f.inventory.firstBalanceId, masterPanelId: otherPanelId, quantity: "3.999999" }, actor);
    expect((await rows(pool, "SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_warehouse.wh_part_allocations WHERE balance_id=? AND ended_at IS NULL", [f.inventory.firstBalanceId]))[0]!.qty).toBe("10.000000");
    expect((await rows(pool, "SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0]!.qty).toBe("10.000000");
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE item_id=?", [f.inventory.itemId]))[0]!.n)).toBe(2);
    const release = { ...keys(), action: "RELEASE_PART_ALLOCATION", allocationId: next.id };
    expect((await f.service.execute(release, actor)).status).toBe("RELEASED");
    expect((await f.service.execute(release, actor)).status).toBe("RELEASED");
    await rejects(f.service.execute({ ...release, ...keys() }, actor), /INVENTORY_PART_ALLOCATION_CLOSED/u);
    const denied = { ...actor, scope: { canViewAllUnits: false, canViewAssignedUnits: false, unitIds: [], divisionIds: [], managedDivisionIds: [] } };
    await rejects(f.service.execute({ ...keys(), action: "RELEASE_PART_ALLOCATION", allocationId: saved.id }, denied), /INVENTORY_UNIT_SCOPE_DENIED/u);
    expect((await rows(pool, "SELECT allocation_status FROM sms_warehouse.wh_part_allocations WHERE id=?", [saved.id]))[0]!.allocation_status).toBe("ACTIVE");
  });
});

actual("part allocation: simultaneous panels cannot allocate more than one shared stock balance", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis);
    const actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE"] };
    const panels = await Promise.all([panel(pool), panel(pool)]);
    const results = await Promise.allSettled(panels.map(masterPanelId => f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId: f.inventory.firstBalanceId, masterPanelId, quantity: "6" }, actor)));
    expect(results.filter(result => result.status === "fulfilled").length).toBe(1);
    expect(results.filter(result => result.status === "rejected").length).toBe(1);
    expect((await rows(pool, "SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_warehouse.wh_part_allocations WHERE balance_id=? AND ended_at IS NULL", [f.inventory.firstBalanceId]))[0]!.qty).toBe("6.000000");
    expect((await rows(pool, "SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0]!.qty).toBe("10.000000");
  });
});

actual("part allocation: explicit partial moves retain exact periods, reject ambiguity, and reverse only unchanged lineage", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE", "INVENTORY_ADJUST", "WAREHOUSE_VIEW"] };
    const firstPanel = await panel(pool), secondPanel = await panel(pool);
    const allocation = await f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId: f.inventory.firstBalanceId, masterPanelId: firstPanel, quantity: "6" }, actor);
    await f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId: f.inventory.firstBalanceId, masterPanelId: secondPanel, quantity: "4" }, actor);
    const move = { ...keys(), action: "POST", movementType: "TRANSFER", reason: "Synthetic explicit allocation move", items: [{ itemId: f.inventory.itemId, sourceBalanceId: f.inventory.firstBalanceId, destination: f.inventory.second, quantity: "2" }] };
    await rejects(f.service.execute(move, actor), /INVENTORY_PART_ALLOCATION_SELECTION_REQUIRED/u);
    expect((await rows(pool, "SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0]!.qty).toBe("10.000000");
    const explicit = { ...move, ...keys(), items: [{ ...move.items[0], partAllocationId: allocation.id }] };
    const moved = await f.service.execute(explicit, actor);
    expect(await f.service.execute(explicit, actor)).toEqual(moved);
    const branches = await rows(pool, "SELECT id,balance_id,qty FROM sms_warehouse.wh_part_allocations WHERE parent_allocation_id=? AND ended_at IS NULL ORDER BY balance_id", [allocation.id]);
    expect(branches.length).toBe(2);
    expect(branches.find(row => row.balance_id === f.inventory.firstBalanceId)!.qty).toBe("4.000000");
    expect(branches.find(row => row.balance_id === f.inventory.secondBalanceId)!.qty).toBe("2.000000");
    expect((await rows(pool, "SELECT allocation_status FROM sms_warehouse.wh_part_allocations WHERE id=?", [allocation.id]))[0]!.allocation_status).toBe("SPLIT");
    await f.service.execute({ ...keys(), action: "REVERSE", movementId: moved.id, reason: "Synthetic unchanged allocation reversal" }, actor);
    expect((await rows(pool, "SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_warehouse.wh_part_allocations WHERE balance_id=? AND ended_at IS NULL", [f.inventory.firstBalanceId]))[0]!.qty).toBe("10.000000");
    const restored = (await rows(pool, "SELECT id FROM sms_warehouse.wh_part_allocations WHERE master_panel_id=? AND balance_id=? AND ended_at IS NULL", [firstPanel, f.inventory.firstBalanceId]))[0]!;
    const again = await f.service.execute({ ...move, ...keys(), items: [{ ...move.items[0], partAllocationId: restored.id }] }, actor);
    const child = (await rows(pool, "SELECT id FROM sms_warehouse.wh_part_allocations WHERE parent_allocation_id=? AND balance_id=? AND ended_at IS NULL", [restored.id, f.inventory.secondBalanceId]))[0]!;
    await f.service.execute({ ...keys(), action: "RELEASE_PART_ALLOCATION", allocationId: child.id }, actor);
    await rejects(f.service.execute({ ...keys(), action: "REVERSE", movementId: again.id, reason: "Synthetic invalid history rewind" }, actor), /INVENTORY_PART_ALLOCATION_REVERSAL_COORDINATION_REQUIRED/u);
    expect((await rows(pool, "SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0]!.qty).toBe("8.000000");
    const view = await f.service.read("part-allocations", actor, false, { search: String(firstPanel), limit: 1, offset: 0 });
    expect(view.pagination!.limit).toBe(1);
    const reference = await f.service.read("references", actor, false, { reference: "partAllocations", parentId: f.inventory.firstBalanceId });
    expect(reference.references.partAllocations!.every(row => row.balanceId === f.inventory.firstBalanceId)).toBe(true);
    await rejects(f.service.read("part-allocations", f.maker, true), /INVENTORY_FORBIDDEN/u);
    await rejects(f.service.read("references", f.maker, true, { reference: "partAllocations" }), /INVENTORY_FORBIDDEN/u);
  });
});

actual("part allocation: allocation follows a cross-unit transfer only with an authorized destination panel", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE", "INVENTORY_ADJUST"] };
    const target = randomUUID();
    await pool.execute("INSERT INTO sms_db.cars(id,unit_name,status,unit_type) VALUES (?,'Synthetic allocation destination','PLAN','VIRTUAL')", [target]);
    const sourcePanel = await panel(pool), targetPanel = await panel(pool, target);
    const card = async (carId: string) => {
      const saved = await f.service.execute({ ...keys(), action: "STOCK_CARD", carId, label: "Synthetic allocation stock card", items: [{ itemId: f.inventory.itemId }] }, actor);
      return String((await rows(pool, "SELECT id FROM sms_warehouse.wh_stock_card_items WHERE stock_card_id=?", [saved.id]))[0]!.id);
    };
    const sourcePosition = { ...f.inventory.first, stockCardItemId: await card(syntheticFixture.virtualUnitId) };
    const destination = { ...f.inventory.second, stockCardItemId: await card(target) };
    const opened = await executeInventory(pool, { businessEventKey: keys().businessEventKey, movementType: "OPENING_BALANCE", items: [{ itemId: f.inventory.itemId, quantity: "10", destination: sourcePosition }] });
    const balanceId = opened.items[0]!.destinationBalanceId!;
    await rejects(f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId, masterPanelId: targetPanel, quantity: "10" }, actor), /INVENTORY_REQUEST_UNIT_MISMATCH/u);
    const allocated = await f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId, masterPanelId: sourcePanel, quantity: "10" }, actor);
    const command = { ...keys(), action: "POST", movementType: "UNIT_TRANSFER", carId: syntheticFixture.virtualUnitId, destinationCarId: target, transferType: "PERMANENT", reason: "Synthetic explicit target requirement", items: [{ itemId: f.inventory.itemId, quantity: "10", sourceBalanceId: balanceId, destination, partAllocationId: allocated.id }] };
    await rejects(f.service.execute(command, actor), /INVENTORY_PART_ALLOCATION_DESTINATION_PANEL_REQUIRED/u);
    await rejects(f.service.execute({ ...command, ...keys(), items: [{ ...command.items[0], destinationMasterPanelId: sourcePanel }] }, actor), /INVENTORY_PART_ALLOCATION_UNIT_MISMATCH/u);
    const transferred = await f.service.execute({ ...command, ...keys(), items: [{ ...command.items[0], destinationMasterPanelId: targetPanel }] }, actor);
    const active = (await rows(pool, "SELECT a.master_panel_id,a.qty,c.car_id FROM sms_warehouse.wh_part_allocations a JOIN sms_warehouse.wh_inventory_balances b ON b.id=a.balance_id JOIN sms_warehouse.wh_stock_card_items ci ON ci.id=b.stock_card_item_id JOIN sms_warehouse.wh_stock_card c ON c.id=ci.stock_card_id WHERE a.parent_allocation_id=? AND a.ended_at IS NULL", [allocated.id]))[0]!;
    expect(Number(active.master_panel_id)).toBe(targetPanel);
    expect(active.car_id).toBe(target);
    expect(active.qty).toBe("10.000000");
    await f.service.execute({ ...keys(), action: "REVERSE", movementId: transferred.id, reason: "Synthetic target allocation reversal" }, actor);
    expect((await rows(pool, "SELECT master_panel_id FROM sms_warehouse.wh_part_allocations WHERE balance_id=? AND ended_at IS NULL", [balanceId]))[0]!.master_panel_id).toBe(sourcePanel);
  });
});

actual("part allocation: installation fulfills the selected approved panel; missing stock cannot fabricate fulfillment", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE"] };
    const masterPanelId = await panel(pool);
    const allocated = await f.service.execute({ ...keys(), action: "ALLOCATE_PART", balanceId: f.inventory.firstBalanceId, masterPanelId, quantity: "10" }, actor);
    await rejects(executeInventory(pool, { businessEventKey: keys().businessEventKey, movementType: "LOSS", items: [{ itemId: f.inventory.itemId, quantity: "1", sourceBalanceId: f.inventory.firstBalanceId }] }), /INVENTORY_PART_ALLOCATION_DISPOSITION_REQUIRES_RELEASE/u);
    expect((await rows(pool, "SELECT allocation_status FROM sms_warehouse.wh_part_allocations WHERE id=?", [allocated.id]))[0]!.allocation_status).toBe("ACTIVE");
    const request = await f.createRequest("10", "INSTALL");
    await f.approve(request.id);
    const command = { ...keys(), action: "FULFILL", requestItemId: request.itemId, expectedVersion: 1, sourceBalanceId: f.inventory.firstBalanceId, quantity: "10", destination: f.inventory.second, partAllocationId: allocated.id };
    const installed = await f.service.execute(command, actor);
    expect(await f.service.execute(command, actor)).toEqual(installed);
    const row = (await rows(pool, "SELECT allocation_status,ended_at,closed_movement_item_id FROM sms_warehouse.wh_part_allocations WHERE id=?", [allocated.id]))[0]!;
    expect(row.allocation_status).toBe("FULFILLED");
    expect(Boolean(row.ended_at && row.closed_movement_item_id)).toBe(true);
    expect((await rows(pool, "SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0]!.qty).toBe("0.000000");
  });
});

actual("part allocation: unallocated quantity can be consumed without closing the panel allocation",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),actor={...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_STOCK_CARD_MANAGE"]};
  const allocation=await f.service.execute({...keys(),action:"ALLOCATE_PART",balanceId:f.inventory.firstBalanceId,masterPanelId:await panel(pool),quantity:"6"},actor);
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",items:[{itemId:f.inventory.itemId,quantity:"4",sourceBalanceId:f.inventory.firstBalanceId}]});
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]))[0]!.qty).toBe("6.000000");
  expect((await rows(pool,"SELECT qty,allocation_status,ended_at FROM sms_warehouse.wh_part_allocations WHERE id=?",[allocation.id]))[0]).toMatchObject({qty:"6.000000",allocation_status:"ACTIVE",ended_at:null});
  await rejects(executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",items:[{itemId:f.inventory.itemId,quantity:"1",sourceBalanceId:f.inventory.firstBalanceId}]}),/INVENTORY_PART_ALLOCATION_DISPOSITION_REQUIRES_RELEASE/u);
 });
});

actual("part allocation: individual physical identity is allocated whole while pooled quantities retain decimals",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),identity=randomUUID(),masterPanelId=await panel(pool);
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items(id,item_id,item_type) VALUES (?,?,'INDIVIDUAL')",[identity,f.inventory.itemId]);
  const opening=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",destination:{...f.inventory.first,inventoryItemId:identity},presenceMove:true}]});
  const balanceId=opening.items[0]!.destinationBalanceId!,actor={...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_STOCK_CARD_MANAGE"]};
  await rejects(f.service.execute({...keys(),action:"ALLOCATE_PART",balanceId,masterPanelId,quantity:"0.5"},actor),/INVENTORY_INDIVIDUAL_QUANTITY/u);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_part_allocations WHERE balance_id=?",[balanceId]))[0]!.n)).toBe(0);
  const allocated=await f.service.execute({...keys(),action:"ALLOCATE_PART",balanceId,masterPanelId,quantity:"1"},actor);expect(allocated.status).toBe("ACTIVE");
  const pooled=await f.service.execute({...keys(),action:"ALLOCATE_PART",balanceId:f.inventory.firstBalanceId,masterPanelId,quantity:"0.5"},actor);expect(pooled.status).toBe("ACTIVE");
 });
});
