import {randomInt,randomUUID} from "node:crypto";
import {rejects} from "node:assert/strict";
import {expect,test} from "bun:test";
import type {RowDataPacket} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {createPrRequestSchema} from "@smsystem/contracts/pr";
import {MySqlPrRepository} from "@/repositories/pr/pr.repo";
import {ApprovalCoordinator} from "@/services/approval/approval.service";
import {createPurchaseApprovalAdapters} from "@/services/purchase/purchase-approval";
import {DefaultInventoryService} from "@/services/inventory/inventory.service";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createOperationalFixture} from "../../../../tools/acceptance/operational-fixture";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log",CLIENT_DB_NAME:"sms_client"} as ApiEnv;
const keys=()=>({operationKey:`pr-lineage:${randomUUID()}`,businessEventKey:`pr-lineage:${randomUUID()}`});

actual("PR detail lineage: two panels and Countdown survive retry/edit, foreign parents roll back, stale approval cannot finalize",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createOperationalFixture(pool),actor=f.actors.OP,repo=new MySqlPrRepository(()=>pool,env);
  const panels=[randomInt(100_000_000,2_000_000_000),randomInt(100_000_000,2_000_000_000)],jobs=[randomUUID(),randomUUID()];
  const context={actorId:actor.employeeId,actorName:actor.fullName,divisionName:actor.divisionName!,scope:actor.scope};
  for(const [index,id] of panels.entries()){
   await pool.execute("INSERT INTO sms_db.master_panels(id,car_id,panel_name,name_part) VALUES (?,?,'Synthetic PR lineage',?)",[id,f.carId,`Synthetic part ${index}`]);
   await pool.execute("INSERT INTO sms_db.sm_jobdesc_countdown(id,car_id,division_id,panel_id,work_description) VALUES (?,?,?,?,'Synthetic PR lineage job')",[jobs[index],f.carId,f.divisionId,id]);
  }
  const input=createPrRequestSchema.parse({...keys(),carId:f.carId,targetDivisionId:f.divisionId,items:panels.map((panelId,index)=>({panelId,countdownId:jobs[index],itemName:`Synthetic part ${index}`,qty:1,uom:"pcs"}))});
  const created=await repo.create(context,input);
  expect(await repo.create(context,{...input,operationKey:keys().operationKey})).toEqual(created);
  let detail=await repo.findById({employeeId:actor.employeeId,scope:actor.scope,prId:created.prId});
  expect(detail!.items.map(item=>item.panelId)).toEqual(panels);
  expect(detail!.items.map(item=>item.countdownId)).toEqual(jobs);
  expect(detail!.items.map(item=>item.panelName)).toEqual(["Synthetic part 0","Synthetic part 1"]);
  await rejects(pool.execute("DELETE FROM sms_db.master_panels WHERE id=?",[panels[0]]),/foreign key constraint/u);
  const denied={...input,...keys(),items:[{...input.items[0]!,countdownId:jobs[1]}]};
  await rejects(repo.create(context,denied),/PR_COUNTDOWN_PARENT_MISMATCH/u);
  const [rolledBack]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?",[denied.operationKey]);
  expect(rolledBack.length).toBe(0);
  const foreignUnit=randomUUID(),foreignPanel=randomInt(100_000_000,2_000_000_000);
  await pool.execute("INSERT INTO sms_db.cars(id,unit_name,unit_type,status) VALUES (?,'Synthetic foreign PR parent','VIRTUAL','PLAN')",[foreignUnit]);
  await pool.execute("INSERT INTO sms_db.master_panels(id,car_id,name_part) VALUES (?,?,'Synthetic foreign PR part')",[foreignPanel,foreignUnit]);
  await rejects(repo.create(context,{...input,...keys(),items:[{...input.items[0]!,panelId:foreignPanel}]}),/UNIT_PANEL_NOT_FOUND/u);
  const approvals=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env),reference={subjectType:"PR" as const,subjectId:created.prId};
  const old=await approvals.start(reference,f.actors.KD);
  const update=createPrRequestSchema.parse({...input,...keys(),expectedVersion:1,items:detail!.items.map(item=>({detailId:item.itemId,itemName:item.itemName,qty:item.qty,uom:item.uom}))});
  await repo.update(created.prId,update,context);
  await rejects(approvals.decide(old.runKey,f.actors.KP,"APPROVED"),/APPROVAL_DOCUMENT_CHANGED/u);
  detail=await repo.findById({employeeId:actor.employeeId,scope:actor.scope,prId:created.prId});
  expect(detail!.header.documentVersion).toBe(2);
  expect(detail!.header.submittedBy).toBe(null);
  expect(detail!.items.map(item=>item.panelId)).toEqual(panels);
  expect(detail!.items.map(item=>item.countdownId)).toEqual(jobs);
  const current=await approvals.start(reference,f.actors.KD);
  await approvals.decide(current.runKey,f.actors.KP,"APPROVED");
  await approvals.decide(current.runKey,f.actors.PM,"APPROVED");
  const [final]=await pool.query<RowDataPacket[]>("SELECT document_version,final_decision FROM sms_db.sm_approval_results WHERE pr_id=?",[created.prId]);
  expect(final.map(row=>Number(row.document_version))).toEqual([2]);expect(final[0].final_decision).toBe("APPROVED");
 });
});

actual("PR detail lineage: existing header-only rows retain read compatibility without backfilling approval content",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool),actor=f.actors.OP,repo=new MySqlPrRepository(()=>pool,env),panelId=randomInt(100_000_000,2_000_000_000);
  await pool.execute("INSERT INTO sms_db.master_panels(id,car_id,name_part) VALUES (?,?,'Synthetic legacy common part')",[panelId,f.carId]);
  const created=await f.create();
  await pool.execute("UPDATE sms_purchase.pur_pr_header SET master_panel_id=? WHERE id=?",[panelId,created.prId]);
  const detail=await repo.findById({employeeId:actor.employeeId,scope:actor.scope,prId:created.prId});
  expect(detail!.items[0].panelId).toBe(panelId);expect(detail!.items[0].panelName).toBe("Synthetic legacy common part");
  const [raw]=await pool.query<RowDataPacket[]>("SELECT master_panel_id,countdown_id FROM sms_purchase.pur_pr_items WHERE pr_id=?",[created.prId]);
  expect(raw[0]).toMatchObject({master_panel_id:null,countdown_id:null});
 });
});

actual("PR Warehouse provenance: scoped canonical source survives retry/edit and binds the final approval without reposting stock",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createOperationalFixture(pool),actor=f.actors.OP,repo=new MySqlPrRepository(()=>pool,env),inventory=new DefaultInventoryService(pool,env);
  const context={actorId:actor.employeeId,actorName:actor.fullName,divisionName:actor.divisionName!,scope:actor.scope};
  const panel=randomInt(100_000_000,2_000_000_000),job=randomUUID();
  await pool.execute("INSERT INTO sms_db.master_panels(id,car_id,name_part) VALUES (?,?,'Synthetic WH procurement source')",[panel,f.carId]);
  await pool.execute("INSERT INTO sms_db.sm_jobdesc_countdown(id,car_id,division_id,panel_id,work_description) VALUES (?,?,?,?,'Synthetic WH source job')",[job,f.carId,f.divisionId,panel]);
  const createSource=async()=>{
   const request=await inventory.execute({...keys(),action:"REQUEST",carId:f.carId,items:[{itemId:f.inventory.itemId,quantity:"2.000000",purpose:"INSTALL",masterPanelId:panel,countdownId:job}]},actor);
   const [lines]=await pool.query<RowDataPacket[]>("SELECT i.id,t.request_number FROM sms_warehouse.wh_transaction_items i JOIN sms_warehouse.wh_transactions t ON t.id=i.transaction_id WHERE i.transaction_id=?",[request.id]);
   return{id:String(lines[0].id),requestId:request.id,number:String(lines[0].request_number)};
  };
  const first=await createSource(),second=await createSource();
  const [stockBefore]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE item_id=?",[f.inventory.itemId]);
  const input=createPrRequestSchema.parse({...keys(),carId:f.carId,targetDivisionId:f.divisionId,items:[{sourceTransactionItemId:first.id,itemName:"Synthetic WH procurement source",qty:2,uom:"pcs"}]});
  const created=await repo.create(context,input);
  expect(await repo.create(context,{...input,operationKey:keys().operationKey})).toEqual(created);
  await rejects(repo.create(context,{...input,items:[{...input.items[0],sourceTransactionItemId:second.id}]}),/IDEMPOTENCY|OPERATION/u);
  let detail=await repo.findById({employeeId:actor.employeeId,scope:actor.scope,prId:created.prId});
  expect(detail!.items[0]).toMatchObject({sourceTransactionItemId:first.id,sourceRequestId:first.requestId,sourceRequestNumber:first.number,
    masterItemId:f.inventory.itemId,panelId:panel,countdownId:job});
  await rejects(pool.execute("DELETE FROM sms_warehouse.wh_transaction_items WHERE id=?",[first.id]),/fk_pr_item_warehouse_source044/u);
  const [raw]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_pr_items WHERE source_transaction_item_id=?",[first.id]);
  expect(raw.length).toBe(1);
  for(const patch of [{masterItemId:randomUUID()},{panelId:panel+1},{countdownId:randomUUID()}]){
   const denied=createPrRequestSchema.parse({...input,...keys(),items:[{...input.items[0],...patch}]});
   await rejects(repo.create(context,denied),/PR_WAREHOUSE_SOURCE_(ITEM|PARENT)_MISMATCH/u);
   const [rolledBack]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?",[denied.operationKey]);
   expect(rolledBack.length).toBe(0);
  }
  await rejects(repo.create(context,createPrRequestSchema.parse({...input,...keys(),items:[{...input.items[0],sourceTransactionItemId:randomUUID()}]})),/PR_WAREHOUSE_SOURCE_NOT_FOUND/u);
  const closed=await createSource();
  await inventory.execute({...keys(),action:"REVISE_REQUEST",requestItemId:closed.id,expectedVersion:1,quantity:"0.000000",reason:"Synthetic need withdrawn before procurement"},actor);
  await rejects(repo.create(context,createPrRequestSchema.parse({...input,...keys(),items:[{...input.items[0],sourceTransactionItemId:closed.id}]})),/PR_WAREHOUSE_SOURCE_CLOSED/u);
  const foreign=await createOperationalFixture(pool);
  const foreignRequest=await inventory.execute({...keys(),action:"REQUEST",carId:foreign.carId,items:[{itemId:foreign.inventory.itemId,quantity:"1.000000",purpose:"INSTALL"}]},foreign.actors.OP);
  const [foreignLines]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?",[foreignRequest.id]);
  await rejects(repo.create(context,createPrRequestSchema.parse({...input,...keys(),items:[{...input.items[0],sourceTransactionItemId:String(foreignLines[0].id)}]})),/PR_WAREHOUSE_SOURCE_SCOPE_MISMATCH/u);
  const [foreignDivision]=await pool.query<RowDataPacket[]>("SELECT division_id FROM sms_db.sm_employee WHERE employee_id=?",[f.actors.KD_PURCHASE.employeeId]);
  await rejects(repo.create({...context,scope:{...actor.scope,canViewAllUnits:true}},createPrRequestSchema.parse({...input,...keys(),targetDivisionId:Number(foreignDivision[0].division_id)})),/PR_WAREHOUSE_SOURCE_SCOPE_MISMATCH/u);
  const approvals=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env),reference={subjectType:"PR" as const,subjectId:created.prId};
  const old=await approvals.start(reference,f.actors.KD);
  const updated=createPrRequestSchema.parse({...input,...keys(),expectedVersion:1,items:[{...input.items[0],detailId:detail!.items[0].itemId,sourceTransactionItemId:second.id}]});
  await repo.update(created.prId,updated,context);
  await rejects(approvals.decide(old.runKey,f.actors.KP,"APPROVED"),/APPROVAL_DOCUMENT_CHANGED/u);
  detail=await repo.findById({employeeId:actor.employeeId,scope:actor.scope,prId:created.prId});
  expect(detail!.header.documentVersion).toBe(2);expect(detail!.items[0].sourceTransactionItemId).toBe(second.id);
  await repo.update(created.prId,createPrRequestSchema.parse({...updated,...keys(),expectedVersion:2,items:[{detailId:detail!.items[0].itemId,itemName:"Synthetic edited source",qty:2,uom:"pcs"}]}),context);
  detail=await repo.findById({employeeId:actor.employeeId,scope:actor.scope,prId:created.prId});
  expect(detail!.items[0].sourceTransactionItemId).toBe(second.id);
  const current=await approvals.start(reference,f.actors.KD);
  await approvals.decide(current.runKey,f.actors.KP,"APPROVED");await approvals.decide(current.runKey,f.actors.PM,"APPROVED");
  const [final]=await pool.query<RowDataPacket[]>("SELECT document_version,final_decision FROM sms_db.sm_approval_results WHERE pr_id=?",[created.prId]);
  expect(final.map(row=>Number(row.document_version))).toEqual([3]);expect(final[0].final_decision).toBe("APPROVED");
  const [stockAfter]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE item_id=?",[f.inventory.itemId]);
  expect(stockAfter[0].n).toBe(stockBefore[0].n);
 });
});
