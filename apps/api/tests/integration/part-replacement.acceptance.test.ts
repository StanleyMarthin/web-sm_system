import {randomInt,randomUUID} from "node:crypto";
import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {Pool,RowDataPacket} from "mysql2/promise";
import type {ApprovalRedis} from "@/services/approval/approval.service";
import type {ApiEnv} from "@/config/env";
import {ApprovalCoordinator} from "@/services/approval/approval.service";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createWarehouseFixture,commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";
import {createOperationalFixture} from "../../../../tools/acceptance/operational-fixture";
import {createInventoryFixture,executeInventory} from "../../../../tools/acceptance/inventory-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
const rows=async(pool:Pool,sql:string,values:unknown[]=[])=> (await pool.query<RowDataPacket[]>(sql,values))[0];
async function fixture(pool:Pool,redis:ApprovalRedis,physical=false){
 const f=await createWarehouseFixture(pool,redis),roles=await createOperationalFixture(pool,["INVENTORY_POST","WAREHOUSE_VIEW"]),old=await createInventoryFixture(pool,"4");
 const actor={...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_STOCK_CARD_MANAGE","WAREHOUSE_VIEW","INVENTORY_ADJUST"]};
 const masterPanelId=randomInt(100_000_000,2_000_000_000);
 await pool.execute("INSERT INTO sms_db.master_panels(id,car_id,panel_name,name_part) VALUES (?,?,'Synthetic part replacement panel',?)",[masterPanelId,roles.carId,randomUUID()]);
 const account=randomUUID(),party=randomUUID();
 await pool.execute("INSERT INTO sms_client.sm_portal_accounts(id,owner_slug,owner_name,access_code_hash,is_active) VALUES (?,?,'Synthetic replacement owner','NO-LOGIN',1)",[account,`QA-${account}`]);
 await pool.execute("INSERT INTO sms_client.sm_portal_account_cars(account_id,car_id) VALUES (?,?)",[account,roles.carId]);
 await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,customer_account_id,name,is_active) VALUES (?,'CUSTOMER',?,'Synthetic replacement customer',1)",[party,account]);
 const card=await f.service.execute({...keys(),action:"STOCK_CARD",carId:roles.carId,label:"Synthetic removed parts",items:[{itemId:old.itemId,masterPanelId,...(physical?{physicalItemType:"INDIVIDUAL"}:{})}]},actor);
 const cardItem=String((await rows(pool,"SELECT id FROM sms_warehouse.wh_stock_card_items WHERE stock_card_id=?",[card.id]))[0].id);
 const identity=physical?String((await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_items WHERE stock_card_item_id=?",[cardItem]))[0].id):undefined;
 const quantity=physical?"1":"4";
 const received=await f.service.execute({...keys(),action:"POST",movementType:"CUSTOMER_RECEIPT",carId:roles.carId,reason:"Synthetic customer old part receipt",items:[{itemId:old.itemId,quantity,presenceMove:physical,destination:{...old.first,ownerPartyId:party,stockCardItemId:cardItem,...(identity?{inventoryItemId:identity}:{})}}]},actor);
 const receipt=(await rows(pool,"SELECT id,destination_balance_id FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?",[received.id]))[0];
 let newBalanceId=f.inventory.firstBalanceId;
 if(physical){
  const newCard=await f.service.execute({...keys(),action:"STOCK_CARD",carId:roles.carId,label:"Synthetic new part",items:[{itemId:f.inventory.itemId,physicalItemType:"INDIVIDUAL",masterPanelId}]},actor);
  const item=(await rows(pool,"SELECT p.id,p.stock_card_item_id FROM sms_warehouse.wh_inventory_items p JOIN sms_warehouse.wh_stock_card_items i ON i.id=p.stock_card_item_id WHERE i.stock_card_id=?",[newCard.id]))[0];
  newBalanceId=(await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,destination:{...f.inventory.first,inventoryItemId:item.id,stockCardItemId:item.stock_card_item_id}}]})).items[0].destinationBalanceId!;
 }
 const created=await f.service.execute({...keys(),action:"REQUEST",carId:roles.carId,items:[{itemId:f.inventory.itemId,quantity,purpose:"INSTALL"}]},f.maker);
 const request={...created,itemId:String((await rows(pool,"SELECT id FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?",[created.id]))[0].id)};
 await pool.execute("UPDATE sms_warehouse.wh_transaction_items SET master_panel_id=? WHERE id=?",[masterPanelId,request.itemId]);
 await f.approve(request.id);
 const installed=await f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:newBalanceId,quantity,presenceMove:physical,destination:f.inventory.second},actor);
 const installation=(await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?",[installed.movementId]))[0];
 const command={...keys(),action:"RECORD_REPLACEMENT",oldReceiptItemId:receipt.id,newInstallationItemId:installation.id,masterPanelId,oldQuantity:quantity,newQuantity:quantity,disposition:"STORE",reason:"Synthetic replacement lineage"};
 const secondPm=`QA-PM-${randomUUID()}`;
 await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) VALUES (?,'Synthetic second PM','SYNTHETIC-NO-LOGIN',?,?,1)",[secondPm,roles.actors.PM.roleId,roles.actors.PM.divisionId]);
 const approval=new ApprovalCoordinator(f.service.approvalAdapters(),pool,async()=>redis,env);
 return{...f,actor,roles:roles.actors,receipt,installation,received,command,approval};
}

actual("old/new replacement: stored parts retain identities without reposting installation; later customer return is atomic and idempotent",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),before=(await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n;
  const saved=await f.service.execute(f.command,f.actor);expect(saved.status).toBe("STORED");expect(await f.service.execute(f.command,f.actor)).toEqual(saved);
  expect((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n).toBe(before);
  await rejects(f.service.execute({...f.command,...keys()},f.actor),/INVENTORY_REPLACEMENT_QUANTITY_EXCEEDED/u);
  await rejects(f.service.execute({...keys(),action:"REVERSE",movementId:f.received.id,reason:"Synthetic invalid linked reversal"},f.actor),/INVENTORY_REPLACEMENT_REVERSAL_COORDINATION_REQUIRED/u);
  const returned={...keys(),action:"REPLACEMENT_DISPOSITION",replacementId:saved.id,expectedVersion:1,disposition:"RETURN_CUSTOMER",reason:"Synthetic customer handover"};
  expect((await f.service.execute(returned,f.actor)).status).toBe("RETURNED");expect((await f.service.execute(returned,f.actor)).status).toBe("RETURNED");
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.receipt.destination_balance_id]))[0].qty).toBe("0.000000");
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]))[0].qty).toBe("6.000000");
  const view=await f.service.read("replacements",f.actor,false,{search:saved.id,limit:1});expect(view.rows).toHaveLength(1);expect(view.rows[0]).toMatchObject({status:"RETURNED",version:2,oldQuantity:"4.000000",newQuantity:"4.000000"});
  expect((view.rows[0].history as Array<{notes:string}>).map(event=>event.notes)).toEqual(["Synthetic customer handover","Synthetic replacement lineage"]);
  await rejects(f.service.read("replacements",f.maker,true),/INVENTORY_FORBIDDEN/u);
 });
});

actual("old/new replacement: individual old and new identities stay whole, and customer return removes presence without cloning installation",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis,true);
  for(const changed of [{oldQuantity:"0.5"},{newQuantity:"0.5"}])await rejects(f.service.execute({...f.command,...keys(),...changed},f.actor),/INVENTORY_INDIVIDUAL_QUANTITY/u);
  const saved=await f.service.execute({...f.command,disposition:"RETURN_CUSTOMER"},f.actor);expect(saved.status).toBe("RETURNED");
  expect((await rows(pool,"SELECT qty,presence_active FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.receipt.destination_balance_id]))[0]).toMatchObject({qty:"0.000000",presence_active:0});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE id=?",[f.installation.id]))[0].n)).toBe(1);
 });
});

actual("old/new replacement: request scope, correct panel, positive quantities, receipt entitlement and permission are mandatory",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis);
  await rejects(f.service.execute(f.command,{...f.actor,permissions:[]}),/INVENTORY_FORBIDDEN/u);
  await rejects(f.service.execute({...f.command,disposition:"RETURN_CUSTOMER"},{...f.actor,permissions:f.actor.permissions.filter(code=>code!=="WAREHOUSE_RETURN")}),/INVENTORY_FORBIDDEN/u);
  await rejects(f.service.execute({...f.command,...keys(),oldQuantity:"0"},f.actor));
  await rejects(f.service.execute({...f.command,...keys(),newQuantity:"5"},f.actor),/INVENTORY_REPLACEMENT_QUANTITY_EXCEEDED/u);
  await rejects(f.service.execute({...f.command,...keys(),masterPanelId:randomInt(1,99_999_999)},f.actor),/INVENTORY_PANEL_UNIT_MISMATCH/u);
  const denied={...f.actor,scope:{canViewAllUnits:false,canViewAssignedUnits:false,unitIds:[],divisionIds:[],managedDivisionIds:[]}};
  await rejects(f.service.execute({...f.command,...keys()},denied),/INVENTORY_UNIT_SCOPE_DENIED/u);
  const saved=await f.service.execute({...f.command,...keys(),oldQuantity:"2",newQuantity:"1",disposition:"RETURN_CUSTOMER"},f.actor);
  expect(saved.status).toBe("RETURNED");expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.receipt.destination_balance_id]))[0].qty).toBe("2.000000");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_part_replacements WHERE old_receipt_item_id=?",[f.receipt.id]))[0].n)).toBe(1);
 });
});

actual("scrap replacement: only PM final approval posts stock, repeated decisions never duplicate scrap or terminal results",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),pending=await f.service.execute({...f.command,disposition:"SCRAP"},f.actor);
  expect(pending.status).toBe("SUBMITTED");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements WHERE movement_type='SCRAP' AND id=(SELECT disposition_movement_id FROM sms_warehouse.wh_part_replacements WHERE id=?)",[pending.id]))[0].n)).toBe(0);
  const run=await f.approval.start({subjectType:"PART_REPLACEMENT",subjectId:pending.id},f.actor);
  expect(run.policy.stages.at(-1)?.code).toBe("PENDING_PM");
  for(const actor of [f.roles.KP,f.roles.KEPALA_GUDANG])await rejects(f.approval.decide(run.runKey,actor,"APPROVED"),/APPROVAL_READ_FORBIDDEN/u);
  const final=await f.approval.decide(run.runKey,f.roles.PM,"APPROVED");expect(final.finalDecision).toBe("APPROVED");
  expect((await f.approval.decide(run.runKey,f.roles.PM,"APPROVED")).resultId).toBe(final.resultId);
  const row=(await rows(pool,"SELECT document_status,disposition_authorization_ref,current_balance_id,disposition_movement_id FROM sms_warehouse.wh_part_replacements WHERE id=?",[pending.id]))[0];
  expect(row.document_status).toBe("SCRAPPED");expect(row.disposition_authorization_ref).toBe(final.resultId);
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[row.current_balance_id]))[0].qty).toBe("0.000000");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_approval_results WHERE part_replacement_id=?",[pending.id]))[0].n)).toBe(1);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?",[`replacement:${pending.id}:v1:APPROVED`]))[0].n)).toBe(1);
 });
});

actual("scrap replacement: rejection releases held stock; document revisions invalidate prior approval and maker cannot self-approve",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),pending=await f.service.execute({...f.command,disposition:"SCRAP"},f.actor);
  const oldRun=await f.approval.start({subjectType:"PART_REPLACEMENT",subjectId:pending.id},f.actor);
  await f.approval.decide(oldRun.runKey,f.roles.PM,"REJECTED");
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.receipt.destination_balance_id]))[0].qty).toBe("4.000000");
  const command={...keys(),action:"REPLACEMENT_DISPOSITION",replacementId:pending.id,expectedVersion:1,disposition:"SCRAP",reason:"Synthetic revised disposition"};
  expect((await f.service.execute(command,f.roles.PM)).version).toBe(2);
  await rejects(f.service.execute({...command,...keys()},f.actor),/INVENTORY_DOCUMENT_CHANGED/u);
  expect((await f.approval.decide(oldRun.runKey,f.roles.PM,"APPROVED")).finalDecision).toBe("REJECTED");
  const run=await f.approval.start({subjectType:"PART_REPLACEMENT",subjectId:pending.id},f.roles.PM);
  await rejects(f.approval.decide(run.runKey,f.roles.PM,"APPROVED"),/APPROVAL_STAGE_FORBIDDEN/u);
  expect((await rows(pool,"SELECT document_status,document_version FROM sms_warehouse.wh_part_replacements WHERE id=?",[pending.id]))[0]).toMatchObject({document_status:"SUBMITTED",document_version:2});
 });
});

actual("scrap replacement: a failed inventory side effect rolls back terminal approval and replays the frozen finalization after allocation is released",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis);
  await f.service.execute({...keys(),action:"ALLOCATE_PART",balanceId:f.receipt.destination_balance_id,masterPanelId:f.command.masterPanelId,quantity:"4"},f.actor);
  const pending=await f.service.execute({...f.command,disposition:"SCRAP"},f.actor);
  const run=await f.approval.start({subjectType:"PART_REPLACEMENT",subjectId:pending.id},f.actor);
  await rejects(f.approval.decide(run.runKey,f.roles.PM,"APPROVED"),/INVENTORY_PART_ALLOCATION_DISPOSITION_REQUIRES_RELEASE/u);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_approval_results WHERE part_replacement_id=?",[pending.id]))[0].n)).toBe(0);
  const held=(await rows(pool,"SELECT current_balance_id FROM sms_warehouse.wh_part_replacements WHERE id=?",[pending.id]))[0];
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[held.current_balance_id]))[0].qty).toBe("4.000000");
  const allocation=(await rows(pool,"SELECT id FROM sms_warehouse.wh_part_allocations WHERE balance_id=? AND ended_at IS NULL",[held.current_balance_id]))[0];
  await f.service.execute({...keys(),action:"RELEASE_PART_ALLOCATION",allocationId:allocation.id},f.actor);
  const final=await f.approval.decide(run.runKey,f.roles.PM,"APPROVED");expect(final.status).toBe("TERMINAL");
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[held.current_balance_id]))[0].qty).toBe("0.000000");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_approval_results WHERE part_replacement_id=?",[pending.id]))[0].n)).toBe(1);
 });
});
