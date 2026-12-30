import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { MySqlCalendarRepository } from "@/repositories/calendar/calendar.repo";
import { MySqlPrRepository } from "@/repositories/pr/pr.repo";
import { ApprovalCoordinator, type ApprovalRedis } from "@/services/approval/approval.service";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { createPurchaseApprovalAdapters } from "@/services/purchase/purchase-approval";
import { documentHash } from "@/services/transactions/business-transaction";
import { parseQuantity,formatQuantity } from "@/services/transactions/decimal";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { getAvailability } from "@/services/inventory/inventory-engine";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
async function rows(pool: Pool, sql: string, values: unknown[] = []) { return (await pool.query<RowDataPacket[]>(sql, values))[0]; }
const dateValue=(value:unknown)=>new Date(value instanceof Date?value.getTime():String(value));

actual("Planning material readiness waits for canonical GR QC and full handover, and reopens after accepted return",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis,"QUANTITY","20",true);
  await pool.execute("UPDATE sms_db.cars SET unit_type='PHYSICAL',contract_delivery_date='2026-12-06' WHERE id=?",[f.op.carId]);
  const planning=new MySqlCalendarRepository(()=>pool,env,{} as never);
  const read=async()=>{const result=await planning.listPlanningUnitsForRisk({employeeId:f.maker.employeeId,scope:f.maker.scope,weekStartDate:"2026-12-01",weekEndDate:"2026-12-07"});return result.find(row=>row.carId===f.op.carId)!;};
  expect((await read()).materialReady).toBe(false);
  const receipt=await f.service.execute(f.maker,{...keys(),type:"receipt.create",poId:f.orderId,items:[{...f.base,qty:"20"}]});
  const gr=(await rows(pool,"SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?",[receipt.id]))[0];
  expect((await read()).materialReady).toBe(false);
  await f.inspect(String(gr.id),"10");expect((await read()).materialReady).toBe(false);
  await f.handover(String(gr.id),"10");expect((await read()).materialReady).toBe(false);
  await f.inspect(String(gr.id),"10");expect((await read()).materialReady).toBe(false);
  const handed=await f.handover(String(gr.id),"10");expect((await read()).materialReady).toBe(true);
  const position=(await rows(pool,"SELECT m.destination_balance_id id FROM sms_purchase.pur_handover_items h JOIN sms_warehouse.wh_inventory_movement_items m ON m.id=h.movement_item_id WHERE h.handover_id=? LIMIT 1",[handed.id]))[0];
  await f.service.execute(f.maker,{...keys(),type:"return.create",reason:"Synthetic planning accepted return",items:[{grItemId:String(gr.id),sourceBalanceId:String(position.id),qty:"1",disposition:"ACCEPTED",resolution:"REPLACE"}]});
  expect((await read()).materialReady).toBe(false);
 });
});

actual("GR mandatory handover: accepted goods remain unavailable until canonical handover, including partial handover and return",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis,"QUANTITY","3",false,["INVENTORY_POST"]);
  const [savedLocation]=await pool.execute("INSERT INTO sms_warehouse.wh_storage_locations(location_type,label,is_active) VALUES ('GUDANG',?,1)",[`Synthetic pending handover ${randomUUID()}`]);
  const receipt=await f.service.execute(f.maker,{...keys(),type:"receipt.create",poId:f.orderId,items:[{...f.base,locationId:(savedLocation as {insertId:number}).insertId,qty:"3"}]});
  const gr=(await rows(pool,"SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?",[receipt.id]))[0];
  await f.inspect(String(gr.id),"3");
  const accepted=String((await rows(pool,"SELECT accepted_balance_id FROM sms_purchase.pur_gr_items WHERE id=?",[gr.id]))[0].accepted_balance_id);
  const available=async(id:string)=>{const c=await pool.getConnection();try{return(await getAvailability(c,[id]))[0].free_qty;}finally{c.release();}};
  expect(await available(accepted)).toBe("0.000000");
  const inventory=new DefaultInventoryService(pool,env),before=(await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n;
  await rejects(inventory.execute({...keys(),action:"POST",movementType:"TRANSFER",reason:"Synthetic direct issue before handover",items:[{itemId:f.itemId,quantity:"1",sourceBalanceId:accepted,destination:{...f.op.inventory.second,custodianPartyId:f.parties[0]}}]},f.maker),/INVENTORY_HANDOVER_REQUIRED|INVENTORY_NOT_AVAILABLE/u);
  expect((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n).toBe(before);
  const handover={...keys(),type:"handover.create" as const,recipientEmployeeId:f.maker.employeeId,items:[{grItemId:String(gr.id),qty:"2",locationId:f.op.inventory.second.locationId,custodianPartyId:f.parties[0]}]};
  const results=await Promise.all(Array.from({length:5},()=>f.service.execute(f.maker,{...handover,operationKey:keys().operationKey})));
  expect(new Set(results.map(result=>result.id)).size).toBe(1);
  const handed=(await rows(pool,"SELECT i.destination_balance_id id FROM sms_purchase.pur_handover_items h JOIN sms_warehouse.wh_inventory_movement_items i ON i.id=h.movement_item_id WHERE h.handover_id=?",[results[0].id]))[0];
  expect(await available(String(handed.id))).toBe("2.000000");expect(await available(accepted)).toBe("0.000000");
  const beforeForged=(await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n;
  await rejects(inventory.execute({...keys(),action:"POST",movementType:"TRANSFER",reason:"Synthetic forged purchase status",items:[{itemId:f.itemId,quantity:"1",sourceBalanceId:String(handed.id),destination:{...f.op.inventory.first,availabilityState:"PENDING_HANDOVER"}}]},f.maker),/INVENTORY_PURCHASE_COMMAND_REQUIRED/u);
  expect((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n).toBe(beforeForged);
  await f.service.execute(f.maker,{...keys(),type:"return.create",reason:"Synthetic accepted remainder returned before handover",items:[{grItemId:String(gr.id),sourceBalanceId:accepted,qty:"1",disposition:"ACCEPTED",resolution:"REPLACE"}]});
  expect((await rows(pool,"SELECT received_qty,handed_qty,accepted_returned_qty FROM sms_purchase.pur_gr_items WHERE id=?",[gr.id]))[0]).toMatchObject({received_qty:"3.000000",handed_qty:"2.000000",accepted_returned_qty:"1.000000"});
  expect((await rows(pool,"SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE item_id=?",[f.itemId]))[0].qty).toBe("22.000000");
 });
});

actual("GR discrepancy: wrong SKU records actual quarantined stock without fulfilling PR and cannot pass acceptance QC",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis,"QUANTITY","20",true),wrong=randomUUID();
  await pool.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,tracking_policy,is_active) VALUES (?,?,?,'SPARE_PART','pcs','QUANTITY',1)",[wrong,`SYN-WRONG-${wrong}`,"Synthetic wrong delivered SKU"]);
  const command={...keys(),type:"receipt.create",poId:f.orderId,items:[{...f.base,qty:"20",receivedItemId:wrong}]};
  await rejects(f.service.execute(f.maker,command),/GR_DISCREPANCY_NOTES_REQUIRED/u);
  const receipt=await f.service.execute(f.maker,{...command,...keys(),items:[{...command.items[0],discrepancyNotes:"Synthetic vendor sent wrong SKU; replacement requested"}]});
  const item=(await rows(pool,"SELECT * FROM sms_purchase.pur_gr_items WHERE gr_id=?",[receipt.id]))[0];expect(item.item_id).toBe(wrong);
  expect((await rows(pool,"SELECT item_id,availability_state,CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[item.balance_id]))[0]).toMatchObject({item_id:wrong,availability_state:"HOLD",qty:"20.000000"});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_gr_allocations WHERE gr_item_id=?",[item.id]))[0].n)).toBe(0);
  await rejects(f.service.execute(f.checker,{...keys(),type:"receipt.inspect",grItemId:String(item.id),acceptedQty:"20",rejectedQty:"0",notes:"Synthetic forbidden acceptance"}),/GR_WRONG_SKU_ACCEPTANCE_FORBIDDEN/u);
  await f.service.execute(f.checker,{...keys(),type:"receipt.inspect",grItemId:String(item.id),acceptedQty:"0",rejectedQty:"20",notes:"Synthetic wrong item rejected"});
  const rejected=(await rows(pool,"SELECT rejected_balance_id FROM sms_purchase.pur_gr_items WHERE id=?",[item.id]))[0];
  await f.service.execute(f.maker,{...keys(),type:"return.create",reason:"Synthetic wrong SKU replacement",items:[{grItemId:String(item.id),sourceBalanceId:String(rejected.rejected_balance_id),qty:"20",disposition:"REJECTED",resolution:"REPLACE"}]});
  expect((await rows(pool,"SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[rejected.rejected_balance_id]))[0].qty).toBe("0.000000");
 });
});
async function fixture(pool: Pool, redis: ApprovalRedis, trackingPolicy: "QUANTITY" | "INDIVIDUAL" | "CONTAINER", quantity: string, allocated = false, extraPermissions: string[] = []) {
  const op = await createOperationalFixture(pool, ["PURCHASE_ACCEPT", "PURCHASE_VIEW", "PURCHASE_ORDER", "PURCHASE_RECEIVE", "PURCHASE_HANDOVER", "PURCHASE_RETURN", "PURCHASE_VENDOR_MANAGE", "QC_SUBMIT", "SYNTHETIC_CHECK", ...extraPermissions]);
  const maker = op.actors.KD, checker = op.actors.QA, service = new PurchaseService(pool, env), itemId = op.inventory.itemId;
  await pool.execute("UPDATE sms_warehouse.wh_item_master SET tracking_policy=? WHERE id=?", [trackingPolicy, itemId]);
  const vendor = await service.execute(maker, { ...keys(), type: "vendor.save", code: `QA-${randomUUID()}`, name: "Synthetic tracked receipt vendor", active: true });
  const adapters = createPurchaseApprovalAdapters(env);
  adapters.PO_REVISION!.policy = async () => {
    const policy = { version: "synthetic-physical-receipt-v1", makerChecker: true, stages: [{ code: "SYNTHETIC_CHECK", permission: "SYNTHETIC_CHECK", roleIds: [], employeeIds: [checker.employeeId], requiredCount: 1 }] };
    return { ...policy, hash: documentHash(policy) };
  };
  const approvals = new ApprovalCoordinator(adapters, pool, async () => redis, env);
  const allocations: Array<{ prItemId: string; qty: string }> = [];
  if (allocated) {
    const repo = new MySqlPrRepository(() => pool, env);
    const pr = await repo.create({ actorId: maker.employeeId, actorName: maker.fullName, divisionName: "Synthetic", scope: maker.scope }, {
      ...keys(), carId: op.carId, targetDivisionId: op.divisionId, panelId: null, divisionName: "Synthetic", targetDate: null, priority: "NORMAL", notes: null,
      items: [5, 15].map(qty => ({ masterItemId: itemId, itemName: "Synthetic allocated stock", description: null, originType: null, qty, uom: "pcs", estimatedPrice: 100, photoUrl: null })),
    });
    const run = await approvals.start({ subjectType: "PR", subjectId: pr.prId }, maker);
    await approvals.decide(run.runKey, op.actors.KP, "APPROVED"); await approvals.decide(run.runKey, op.actors.PM, "APPROVED");
    await service.execute(op.actors.KD_PURCHASE, { ...keys(), type: "request.accept", subjectType: "PR", subjectId: pr.prId, expectedVersion: 1 });
    for (const item of await rows(pool, "SELECT id,qty FROM sms_purchase.pur_pr_items WHERE pr_id=? ORDER BY id", [pr.prId])) allocations.push({ prItemId: String(item.id), qty: String(item.qty) });
  }
  const order = await service.execute(maker, { ...keys(), type: "order.create", vendorId: vendor.id, currency: "IDR", method: "NORMAL", items: [{ itemId, qty: quantity, unitPrice: "100", uom: "pcs", allocations }] });
  const pending = (await rows(pool, "SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?", [order.id]))[0];
  const run = await approvals.start({ subjectType: "PO_REVISION", subjectId: String(pending.pending_revision_id) }, maker);
  const approved = await approvals.decide(run.runKey, checker, "APPROVED");
  await service.execute(maker, { ...keys(), type: "order.number", poId: order.id, poNumber: `QA-${order.id}` });
  await service.execute(maker, { ...keys(), type: "order.release", poId: order.id, expectedVersion: 1, approvalResultId: approved.resultId! });
  await service.execute(maker, { ...keys(), type: "order.purchase", poId: order.id, expectedVersion: 1, purchasedAt: new Date().toISOString() });
  const poItemId = String((await rows(pool, "SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?", [order.id]))[0].id);
  const parties = [randomUUID(), randomUUID()];
  for (const [index, id] of parties.entries()) await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic physical recipient',1)", [id, index === 0 ? maker.employeeId : checker.employeeId]);
  const base = { poItemId, locationId: op.inventory.first.locationId, ownerPartyId: op.inventory.ownerPartyId, custodianPartyId: null, conditionCode: "GOOD" };
  const inspect = (grItemId: string, acceptedQty: string, rejectedQty = "0") => service.execute(checker, { ...keys(), type: "receipt.inspect", grItemId, acceptedQty, rejectedQty, notes: null });
  const handover = (grItemId: string, qty: string, recipient = 0) => service.execute(maker, { ...keys(), type: "handover.create", recipientEmployeeId: recipient === 0 ? maker.employeeId : checker.employeeId,
    items: [{ grItemId, qty, locationId: op.inventory.second.locationId, custodianPartyId: parties[recipient] }] });
  return { op, maker, checker, service, itemId, orderId: order.id, poItemId, base, parties, inspect, handover };
}

actual("wrong-SKU tracked GR: actual item metadata and identity override the pooled PO without fulfilling demand",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis,"QUANTITY","1"),wrong=randomUUID();
  await pool.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,tracking_policy,is_active) VALUES (?,?,?,'SPARE_PART','pcs','INDIVIDUAL',1)",[wrong,`SYN-WT-${wrong}`,"Synthetic wrong tracked SKU"]);
  const reference=await f.service.references({reference:"items",search:`SYN-WT-${wrong}`},f.maker);
  expect(reference.rows).toMatchObject([{id:wrong,trackingPolicy:"INDIVIDUAL",uom:"pcs"}]);
  const item={...f.base,qty:"1",receivedItemId:wrong,discrepancyNotes:"Synthetic individual arrived instead of pooled PO item"};
  await rejects(f.service.execute(f.maker,{...keys(),type:"receipt.create",poId:f.orderId,items:[item]}),/RECEIPT_PHYSICAL_ITEMS_REQUIRED/u);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_items WHERE item_id=?",[wrong]))[0].n)).toBe(0);
  const command={...keys(),type:"receipt.create",poId:f.orderId,items:[{...item,physicalItems:[{itemType:"INDIVIDUAL",quantity:"1",serialNumber:`Synthetic wrong tracked ${wrong}`}]}]};
  const receipt=await f.service.execute(f.maker,command);
  expect(await f.service.execute(f.maker,command)).toEqual(receipt);
  const [gr]=await rows(pool,"SELECT g.id,b.inventory_item_id,b.availability_state,CAST(b.qty AS CHAR) qty,b.presence_active FROM sms_purchase.pur_gr_items g JOIN sms_warehouse.wh_inventory_balances b ON b.id=g.balance_id WHERE g.gr_id=?",[receipt.id]);
  expect(gr).toMatchObject({availability_state:"HOLD",qty:"1.000000",presence_active:1});
  const [posting]=await rows(pool,"SELECT i.item_id,i.base_qty,i.destination_balance_id,g.balance_id FROM sms_purchase.pur_gr_items g JOIN sms_warehouse.wh_inventory_movement_items i ON i.id=g.receipt_movement_item_id WHERE g.id=?",[gr.id]);
  expect(posting).toMatchObject({item_id:wrong,base_qty:"1.000000"});expect(posting.destination_balance_id).toBe(posting.balance_id);
  expect((await rows(pool,"SELECT item_id,item_type,created_by FROM sms_warehouse.wh_inventory_items WHERE id=?",[gr.inventory_item_id]))[0]).toMatchObject({item_id:wrong,item_type:"INDIVIDUAL",created_by:f.maker.employeeId});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_gr_allocations WHERE gr_item_id=?",[gr.id]))[0].n)).toBe(0);
  const registered=(await rows(pool,"SELECT created_at,updated_at,is_active FROM sms_warehouse.wh_inventory_items WHERE id=?",[gr.inventory_item_id]))[0];
  expect(registered.created_at).not.toBeNull();expect(registered.updated_at).not.toBeNull();expect(registered.is_active).toBe(1);
  await rejects(f.inspect(String(gr.id),"1"),/GR_WRONG_SKU_ACCEPTANCE_FORBIDDEN/u);
  await f.inspect(String(gr.id),"0","1");
  const rejected=(await rows(pool,"SELECT rejected_balance_id FROM sms_purchase.pur_gr_items WHERE id=?",[gr.id]))[0];
  await f.service.execute(f.maker,{...keys(),type:"return.create",reason:"Synthetic wrong physical item returned",items:[{grItemId:String(gr.id),sourceBalanceId:String(rejected.rejected_balance_id),qty:"1",disposition:"REJECTED",resolution:"REPLACE"}]});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1",[gr.inventory_item_id]))[0].n)).toBe(0);
 });
});

actual("tracked GR: multiple individual identities retain presence through QC, handover and return, and retries do not clone identities", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis, "INDIVIDUAL", "2");
    await rejects(f.service.execute(f.maker, { ...keys(), type: "receipt.create", poId: f.orderId, items: [{ ...f.base, qty: "2" }] }), /RECEIPT_PHYSICAL_ITEMS_REQUIRED/u);
    const input = { ...keys(), type: "receipt.create" as const, poId: f.orderId, items: [{ ...f.base, qty: "2", physicalItems: [1, 2].map(index => ({ itemType: "INDIVIDUAL" as const, quantity: "1", serialNumber: `Synthetic-${index}` })) }] };
    const simultaneous = await Promise.all(Array.from({ length: 5 }, () => f.service.execute(f.maker, { ...input, operationKey: `acceptance:${randomUUID()}` })));
    const receipt = simultaneous[0];
    expect(simultaneous.every(result => result.id === receipt.id)).toBe(true);
    expect(await f.service.execute(f.maker, { ...input, operationKey: `acceptance:${randomUUID()}` })).toEqual(receipt);
    const gr = await rows(pool, "SELECT g.*,b.inventory_item_id FROM sms_purchase.pur_gr_items g JOIN sms_warehouse.wh_inventory_balances b ON b.id=g.balance_id WHERE g.gr_id=? ORDER BY g.id", [receipt.id]);
    expect(gr.length).toBe(2); expect(new Set(gr.map(row => row.inventory_item_id)).size).toBe(2);
    const references=await f.service.references({reference:"receiptItems",parentId:f.orderId},f.maker);
    expect(new Set(references.rows.map(row=>row.label)).size).toBe(2);
    expect(references.rows.every(row=>row.label.includes("Synthetic-"))).toBe(true);
    await rejects(f.inspect(String(gr[0].id), "0.5", "0.5"), /PURCHASE_PHYSICAL_SPLIT_QC_FORBIDDEN/u);
    await f.inspect(String(gr[0].id), "1"); await f.inspect(String(gr[1].id), "0", "1");
    await f.handover(String(gr[0].id), "1");
    const source = (await rows(pool, "SELECT id FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1", [gr[0].inventory_item_id]))[0];
    const before = await rows(pool, "SELECT id,qty,presence_active FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? ORDER BY id", [gr[0].inventory_item_id]);
    await rejects(f.service.execute(f.maker, { ...keys(), type: "return.create", reason: "Synthetic partial physical return", items: [{ grItemId: String(gr[0].id), qty: "0.5", sourceBalanceId: String(source.id), disposition: "ACCEPTED", resolution: "REPLACE" }] }), /PURCHASE_PHYSICAL_WHOLE_POSITION_REQUIRED/u);
    expect(await rows(pool, "SELECT id,qty,presence_active FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? ORDER BY id", [gr[0].inventory_item_id])).toEqual(before);
    await f.service.execute(f.maker, { ...keys(), type: "return.create", reason: "Synthetic complete identity return", items: [{ grItemId: String(gr[0].id), qty: "1", sourceBalanceId: String(source.id), disposition: "ACCEPTED", resolution: "REPLACE" }] });
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_items WHERE item_id=?", [f.itemId]))[0].n)).toBe(2);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1", [gr[0].inventory_item_id]))[0].n)).toBe(0);
    const rejected = (await rows(pool, "SELECT rejected_balance_id FROM sms_purchase.pur_gr_items WHERE id=?", [gr[1].id]))[0];
    await f.service.execute(f.maker, { ...keys(), type: "return.create", reason: "Synthetic rejected identity return", items: [{ grItemId: String(gr[1].id), qty: "1", sourceBalanceId: String(rejected.rejected_balance_id), disposition: "REJECTED", resolution: "REPLACE" }] });
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND presence_active=1", [f.itemId]))[0].n)).toBe(0);
  });
});

actual("tracked GR: container identity cannot split across QC or handover and failed receipt rolls back new identities", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis, "CONTAINER", "10");
    const broken = { ...keys(), type: "receipt.create" as const, poId: f.orderId, items: [{ ...f.base, locationId: 2147483647, qty: "10", physicalItems: [{ itemType: "CONTAINER" as const, quantity: "10", serialNumber: "Synthetic container rollback" }] }] };
    await rejects(f.service.execute(f.maker, broken), /INVENTORY_LOCATION_NOT_FOUND/u);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_items WHERE item_id=?", [f.itemId]))[0].n)).toBe(0);
    const receipt = await f.service.execute(f.maker, { ...keys(), type: "receipt.create", poId: f.orderId, items: [{ ...f.base, qty: "10", physicalItems: [{ itemType: "CONTAINER", quantity: "10", serialNumber: "Synthetic container" }] }] });
    const gr = (await rows(pool, "SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?", [receipt.id]))[0];
    await rejects(f.inspect(String(gr.id), "5"), /PURCHASE_PHYSICAL_WHOLE_POSITION_REQUIRED/u);
    await f.inspect(String(gr.id), "10");
    await rejects(f.handover(String(gr.id), "5"), /PURCHASE_PHYSICAL_WHOLE_POSITION_REQUIRED/u);
    await f.handover(String(gr.id), "10");
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND presence_active=1 AND qty=10", [f.itemId]))[0].n)).toBe(1);
    const inventory = new DefaultInventoryService(pool, env), staff = f.op.actors.STAFF_GUDANG;
    const request = await inventory.execute({ ...keys(), action: "REQUEST", carId: f.op.carId, items: [{ itemId: f.itemId, quantity: "10", purpose: "MATERIAL" }] }, f.maker);
    const coordinator = new ApprovalCoordinator(inventory.approvalAdapters(), pool, async () => redis, env);
    const run = await coordinator.start({ subjectType: "WAREHOUSE_REQUEST", subjectId: request.id }, f.maker);
    await coordinator.decide(run.runKey, staff, "APPROVED");
    const requestItemId = String((await rows(pool, "SELECT id FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?", [request.id]))[0].id);
    const current = (await rows(pool, "SELECT id,inventory_item_id FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND presence_active=1", [f.itemId]))[0];
    const issue = await inventory.execute({ ...keys(), action: "FULFILL", requestItemId, expectedVersion: 1, sourceBalanceId: String(current.id), quantity: "10", presenceMove: true,
      destination: { ...f.op.inventory.first, custodianPartyId: f.parties[0], inventoryItemId: String(current.inventory_item_id) } }, staff);
    const field = String((await rows(pool, "SELECT balance_id FROM sms_warehouse.wh_material_issues WHERE id=?", [issue.id]))[0].balance_id);
    await inventory.execute({ ...keys(), action: "CONSUME_MATERIAL", materialIssueId: issue.id, sourceBalanceId: field, quantity: "10" }, f.maker);
    const empty = (await rows(pool, "SELECT qty,presence_active FROM sms_warehouse.wh_inventory_balances WHERE id=?", [field]))[0];
    expect(String(empty.qty)).toBe("0.000000"); expect(Number(empty.presence_active)).toBe(1);
    await inventory.execute({ ...keys(), action: "POST", movementType: "STORE", reason: "Synthetic empty container storage", items: [{ itemId: f.itemId, quantity: "0", presenceMove: true,
      sourceBalanceId: field, destination: { ...f.op.inventory.second, custodianPartyId: f.parties[0], inventoryItemId: String(current.inventory_item_id) } }] }, staff);
    const stored = (await rows(pool, "SELECT qty,presence_active,location_id FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1", [current.inventory_item_id]))[0];
    expect(String(stored.qty)).toBe("0.000000"); expect(Number(stored.location_id)).toBe(f.op.inventory.second.locationId);
  });
});

actual("return lineage: GR1 cannot return GR2 pooled stock, and returns release the source recipient's actual PR allocation", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis, "QUANTITY", "20", true);
    const receive = async () => {
      const gr = await f.service.execute(f.maker, { ...keys(), type: "receipt.create", poId: f.orderId, items: [{ ...f.base, qty: "10",discrepancyNotes:"Synthetic first of two partial receipts" }] });
      const item = (await rows(pool, "SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?", [gr.id]))[0];
      await f.inspect(String(item.id), "10"); return String(item.id);
    };
    const first = await receive();
    await f.handover(first, "5", 1); await f.handover(first, "5", 0);
    const second = await receive(); await f.handover(second, "5", 0);
    const source = (await rows(pool, "SELECT id,qty FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND custodian_party_id=? AND location_id=? AND availability_state='AVAILABLE'", [f.itemId, f.parties[0], f.op.inventory.second.locationId]))[0];
    expect(String(source.qty)).toBe("10.000000");
    const warehouse = String((await rows(pool, "SELECT accepted_balance_id FROM sms_purchase.pur_gr_items WHERE id=?", [first]))[0].accepted_balance_id);
    await rejects(f.service.execute(f.maker, { ...keys(), type: "return.create", reason: "Synthetic wrong receipt warehouse quantity", items: [{ grItemId: first, qty: "1", sourceBalanceId: warehouse, disposition: "ACCEPTED", resolution: "REPLACE" }] }), /RETURN_SOURCE_QUANTITY_EXCEEDED/u);
    await rejects(f.service.execute(f.maker, { ...keys(), type: "return.create", reason: "Synthetic borrowed GR2 quantity", items: [{ grItemId: first, qty: "10", sourceBalanceId: String(source.id), disposition: "ACCEPTED", resolution: "REPLACE" }] }), /RETURN_SOURCE_QUANTITY_EXCEEDED/u);
    const target = (await rows(pool, "SELECT h.gr_allocation_id FROM sms_purchase.pur_handover_items h JOIN sms_warehouse.wh_inventory_movement_items m ON m.id=h.movement_item_id WHERE h.gr_item_id=? AND m.destination_balance_id=?", [first, source.id]))[0];
    const returned = await f.service.execute(f.maker, { ...keys(), type: "return.create", reason: "Synthetic exact GR1 source return", items: [{ grItemId: first, qty: "5", sourceBalanceId: String(source.id), disposition: "ACCEPTED", resolution: "REPLACE" }] });
    const attribution = await rows(pool, "SELECT gr_allocation_id,qty FROM sms_purchase.pur_return_items WHERE return_id=?", [returned.id]);
    expect(attribution.length).toBe(1); expect(attribution[0].gr_allocation_id).toBe(target.gr_allocation_id); expect(String(attribution[0].qty)).toBe("5.000000");
    expect(String((await rows(pool, "SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [source.id]))[0].qty)).toBe("5.000000");
    const unchanged = (await rows(pool, "SELECT handed_qty FROM sms_purchase.pur_gr_items WHERE id=?", [second]))[0]; expect(String(unchanged.handed_qty)).toBe("5.000000");
    await rejects(f.service.execute(f.maker, { ...keys(), type: "return.create", reason: "Synthetic repeated source over-return", items: [{ grItemId: first, qty: "1", sourceBalanceId: String(source.id), disposition: "ACCEPTED", resolution: "REPLACE" }] }), /RETURN_SOURCE_QUANTITY_EXCEEDED/u);
  });
});

actual("return lineage: concurrent returns serialize the same GR/source allowance without consuming another receipt", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis, "QUANTITY", "20");
    const receive = async () => {
      const receipt = await f.service.execute(f.maker, { ...keys(), type: "receipt.create", poId: f.orderId, items: [{ ...f.base, qty: "10",discrepancyNotes:"Synthetic first of two partial receipts" }] });
      const id = String((await rows(pool, "SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?", [receipt.id]))[0].id);
      await f.inspect(id, "10"); return id;
    };
    const first = await receive(); await f.handover(first, "5", 0); await f.handover(first, "5", 1);
    const second = await receive(); await f.handover(second, "5", 0);
    const source = String((await rows(pool, "SELECT id FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND custodian_party_id=? AND availability_state='AVAILABLE'", [f.itemId, f.parties[0]]))[0].id);
    const attempts = await Promise.allSettled(Array.from({ length: 2 }, () => f.service.execute(f.maker, { ...keys(), type: "return.create", reason: "Synthetic concurrent source-limited return", items: [{ grItemId: first, qty: "4", sourceBalanceId: source, disposition: "ACCEPTED", resolution: "REPLACE" }] })));
    expect(attempts.filter(result => result.status === "fulfilled").length).toBe(1);
    expect(attempts.filter(result => result.status === "rejected").length).toBe(1);
    expect(String((await rows(pool, "SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_purchase.pur_return_items WHERE gr_item_id=? AND source_balance_id=?", [first, source]))[0].qty)).toBe("4.000000");
    expect(String((await rows(pool, "SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [source]))[0].qty)).toBe("6.000000");
    expect(String((await rows(pool, "SELECT handed_qty FROM sms_purchase.pur_gr_items WHERE id=?", [second]))[0].handed_qty)).toBe("5.000000");
  });
});


actual("receipt timing: arrival override survives replay and detail, while future and finalized-count entries roll back",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis,"QUANTITY","3",false,["WAREHOUSE_STOCK_OPNAME_CREATE","INVENTORY_ADJUST"]);
  const occurredAt=new Date(Date.now()-86400000).toISOString(),reason="Synthetic receipt arrived yesterday and was recorded after verification.";
  const input={...keys(),type:"receipt.create" as const,poId:f.orderId,occurredAt,reason,items:[{...f.base,qty:"1",discrepancyNotes:"Synthetic partial receipt; remaining quantity follows."}]};
  const future={...input,...keys(),occurredAt:new Date(Date.now()+86400000).toISOString()};
  await rejects(f.service.execute(f.maker,future),/INVENTORY_FUTURE_POSTING/u);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_gr_header WHERE po_id=?",[f.orderId]))[0].n)).toBe(0);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?",[future.businessEventKey]))[0].n)).toBe(0);
  const receipt=await f.service.execute(f.maker,input);
  expect(await f.service.execute(f.maker,{...input,operationKey:keys().operationKey})).toEqual(receipt);
  const [gr]=await rows(pool,"SELECT g.id,g.balance_id,CAST(b.row_version AS CHAR) row_version,m.occurred_at,m.posted_at FROM sms_purchase.pur_gr_items g JOIN sms_warehouse.wh_inventory_balances b ON b.id=g.balance_id JOIN sms_warehouse.wh_inventory_movement_items leg ON leg.id=g.receipt_movement_item_id JOIN sms_warehouse.wh_inventory_movements m ON m.id=leg.movement_id WHERE g.gr_id=?",[receipt.id]);
  expect(dateValue(gr.occurred_at).toISOString()).toBe(occurredAt);
  expect(dateValue(gr.posted_at).getTime()).toBeGreaterThan(new Date(occurredAt).getTime());
  const detail=await f.service.detail({section:"receiving",id:receipt.id},f.maker);
  expect(dateValue(detail.header.occurredAt).toISOString()).toBe(occurredAt);
  expect(dateValue(detail.header.postedAt).getTime()).toBeGreaterThan(new Date(occurredAt).getTime());
  expect(detail.header.lateEntryReason).toBe(reason);expect(detail.lines.rows.length).toBe(1);expect(detail.lines.total).toBe(1);
  const [audit]=await rows(pool,"SELECT JSON_UNQUOTE(JSON_EXTRACT(a.new_data,'$.reason')) reason,JSON_UNQUOTE(JSON_EXTRACT(a.new_data,'$.occurredAt')) occurredAt FROM sms_db.sm_transaction_operations op JOIN sms_log.log_audit_trails a ON a.record_id COLLATE utf8mb4_0900_ai_ci=CAST(op.id AS CHAR) COLLATE utf8mb4_0900_ai_ci AND a.table_name='business_operations' AND a.change_reason='purchase.receipt.create' WHERE op.business_event_key=?",[input.businessEventKey]);
  expect(audit).toMatchObject({reason,occurredAt});
  await rejects(f.service.execute(f.maker,{...input,operationKey:keys().operationKey,reason:"Changed reason on same business identity"}),/OPERATION_CONFLICT/u);
  await rejects(f.service.execute({...f.maker,permissions:[]},{...input,...keys()}),/FORBIDDEN/u);
  const inventory=new DefaultInventoryService(pool,env),count=await inventory.execute({...keys(),action:"COUNT",balanceId:String(gr.balance_id),quantity:"2",presence:false,countedAt:new Date().toISOString(),expectedVersion:String(gr.row_version)},f.op.actors.OP);
  const [counted]=await rows(pool,"SELECT adjustment_id FROM sms_warehouse.wh_stock_opname_items WHERE id=?",[count.id]);
  const adapter=inventory.approvalAdapters().STOCK_ADJUSTMENT!,policy={version:"synthetic-receipt-cutoff",makerChecker:true,stages:[{code:"SYNTHETIC_COUNT_CHECK",permission:"WAREHOUSE_APPROVE",roleIds:[],employeeIds:[f.maker.employeeId],requiredCount:1}]};
  adapter.policy=async()=>({...policy,hash:documentHash(policy)});
  const approvals=new ApprovalCoordinator({STOCK_ADJUSTMENT:adapter},pool,async()=>redis,env),run=await approvals.start({subjectType:"STOCK_ADJUSTMENT",subjectId:String(counted.adjustment_id)},f.op.actors.OP);
  await approvals.decide(run.runKey,f.maker,"APPROVED");
  await inventory.execute({...keys(),action:"ADJUST_COUNT",countId:count.id,reason:"Synthetic stock count verified before late receipt."},f.maker);
  const before=await rows(pool,"SELECT CAST(qty AS CHAR) qty,CAST(row_version AS CHAR) version FROM sms_warehouse.wh_inventory_balances WHERE id=?",[gr.balance_id]);
  const late={...input,...keys()};
  await rejects(f.service.execute(f.maker,late),/INVENTORY_LATE_POSTING_REQUIRES_RECONCILIATION/u);
  expect(await rows(pool,"SELECT CAST(qty AS CHAR) qty,CAST(row_version AS CHAR) version FROM sms_warehouse.wh_inventory_balances WHERE id=?",[gr.balance_id])).toEqual(before);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_gr_header WHERE po_id=?",[f.orderId]))[0].n)).toBe(1);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?",[late.businessEventKey]))[0].n)).toBe(0);
 });
});

actual("return vendor boundary: mixed suppliers roll back before posting, same supplier retains multi-receipt partial return",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const first=await fixture(pool,redis,"QUANTITY","2"),second=await fixture(pool,redis,"QUANTITY","1");
  const receive=async(f:typeof first)=>{
   const gr=await f.service.execute(f.maker,{...keys(),type:"receipt.create",poId:f.orderId,items:[{...f.base,qty:"1",discrepancyNotes:"Synthetic receipt for supplier-bound return."}]});
   const [line]=await rows(pool,"SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?",[gr.id]);
   await f.inspect(String(line.id),"1");
   const [current]=await rows(pool,"SELECT accepted_balance_id FROM sms_purchase.pur_gr_items WHERE id=?",[line.id]);
   return {grItemId:String(line.id),qty:"1",sourceBalanceId:String(current.accepted_balance_id),disposition:"ACCEPTED" as const,resolution:"REPLACE" as const};
  };
  const a=await receive(first),b=await receive(second),c=await receive(first);
  const before=await rows(pool,"SELECT id,CAST(qty AS CHAR) qty,CAST(row_version AS CHAR) version FROM sms_warehouse.wh_inventory_balances WHERE id IN (?,?) ORDER BY id",[a.sourceBalanceId,b.sourceBalanceId]);
  const command={...keys(),type:"return.create" as const,reason:`Synthetic supplier separation ${randomUUID()}`,items:[b,a]};
  await rejects(first.service.execute(first.maker,command),/RETURN_VENDOR_MISMATCH/u);
  expect(await rows(pool,"SELECT id,CAST(qty AS CHAR) qty,CAST(row_version AS CHAR) version FROM sms_warehouse.wh_inventory_balances WHERE id IN (?,?) ORDER BY id",[a.sourceBalanceId,b.sourceBalanceId])).toEqual(before);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?",[command.businessEventKey]))[0].n)).toBe(0);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_return_header WHERE reason=?",[command.reason]))[0].n)).toBe(0);
  const valid={...command,...keys(),items:[c,a]},returned=await first.service.execute(first.maker,valid);
  expect(await first.service.execute(first.maker,{...valid,operationKey:keys().operationKey})).toEqual(returned);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_return_items WHERE return_id=?",[returned.id]))[0].n)).toBe(2);
  const priorFirst=String(before.find(row=>row.id===a.sourceBalanceId)!.qty),priorSecond=String(before.find(row=>row.id===b.sourceBalanceId)!.qty);
  expect((await rows(pool,"SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[a.sourceBalanceId]))[0].qty).toBe(formatQuantity(parseQuantity(priorFirst)-parseQuantity(a.qty)-parseQuantity(c.qty)));
  expect((await rows(pool,"SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[b.sourceBalanceId]))[0].qty).toBe(priorSecond);
 });
});
