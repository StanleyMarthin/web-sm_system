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

actual("typed material issue and partial return preserve omitted container identity and reject an unrelated destination unit",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("10","MATERIAL"),physicalId=randomUUID(),partyId=randomUUID();
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items(id,item_id,item_type,serial_number) VALUES (?,?,'CONTAINER','Synthetic omitted identity')",[physicalId,f.inventory.itemId]);
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic container custodian',1)",[partyId,f.maker.employeeId]);
  const opened=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"10",presenceMove:true,destination:{...f.inventory.first,inventoryItemId:physicalId}}]});
  await f.approve(request.id);
  const header=(await rows(pool,"SELECT car_id FROM sms_warehouse.wh_transactions WHERE id=?",[request.id]))[0];
  const other=(await rows(pool,"SELECT id FROM sms_db.cars WHERE id<>? LIMIT 1",[header.car_id]))[0];
  const card=await f.service.execute({...keys(),action:"STOCK_CARD",carId:String(other.id),label:"Synthetic other unit",items:[{itemId:f.inventory.itemId}]},{...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_STOCK_CARD_MANAGE"]});
  const cardItem=String((await rows(pool,"SELECT id FROM sms_warehouse.wh_stock_card_items WHERE stock_card_id=?",[card.id]))[0].id);
  await rejects(f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:f.inventory.firstBalanceId,quantity:"10",destination:{...f.inventory.second,custodianPartyId:partyId,stockCardItemId:cardItem}},f.checker),/INVENTORY_REQUEST_UNIT_MISMATCH/u);
  const issued=await f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:opened.items[0].destinationBalanceId,quantity:"10",presenceMove:true,destination:{...f.inventory.second,custodianPartyId:partyId}},f.checker);
  const field=String((await rows(pool,"SELECT balance_id FROM sms_warehouse.wh_material_issues WHERE id=?",[issued.id]))[0].balance_id);
  await f.service.execute({...keys(),action:"CONSUME_MATERIAL",materialIssueId:issued.id,sourceBalanceId:field,quantity:"7"},f.maker);
  await f.service.execute({...keys(),action:"RETURN_MATERIAL",materialIssueId:issued.id,sourceBalanceId:field,quantity:"3",presenceMove:true,destination:f.inventory.first},f.checker);
  const active=await rows(pool,"SELECT inventory_item_id,qty,location_id,presence_active FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1",[physicalId]);
  expect(active.length).toBe(1);expect(active[0].qty).toBe("3.000000");expect(Number(active[0].location_id)).toBe(f.inventory.first.locationId);
  const visible=await f.service.read("references",{...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_VIEW"]},false,{reference:"physicalItems",search:physicalId});
  expect(visible.references.physicalItems.map(row=>row.id)).toEqual([physicalId]);
 });
});

actual("AC-06: issue10, consume7 and return3 preserve custody and record only actual job usage", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), request = await f.createRequest("10", "MATERIAL");
    const jobId = randomUUID(), partyId = randomUUID();
    const header = (await rows(pool, "SELECT car_id,division_id FROM sms_warehouse.wh_transactions WHERE id=?", [request.id]))[0];
    await pool.execute("INSERT INTO sms_db.sm_jobdesc_countdown(id,car_id,division_id,work_description) VALUES (?,?,?,'Synthetic material job')", [jobId, header.car_id, header.division_id]);
    await pool.execute("UPDATE sms_warehouse.wh_transaction_items SET countdown_id=? WHERE id=?", [jobId, request.itemId]);
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic material custodian',1)", [partyId, f.maker.employeeId]);
    await f.approve(request.id);
    const issued = await f.service.execute({ ...keys(), action: "FULFILL", requestItemId: request.itemId, expectedVersion: 1, sourceBalanceId: f.inventory.firstBalanceId,
      destination: { ...f.inventory.second, custodianPartyId: partyId }, quantity: "10" }, f.checker);
    const issue = (await rows(pool, "SELECT * FROM sms_warehouse.wh_material_issues WHERE id=?", [issued.id]))[0], fieldId = String(issue.balance_id);
    expect(String(issue.issued_qty)).toBe("10.000000");
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_material_usage WHERE warehouse_trx_id=?", [request.id]))[0].n)).toBe(0);
    const connection = await pool.getConnection();
    try { const [available] = await getAvailability(connection, [fieldId]); expect(available.free_qty).toBe("0.000000"); expect(available.material_qty).toBe("10.000000"); }
    finally { connection.release(); }
    await rejects(f.service.execute({ ...keys(), action: "POST", movementType: "TRANSFER", reason: "Synthetic untyped material bypass", items: [{ itemId: f.inventory.itemId, sourceBalanceId: fieldId, destination: f.inventory.first, quantity: "1" }] }, f.checker), /INVENTORY_INSUFFICIENT_AVAILABLE/u);
    await rejects(f.service.execute({ ...keys(), action: "CONSUME_MATERIAL", materialIssueId: issued.id, sourceBalanceId: fieldId, quantity: "1" }, { ...f.checker, permissions: ["WAREHOUSE_REQUEST"] }), /INVENTORY_FORBIDDEN/u);
    const consume = { ...keys(), action: "CONSUME_MATERIAL", materialIssueId: issued.id, sourceBalanceId: fieldId, quantity: "7", notes: "Synthetic actual usage" };
    const consumed = await f.service.execute(consume, { ...f.maker, permissions: ["WAREHOUSE_REQUEST"] });
    expect(consumed.status).toBe("PARTIAL");
    expect(await f.service.execute({ ...consume, operationKey: `acceptance:${randomUUID()}` }, { ...f.maker, permissions: ["WAREHOUSE_REQUEST"] })).toEqual(consumed);
    const usage = await rows(pool, "SELECT qty,countdown_id,item_id FROM sms_warehouse.wh_material_usage WHERE warehouse_trx_id=?", [request.id]);
    expect(usage.length).toBe(1); expect(String(usage[0].qty)).toBe("7.000000"); expect(usage[0].countdown_id).toBe(jobId); expect(usage[0].item_id).toBe(f.inventory.itemId);
    const requesterView = await f.service.read("references", { ...f.maker, permissions: ["WAREHOUSE_REQUEST"] }, true);
    const visibleIssue = requesterView.references.materialIssues?.find(row => row.id === issued.id);
    expect(visibleIssue?.balanceId).toBe(fieldId); expect(visibleIssue?.remainingQuantity).toBe("3.000000");
    expect(requesterView.references.positions.length).toBe(0);
    await rejects(f.service.execute({ ...keys(), action: "RETURN_MATERIAL", materialIssueId: issued.id, sourceBalanceId: fieldId, quantity: "4", destination: f.inventory.first }, f.checker), /INVENTORY_MATERIAL_QUANTITY_EXCEEDED/u);
    const returned = await f.service.execute({ ...keys(), action: "RETURN_MATERIAL", materialIssueId: issued.id, sourceBalanceId: fieldId, quantity: "3", destination: f.inventory.first }, f.checker);
    expect(returned.status).toBe("CLOSED");
    const settled = (await rows(pool, "SELECT issued_qty,consumed_qty,returned_qty FROM sms_warehouse.wh_material_issues WHERE id=?", [issued.id]))[0];
    expect([settled.issued_qty, settled.consumed_qty, settled.returned_qty]).toEqual(["10.000000", "7.000000", "3.000000"]);
    expect(String((await rows(pool, "SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [fieldId]))[0].qty)).toBe("0.000000");
    expect(String((await rows(pool, "SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0].qty)).toBe("3.000000");
  });
});

actual("AC-06/APP-05: simultaneous consumption and return cannot exceed the outstanding field material", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), request = await f.createRequest("10", "MATERIAL"), partyId = randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic material custodian',1)", [partyId, f.maker.employeeId]);
    await f.approve(request.id);
    const issued = await f.service.execute({ ...keys(), action: "FULFILL", requestItemId: request.itemId, expectedVersion: 1, sourceBalanceId: f.inventory.firstBalanceId,
      destination: { ...f.inventory.second, custodianPartyId: partyId }, quantity: "10" }, f.checker);
    const fieldId = String((await rows(pool, "SELECT balance_id FROM sms_warehouse.wh_material_issues WHERE id=?", [issued.id]))[0].balance_id);
    const results = await Promise.allSettled([
      f.service.execute({ ...keys(), action: "CONSUME_MATERIAL", materialIssueId: issued.id, sourceBalanceId: fieldId, quantity: "7" }, f.maker),
      f.service.execute({ ...keys(), action: "RETURN_MATERIAL", materialIssueId: issued.id, sourceBalanceId: fieldId, quantity: "7", destination: f.inventory.first }, f.checker),
    ]);
    expect(results.filter(result => result.status === "fulfilled").length).toBe(1);
    expect(results.filter(result => result.status === "rejected").length).toBe(1);
    const issue = (await rows(pool, "SELECT CAST(consumed_qty+returned_qty AS CHAR) total FROM sms_warehouse.wh_material_issues WHERE id=?", [issued.id]))[0];
    expect(issue.total).toBe("7.000000");
    expect(String((await rows(pool, "SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [fieldId]))[0].qty)).toBe("3.000000");
  });
});
