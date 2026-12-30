import { randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import type { RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createWarehouseFixture, commandIdentity } from "../../../../tools/acceptance/warehouse-fixture";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { createInventoryFixture, executeInventory } from "../../../../tools/acceptance/inventory-fixture";
import { syntheticFixture } from "../../../../tools/local/synthetic";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;

actual("inventory tracking closes a multi-SKU request only after every current approved line is fulfilled", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), second = await createInventoryFixture(pool, "10");
    const request = await f.service.execute({ ...commandIdentity(), action: "REQUEST", carId: syntheticFixture.virtualUnitId,
      items: [{ itemId: f.inventory.itemId, quantity: "1", purpose: "INSTALL" }, { itemId: second.itemId, quantity: "2", purpose: "INSTALL" }] }, f.maker);
    const read = async () => (await f.service.read("requests", f.maker, true, { requestId: request.id })).rows[0]!;
    expect(await read()).toMatchObject({ status: "SUBMITTED", fulfillmentStatus: "OPEN" });
    await f.approve(request.id);
    const [items] = await pool.query<RowDataPacket[]>("SELECT id,item_id FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?", [request.id]);
    const firstId = String(items.find(item => item.item_id === f.inventory.itemId)!.id), secondId = String(items.find(item => item.item_id === second.itemId)!.id);
    const fulfill = (requestItemId: string, sourceBalanceId: string, quantity: string) => f.service.execute({ ...commandIdentity(), action: "FULFILL", requestItemId, expectedVersion: 1, sourceBalanceId, quantity, destination: sourceBalanceId === f.inventory.firstBalanceId ? f.inventory.second : second.second }, f.checker);
    await fulfill(firstId, f.inventory.firstBalanceId, "1");
    expect(await read()).toMatchObject({ status: "APPROVED", fulfillmentStatus: "PARTIAL" });
    await fulfill(secondId, second.firstBalanceId, "1");
    expect(await read()).toMatchObject({ status: "APPROVED", fulfillmentStatus: "PARTIAL" });
    await fulfill(secondId, second.firstBalanceId, "1");
    expect(await read()).toMatchObject({ status: "APPROVED", fulfillmentStatus: "CLOSED" });
  });
});

actual("inventory loan tracking preserves exact outstanding quantity and overdue scope through partial and full return", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), request = await f.createRequest("6", "LOAN");
    await f.approve(request.id);
    const custodian = randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic overdue borrower',1)", [custodian, f.maker.employeeId]);
    const loan = await f.service.execute({ ...commandIdentity(), action: "FULFILL", requestItemId: request.itemId, expectedVersion: 1, quantity: "6", sourceBalanceId: f.inventory.firstBalanceId, destination: { ...f.inventory.second, custodianPartyId: custodian } }, f.checker);
    const [held] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND custodian_party_id=?", [f.inventory.itemId, custodian]);
    const read = () => f.service.read("loans", f.maker, true, { requestId: request.id });
    expect((await read()).rows[0]).toMatchObject({ id: loan.id, outstandingQuantity: "6.000000", isOverdue: false });
    await pool.execute("UPDATE sms_warehouse.wh_loans SET return_deadline_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 DAY) WHERE id=?", [loan.id]);
    expect((await read()).rows[0]).toMatchObject({ outstandingQuantity: "6.000000", isOverdue: true });
    expect((await read()).summary.overdueLoanCount).toBe(1);
    const other = await f.service.read("loans", f.checker, true, { requestId: request.id });
    expect(other.rows).toEqual([]);
    expect(other.summary.overdueLoanCount).toBe(0);
    const back = (quantity: string) => f.service.execute({ ...commandIdentity(), action: "RETURN_LOAN", loanId: loan.id, sourceBalanceId: String(held[0]!.id), quantity, destination: f.inventory.first }, f.checker);
    await back("2.000001");
    expect((await read()).rows[0]).toMatchObject({ status: "PARTIAL", outstandingQuantity: "3.999999", isOverdue: true });
    await back("3.999999");
    expect((await read()).rows[0]).toMatchObject({ status: "RETURNED", outstandingQuantity: "0.000000", isOverdue: false });
    expect((await read()).summary.overdueLoanCount).toBe(0);
  });
});

actual("inventory movement history exposes sanitized posting reason only on the scoped canonical movement page", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), occurredAt = "2026-01-01T01:02:03.000Z";
    const posting = await f.service.execute({ ...commandIdentity(), action: "POST", movementType: "TRANSFER", occurredAt,
      items: [{ itemId: f.inventory.itemId, quantity: "1", sourceBalanceId: f.inventory.firstBalanceId, destination: f.inventory.second }], reason: "Catatan terlambat; Bearer synthetic-private-reason" }, f.checker);
    const actor = { ...f.checker, permissions: [...f.checker.permissions, "WAREHOUSE_VIEW"] };
    const page = await f.service.read("movements", actor, false, { search: posting.id, limit: 1 });
    expect(page.rows.length).toBe(1);
    expect(page.rows[0]).toMatchObject({ id: posting.id, reason: "Catatan terlambat; Bearer [redacted]" });
    expect(new Date(String(page.rows[0]!.occurredAt)).toISOString()).toBe(occurredAt);
    expect(Object.hasOwn(page.rows[0]!, "new_data")).toBe(false);
    expect(Object.hasOwn(page.rows[0]!, "request_hash")).toBe(false);
    const own = { ...f.maker, permissions: ["WAREHOUSE_REQUEST_VIEW_OWN"] };
    await expect(f.service.read("movements", own, true)).rejects.toThrow("INVENTORY_FORBIDDEN");
  });
});

actual("Warehouse list search/status and exact sorting run before server pagination and preserve own scope",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),marker=`search-%_=${randomUUID()}`;
  const requests=await Promise.all(["A","B","C"].map(async letter=>{const request=await f.createRequest("1");await pool.execute("UPDATE sms_warehouse.wh_transactions SET request_number=? WHERE id=?",[`${marker}-${letter}`,request.id]);return request;}));
  const page=await f.service.read("requests",f.maker,true,{search:marker,status:"SUBMITTED",sortBy:"requestNumber",sortDirection:"desc",limit:1,offset:1});
  expect(page.rows.map(row=>row.id)).toEqual([requests[1].id]);expect(page.pagination).toMatchObject({offset:1,limit:1,total:3,hasMore:true});
  const empty=await f.service.read("requests",f.checker,true,{search:marker,limit:1});expect(empty.rows).toEqual([]);expect(empty.pagination?.total).toBe(0);
  const exact=await f.service.read("requests",f.maker,true,{requestId:requests[0].id,limit:1});expect(exact.rows.map(row=>row.id)).toEqual([requests[0].id]);
  const exactLines=await f.service.read("references",f.maker,true,{reference:"requestItems",requestId:requests[0].id,limit:1});expect(exactLines.references.requestItems.map(row=>row.id)).toEqual([requests[0].itemId]);expect(exactLines.pagination?.total).toBe(1);
  const hiddenLines=await f.service.read("references",f.checker,true,{reference:"requestItems",requestId:requests[0].id});expect(hiddenLines.rows).toEqual([]);
  await expect(f.service.read("requests",f.maker,true,{sortBy:"id; DROP TABLE x"})).rejects.toThrow("INVENTORY_FILTER_INVALID");
  await expect(f.service.read("requests",f.maker,true,{status:"APPROVED' OR 1=1"})).rejects.toThrow("INVENTORY_FILTER_INVALID");
 });
});

actual("inventory read: requests beyond 300 stay pageable, aggregate counts are actual, and own scope stays private", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), original = await f.createRequest("1");
    const [headers] = await pool.query<RowDataPacket[]>("SELECT * FROM sms_warehouse.wh_transactions WHERE id=?", [original.id]);
    const h = headers[0]!;
    const ids = Array.from({ length: 305 }, () => randomUUID());
    const values = ids.flatMap(id => [id, h.transaction_type, h.item_category, h.car_id, h.car_name, h.employee_id, h.employee_name, h.division_id, h.division_name, h.item_name, h.item_master_id, "1.000000", h.uom, h.requester_id, `SYN-READ-${id}`]);
    await pool.query(`INSERT INTO sms_warehouse.wh_transactions (id,transaction_type,item_category,car_id,car_name,employee_id,employee_name,division_id,division_name,item_name,item_master_id,qty,uom,requester_id,request_number) VALUES ${ids.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",")}`, values);
    await pool.query(`INSERT INTO sms_warehouse.wh_transaction_items (id,transaction_id,item_id,purpose,original_qty,revised_qty) VALUES ${ids.map(() => "(?,?,?,'INSTALL',1,1)").join(",")}`, ids.flatMap(id => [randomUUID(), id, f.inventory.itemId]));
    const hidden = await f.service.execute({ ...commandIdentity(), action: "REQUEST", carId: syntheticFixture.virtualUnitId, items: [{ itemId: f.inventory.itemId, quantity: "1", purpose: "INSTALL" }] }, f.checker);
    const first = await f.service.read("requests", f.maker, true, { offset: 0, limit: 300 });
    const second = await f.service.read("requests", f.maker, true, { offset: 300, limit: 300 });
    expect(first.rows.length).toBe(300);
    expect(second.rows.length).toBe(6);
    expect(first.pagination).toEqual({ offset: 0, limit: 300, total: 306, hasMore: true });
    expect(second.pagination).toEqual({ offset: 300, limit: 300, total: 306, hasMore: false });
    expect(first.summary.requestCount).toBe(306);
    expect(new Set([...first.rows, ...second.rows].map(row => row.id)).size).toBe(306);
    expect([...first.rows, ...second.rows].some(row => row.id === hidden.id)).toBe(false);
    expect(second.rows.every(row => Array.isArray(row.items) && row.items.length === 1)).toBe(true);
    expect(first.summary.positionCount).toBe(0);
    const global=await f.service.read("movements",{...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_VIEW"],scope:{...f.checker.scope,canViewAllUnits:true}},false,{limit:1});
    const [totals]=await pool.query<RowDataPacket[]>("SELECT (SELECT COUNT(*) FROM sms_warehouse.wh_inventory_movements) movements,(SELECT COUNT(*) FROM sms_warehouse.wh_inventory_balances) positions,(SELECT COUNT(*) FROM sms_warehouse.wh_inventory_movement_items) legs");
    expect(global.summary.movementCount).toBe(Number(totals[0].movements));
    expect(global.summary.positionCount).toBe(Number(totals[0].positions));
    expect(Number(totals[0].legs)).toBeGreaterThan(Number(totals[0].movements));
    const empty = await f.service.read("requests", f.maker, true, { offset: 306, limit: 10 });
    expect(empty.rows).toEqual([]);
    expect(empty.pagination?.total).toBe(306);
    expect(empty.pagination?.hasMore).toBe(false);
    const itemPicker = await f.service.read("references", f.maker, true, { reference: "requestItems", search: "Synthetic inventory acceptance item", limit: 5 });
    expect(itemPicker.pagination?.total).toBe(306);
    expect(itemPicker.references.requestItems.length).toBe(5);
    expect(itemPicker.references.items).toEqual([]);
  });
});

actual("inventory read: scoped units are filtered before the reference limit and unrelated units remain hidden", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), unit = randomUUID(), unrelated = randomUUID();
    const preceding = Array.from({ length: 1001 }, () => randomUUID());
    await pool.query(`INSERT INTO sms_db.cars(id,unit_name,unit_type,status) VALUES ${preceding.map(() => "(?,'AAA synthetic unrelated read','VIRTUAL','PLAN')").join(",")}`, preceding);
    await pool.query("INSERT INTO sms_db.cars(id,unit_name,unit_type,status) VALUES (?,'ZZZ synthetic scoped read','VIRTUAL','PLAN'),(?,'ZZZ synthetic private read','VIRTUAL','PLAN')", [unit, unrelated]);
    const viewer = { ...f.maker, permissions: [...f.maker.permissions, "WAREHOUSE_VIEW"], scope: { canViewAllUnits: false, canViewAssignedUnits: false, unitIds: [unit], divisionIds: [], managedDivisionIds: [] } };
    const references = await f.service.read("references", viewer);
    expect(references.references.units.map(row => row.id)).toEqual([unit]);
    expect(references.referenceMeta?.units).toEqual({ limit: 25, returned: 1, truncated: false });
    expect(references.references.units.some(row => row.id === unrelated)).toBe(false);
    const picker = await f.service.read("references", viewer, false, { reference: "units", search: "ZZZ synthetic" });
    expect(picker.references.units.map(row => row.id)).toEqual([unit]);
    expect(picker.pagination?.total).toBe(1);
    const owner = { ...viewer, scope: { ...viewer.scope, unitIds: [syntheticFixture.virtualUnitId] } };
    const ownRequest = await f.createRequest("1");
    const visible = await f.service.read("requests", viewer);
    expect(visible.rows.some(row => row.id === ownRequest.id)).toBe(true);
    const stranger = { ...owner, employeeId: f.checker.employeeId, scope: viewer.scope };
    const hidden = await f.service.read("requests", stranger);
    expect(hidden.rows.some(row => row.id === ownRequest.id)).toBe(false);
  });
});

actual("inventory read: custody recipient sees their own loan without owning the original request", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), request = await f.createRequest("6", "LOAN");
    await f.approve(request.id);
    const firstParty = randomUUID(), secondParty = randomUUID();
    await pool.query("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic read initial custody',1),(?,'EMPLOYEE',?,'Synthetic read current custody',1)", [firstParty, f.maker.employeeId, secondParty, f.checker.employeeId]);
    const loan = await f.service.execute({ ...commandIdentity(), action: "FULFILL", requestItemId: request.itemId, expectedVersion: 1, quantity: "6", sourceBalanceId: f.inventory.firstBalanceId, destination: { ...f.inventory.second, custodianPartyId: firstParty } }, f.checker);
    const [first] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND custodian_party_id=?", [f.inventory.itemId, firstParty]);
    await f.service.execute({ ...commandIdentity(), action: "TRANSFER_LOAN_CUSTODY", loanId: loan.id, sourceBalanceId: first[0]!.id, quantity: "6", destination: { ...f.inventory.second, custodianPartyId: secondParty }, newBorrowerId: f.checker.employeeId }, f.checker);
    const recipient = await f.service.read("loans", f.checker, true), former = await f.service.read("loans", f.maker, true);
    expect(recipient.rows.some(row => row.id === loan.id)).toBe(true);
    expect(recipient.references.loans.some(row => row.id === loan.id)).toBe(true);
    expect(recipient.summary.openLoanCount).toBe(1);
    expect(former.rows.some(row => row.id === loan.id)).toBe(false);
    expect(former.summary.openLoanCount).toBe(0);
    expect(recipient.references.positions).toEqual([]);
    expect(recipient.summary.positionCount).toBe(0);
    const recipientPicker = await f.service.read("references", f.checker, true, { reference: "loans", search: loan.id });
    const formerPicker = await f.service.read("references", f.maker, true, { reference: "loans", search: loan.id });
    expect(recipientPicker.references.loans.map(row => row.id)).toEqual([loan.id]);
    expect(formerPicker.references.loans).toEqual([]);
  });
});

actual("inventory read: remote item search reaches beyond 1000 by alias, part number and code with real pagination", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis), marker = randomUUID(), literalAlias = `Alias %_=${marker}`;
    const preceding = Array.from({ length: 1001 }, () => randomUUID());
    await pool.query(`INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,is_active) VALUES ${preceding.map(() => "(?,?,?,'TOOLS','pcs',1)").join(",")}`, preceding.flatMap(id => [id, `SYN-READ-${id}`, `AAA ${marker}`]));
    await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_name=?,part_number=? WHERE id=?", [`ZZZ ${marker}`, `PN-${marker}`, f.inventory.itemId]);
    await pool.execute("INSERT INTO sms_warehouse.wh_item_aliases(item_id,alias,source) VALUES (?,?,'MANUAL')", [f.inventory.itemId, literalAlias]);
    const initial = await f.service.read("references", f.maker, true);
    expect(initial.references.items.some(row => row.id === f.inventory.itemId)).toBe(false);
    expect(initial.references.items.length).toBe(25);
    expect(initial.referenceMeta?.items.truncated).toBe(true);
    for (const search of [literalAlias, `PN-${marker}`, `QA-${f.inventory.itemId}`]) {
      const result = await f.service.read("references", f.maker, true, { reference: "items", search });
      expect(result.references.items.map(row => row.id)).toEqual([f.inventory.itemId]);
      expect(result.pagination?.total).toBe(1);
      expect(result.references.units).toEqual([]);
      expect(result.references.positions).toEqual([]);
      expect(result.summary).toEqual({});
    }
    const page = await f.service.read("references", f.maker, true, { reference: "items", search: marker, limit: 25, offset: 1000 });
    expect(page.references.items.length).toBe(2);
    expect(page.pagination).toEqual({ offset: 1000, limit: 25, total: 1002, hasMore: false });
    expect(page.references.items.some(row => row.id === f.inventory.itemId)).toBe(true);
    const viewer = { ...f.maker, permissions: [...f.maker.permissions, "WAREHOUSE_VIEW"] };
    const position = await f.service.read("references", viewer, false, { reference: "positions", search: f.inventory.firstBalanceId });
    expect(position.references.positions.map(row => row.id)).toEqual([f.inventory.firstBalanceId]);
    expect(position.references.positions[0]!.availableQuantity).toBe("10.000000");
    expect(position.references.positions[0]!.label.includes(`ZZZ ${marker}`)).toBe(true);
    expect(position.references.items).toEqual([]);
    expect(position.pagination?.total).toBe(1);
  });
});

actual("inventory read: physical position metadata preserves exact quantity, ownership and identity in normal and searchable reads", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createOperationalFixture(pool, ["WAREHOUSE_STOCK_CARD_MANAGE", "WAREHOUSE_VIEW", "INVENTORY_POST"]);
    const env = { CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse", PURCHASE_DB_NAME: "sms_purchase", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
    const service = new DefaultInventoryService(pool, env), custodian = randomUUID(), lot = randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_lots(id,item_id,lot_number,created_by) VALUES (?,?,?,?)",[lot,f.inventory.itemId,`Synthetic metadata ${lot}`,f.actors.KD.employeeId]);
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic metadata custodian',1)", [custodian, f.actors.KD.employeeId]);
    const card = await service.execute({ ...commandIdentity(), action: "STOCK_CARD", carId: f.carId, label: "Synthetic metadata physical card", items: [{ itemId: f.inventory.itemId, physicalItemType: "CONTAINER" }] }, f.actors.KD);
    const [physical] = await pool.query<RowDataPacket[]>("SELECT p.id,p.stock_card_item_id FROM sms_warehouse.wh_inventory_items p JOIN sms_warehouse.wh_stock_card_items ci ON ci.id=p.stock_card_item_id WHERE ci.stock_card_id=?", [card.id]);
    const identity = physical[0]!, quantity = "900719925474.123456";
    const destination = { ...f.inventory.first, inventoryItemId: String(identity.id), stockCardItemId: String(identity.stock_card_item_id), custodianPartyId: custodian, lotId: lot };
    const opening = await executeInventory(pool, { businessEventKey: `read-metadata:${randomUUID()}`, movementType: "OPENING_BALANCE", items: [{ itemId: f.inventory.itemId, quantity, destination, presenceMove: true }] });
    const balanceId = opening.items[0]!.destinationBalanceId!;
    const remote = await service.read("references", f.actors.KD, false, { reference: "positions", search: balanceId });
    const position = remote.references.positions[0]!;
    const expected = { itemId: f.inventory.itemId, locationId: destination.locationId, ownerPartyId: destination.ownerPartyId, custodianPartyId: custodian, conditionCode: "GOOD", availabilityState: "AVAILABLE", inventoryItemId: identity.id, stockCardItemId: identity.stock_card_item_id, lotId: lot, presence: true };
    expect(position).toMatchObject(expected);
    expect(position.quantity).toBe(quantity);
    expect(position.availableQuantity).toBe(quantity);
    const [before] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) total FROM sms_warehouse.wh_inventory_balances WHERE id<?", [balanceId]);
    const normal = await service.read("balances", f.actors.KD, false, { offset: Number(before[0]!.total), limit: 1 });
    expect(normal.rows[0]!.id).toBe(balanceId);
    expect(normal.rows[0]).toMatchObject(expected);
    expect(normal.rows[0]!.quantity).toBe(quantity);
    const reference = normal.references.positions[0]!;
    const [stored] = await pool.query<RowDataPacket[]>("SELECT location_id,owner_party_id,custodian_party_id,condition_code,availability_state,inventory_item_id,stock_card_item_id,lot_id,presence_active FROM sms_warehouse.wh_inventory_balances WHERE id=?", [reference.id]);
    const row = stored[0]!;
    expect(reference).toMatchObject({ locationId: row.location_id, ownerPartyId: row.owner_party_id, custodianPartyId: row.custodian_party_id, conditionCode: row.condition_code, availabilityState: row.availability_state, inventoryItemId: row.inventory_item_id, stockCardItemId: row.stock_card_item_id, lotId: row.lot_id, presence: Boolean(row.presence_active) });
    const scoped = { ...f.actors.KD, scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } };
    const hidden = await service.read("references", scoped, false, { reference: "positions", search: balanceId });
    expect(hidden.references.positions).toEqual([]);
    expect(hidden.pagination?.total).toBe(0);
  });
});
