import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { getAvailability } from "@/services/inventory/inventory-engine";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createWarehouseFixture, commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { executeInventory } from "../../../../tools/acceptance/inventory-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
async function rows(pool: Pool, sql: string, values: unknown[] = []) { return (await pool.query<RowDataPacket[]>(sql, values))[0]; }

async function assemblyFixture(pool: Pool, redis: Parameters<typeof createWarehouseFixture>[1]) {
  const f = await createWarehouseFixture(pool, redis), childSku = randomUUID(), physicalIds = [randomUUID(), randomUUID(), randomUUID()], partyId = randomUUID();
  await pool.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,is_active,tracking_policy) VALUES (?,?,'Synthetic socket','TOOLS','pcs',1,'INDIVIDUAL')", [childSku, `QA-${childSku}`]);
  for (const [index, id] of physicalIds.entries()) await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items(id,item_id,item_type) VALUES (?,?,'INDIVIDUAL')", [id, index === 0 ? f.inventory.itemId : childSku]);
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic set borrower',1)", [partyId, f.maker.employeeId]);
  await executeInventory(pool, { businessEventKey: `assembly:${randomUUID()}`, movementType: "OPENING_BALANCE", items: physicalIds.map((id, index) => ({ itemId: index === 0 ? f.inventory.itemId : childSku, quantity: "1", presenceMove: true, destination: { ...f.inventory.first, inventoryItemId: id } })) });
  await pool.execute("INSERT IGNORE INTO sms_db.sys_permissions(permission_code,description,module_name) VALUES ('WAREHOUSE_STOCK_CARD_MANAGE','Synthetic set configuration','synthetic')");
  await pool.execute("INSERT IGNORE INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code='WAREHOUSE_STOCK_CARD_MANAGE'", [f.checker.roleId]);
  const checker = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_STOCK_CARD_MANAGE"] };
  const configure = (quantity: string) => f.service.execute({ ...keys(), action: "SET_ASSEMBLY_COMPONENT", parentItemId: f.inventory.itemId, componentItemId: childSku, quantity }, checker);
  await configure("2");
  const join = (id: string, detach = false) => f.service.execute({ ...keys(), action: "ASSEMBLE", parentInventoryItemId: physicalIds[0], componentInventoryItemId: id, detach }, checker);
  await join(physicalIds[1]); await join(physicalIds[2]);
  const request = await f.createRequest("1", "LOAN"); await f.approve(request.id);
  const borrow = (requestItemId = request.itemId) => f.service.execute({ ...keys(), action: "FULFILL_ASSEMBLY", parentInventoryItemId: physicalIds[0], requestItemId, expectedVersion: 1,
    destinationLocationId: f.inventory.second.locationId, custodianPartyId: partyId }, checker);
  return { ...f, checker, childSku, physicalIds, partyId, configure, join, request, borrow };
}

actual("AC-15: intact set moves, loans and returns atomically with one demand and per-identity obligations", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await assemblyFixture(pool, redis);
    const actorRows=await rows(pool,"SELECT attached_by,detached_by FROM sms_warehouse.wh_assembly_members WHERE parent_inventory_item_id=?",[f.physicalIds[0]]);
    expect(actorRows.length).toBe(2);expect(actorRows.every(row=>row.attached_by===f.checker.employeeId&&row.detached_by===null)).toBe(true);
    await rejects(f.service.execute({...keys(),action:"ASSEMBLE",parentInventoryItemId:f.physicalIds[0],componentInventoryItemId:f.physicalIds[0]},f.checker),/INVENTORY_ASSEMBLY_CYCLE/u);
    expect((await rows(pool,"SELECT id FROM sms_warehouse.wh_assembly_members WHERE parent_inventory_item_id=?",[f.physicalIds[0]])).length).toBe(2);
    await rejects(f.service.execute({...keys(),action:"MOVE_ASSEMBLY",parentInventoryItemId:f.physicalIds[1],destinationLocationId:f.inventory.second.locationId,reason:"A component is not an independent set"},f.checker),/INVENTORY_ASSEMBLY_ROOT_REQUIRED/u);
    const movement = await f.service.execute({ ...keys(), action: "MOVE_ASSEMBLY", parentInventoryItemId: f.physicalIds[0], destinationLocationId: f.inventory.second.locationId, reason: "Synthetic complete set storage" }, f.checker);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?", [movement.id]))[0].n)).toBe(3);
    await f.service.execute({ ...keys(), action: "MOVE_ASSEMBLY", parentInventoryItemId: f.physicalIds[0], destinationLocationId: f.inventory.first.locationId, reason: "Synthetic complete set return to issue area" }, f.checker);
    const command = { ...keys(), action: "FULFILL_ASSEMBLY", parentInventoryItemId: f.physicalIds[0], requestItemId: f.request.itemId, expectedVersion: 1,
      destinationLocationId: f.inventory.second.locationId, custodianPartyId: f.partyId };
    const borrowed = await f.service.execute(command, f.checker);
    expect(await f.service.execute({ ...command, operationKey: `acceptance:${randomUUID()}` }, f.checker)).toEqual(borrowed);
    const loans = await rows(pool, "SELECT l.id,l.issued_qty,l.status FROM sms_warehouse.wh_loans l WHERE l.transaction_item_id=?", [f.request.itemId]);
    expect(loans.length).toBe(3); expect(loans.every(loan => loan.issued_qty === "1.000000" && loan.status === "OPEN")).toBe(true);
    const visible=(await f.service.read("loans",f.maker,true)).rows.filter(row=>row.requestItemId===f.request.itemId);
    expect(visible.filter(row=>row.itemId===f.childSku).length).toBe(2);
    expect(visible.filter(row=>row.itemId===f.inventory.itemId).length).toBe(1);
    expect(String((await rows(pool, "SELECT fulfilled_qty FROM sms_warehouse.wh_transaction_items WHERE id=?", [f.request.itemId]))[0].fulfilled_qty)).toBe("1.000000");
    await rejects(f.join(f.physicalIds[1], true), /INVENTORY_ASSEMBLY_IN_USE/u);
    await f.configure("3");
    const returned = await f.service.execute({ ...keys(), action: "RETURN_ASSEMBLY", parentInventoryItemId: f.physicalIds[0], destinationLocationId: f.inventory.first.locationId }, f.checker);
    expect(returned.status).toBe("RETURNED");
    const closed = await rows(pool, "SELECT returned_qty,status FROM sms_warehouse.wh_loans WHERE transaction_item_id=?", [f.request.itemId]);
    expect(closed.every(loan => loan.status === "RETURNED" && loan.returned_qty === "1.000000")).toBe(true);
    await rejects(f.service.execute({ ...keys(), action: "MOVE_ASSEMBLY", parentInventoryItemId: f.physicalIds[0], destinationLocationId: f.inventory.second.locationId, reason: "Incomplete under revised standard" }, f.checker), /INVENTORY_ASSEMBLY_INCOMPLETE/u);
    await f.configure("2");
    await f.join(f.physicalIds[1], true);
    const detached=(await rows(pool,"SELECT attached_by,detached_by,joined_at,detached_at,detached_at>=joined_at chronology_valid FROM sms_warehouse.wh_assembly_members WHERE parent_inventory_item_id=? AND component_inventory_item_id=?",[f.physicalIds[0],f.physicalIds[1]]))[0];
    expect(detached).toMatchObject({attached_by:f.checker.employeeId,detached_by:f.checker.employeeId});
    expect(String(detached.chronology_valid)).toBe("1");
    expect(detached.joined_at).not.toBeNull();expect(detached.detached_at).not.toBeNull();
    const active = await rows(pool, "SELECT id,inventory_item_id FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id IN (?,?,?) AND presence_active=1", f.physicalIds);
    const connection = await pool.getConnection();
    try {
      const available = await getAvailability(connection, active.map(row => String(row.id)));
      expect(available.find(row => row.inventory_item_id === f.physicalIds[0])?.free_qty).toBe("0.000000");
      expect(available.find(row => row.inventory_item_id === f.physicalIds[1])?.free_qty).toBe("1.000000");
      expect(available.find(row => row.inventory_item_id === f.physicalIds[2])?.free_qty).toBe("0.000000");
    } finally { connection.release(); }
    const childRequest = await f.service.execute({ ...keys(), action: "REQUEST", carId: "00000000-0000-4000-8000-000000000004", items: [{ itemId: f.childSku, quantity: "1", purpose: "LOAN", returnDeadlineAt: new Date(Date.now() + 86_400_000).toISOString() }] }, f.maker);
    await f.approve(childRequest.id);
    const childItem = String((await rows(pool, "SELECT id FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?", [childRequest.id]))[0].id);
    const sourceId = String(active.find(row => row.inventory_item_id === f.physicalIds[1])!.id);
    const childLoan = await f.service.execute({ ...keys(), action: "FULFILL", requestItemId: childItem, expectedVersion: 1, sourceBalanceId: sourceId,
      destination: { ...f.inventory.second, inventoryItemId: f.physicalIds[1], custodianPartyId: f.partyId }, quantity: "1", presenceMove: true }, f.checker);
    expect(childLoan.status).toBe("FULFILLED");
    await rejects(f.service.execute({ ...keys(), action: "MOVE_ASSEMBLY", parentInventoryItemId: f.physicalIds[0], destinationLocationId: f.inventory.second.locationId, reason: "Missing one borrowed socket" }, f.checker), /INVENTORY_ASSEMBLY_INCOMPLETE/u);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id IN (?,?,?) AND presence_active=1", f.physicalIds))[0].n)).toBe(3);
  });
});

actual("AC-15/APP-05: group posting rollback and concurrent loans preserve exactly one active physical set", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await assemblyFixture(pool, redis), broken = { ...keys(), action: "FULFILL_ASSEMBLY", parentInventoryItemId: f.physicalIds[0], requestItemId: f.request.itemId, expectedVersion: 1,
      destinationLocationId: 2147483647, custodianPartyId: f.partyId };
    await rejects(f.service.execute(broken, f.checker), /INVENTORY_LOCATION_NOT_FOUND/u);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [broken.businessEventKey]))[0].n)).toBe(0);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?", [broken.businessEventKey]))[0].n)).toBe(0);
    const second = await f.createRequest("1", "LOAN"); await f.approve(second.id);
    const attempts = await Promise.allSettled([f.borrow(), f.borrow(second.itemId)]);
    expect(attempts.filter(result => result.status === "fulfilled").length).toBe(1);
    expect(attempts.filter(result => result.status === "rejected").length).toBe(1);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_loans WHERE transaction_item_id IN (?,?)", [f.request.itemId, second.itemId]))[0].n)).toBe(3);
    expect(String((await rows(pool, "SELECT CAST(SUM(fulfilled_qty) AS CHAR) qty FROM sms_warehouse.wh_transaction_items WHERE id IN (?,?)", [f.request.itemId, second.itemId]))[0].qty)).toBe("1.000000");
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id IN (?,?,?) AND presence_active=1", f.physicalIds))[0].n)).toBe(3);
  });
});
