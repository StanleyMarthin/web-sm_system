import {randomUUID} from "node:crypto";
import {rejects} from "node:assert/strict";
import {expect,test} from "bun:test";
import type {Pool,RowDataPacket} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {MySqlVendorRepository} from "@/repositories/vendor/vendor.repo";
import {PurchaseService} from "@/services/purchase/purchase.service";
import {ApprovalCoordinator,type ApprovalRedis} from "@/services/approval/approval.service";
import {createPurchaseApprovalAdapters,lockPurchaseApprovalDocument} from "@/services/purchase/purchase-approval";
import {documentHash} from "@/services/transactions/business-transaction";
import {getAvailability} from "@/services/inventory/inventory-engine";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createOperationalFixture} from "../../../../tools/acceptance/operational-fixture";
import {commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";
import {executeInventory} from "../../../../tools/acceptance/inventory-fixture";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
async function rows(pool:Pool,sql:string,params:unknown[]=[]){return(await pool.query<RowDataPacket[]>(sql,params))[0];}
async function fixture(pool:Pool,redis:ApprovalRedis,quantity="2",physical=false,executionLocation:"ON_SITE"|"OFF_SITE"="OFF_SITE"){
 const op=await createOperationalFixture(pool,["PURCHASE_VIEW","PURCHASE_WOV_MANAGE","PURCHASE_VENDOR_MANAGE","PURCHASE_ACCEPT","QC_SUBMIT","SYNTHETIC_WOV_CHECK"]),maker=op.actors.KD,checker=op.actors.QA,service=new PurchaseService(pool,env);
 const vendor=await service.execute(maker,{...keys(),type:"vendor.save",code:`SYN-WOV-${randomUUID()}`,name:"Synthetic logistics vendor",active:true});
 const input={...keys(),carId:op.carId,targetDivisionId:op.divisionId,coreId:null,prId:null,vendorId:vendor.id,vendorName:"Synthetic logistics vendor",picVendor:null,itemName:null,quantity:null,uom:null,goodsConditionOut:null,targetDateReturn:null,estimatedCost:null,remarks:null,items:[{masterItemId:op.inventory.itemId,itemName:"Synthetic vendor work",quantity:Number(quantity),uom:"pcs",goodsConditionOut:null,estimatedCost:null}]};
 const wov=await new MySqlVendorRepository(()=>pool,env).create({actorId:maker.employeeId,actorName:maker.fullName,divisionName:"SYNTHETIC",scope:maker.scope},input);
 expect((await rows(pool,"SELECT date_out,date_in FROM sms_purchase.vnd_wo_vendor WHERE id=?",[wov.wovId]))[0]).toMatchObject({date_out:null,date_in:null});
 const adapters=createPurchaseApprovalAdapters(env),approvals=new ApprovalCoordinator(adapters,pool,async()=>redis,env);
 const request=await approvals.start({subjectType:"WOV",subjectId:wov.wovId},maker);await approvals.decide(request.runKey,op.actors.KP,"APPROVED");await approvals.decide(request.runKey,op.actors.PM,"APPROVED");
 await service.execute(op.actors.KD_PURCHASE,{...keys(),type:"request.accept",subjectType:"WOV",subjectId:wov.wovId,expectedVersion:1});
 const itemId=String((await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?",[wov.wovId]))[0].id);
 const assigned=await service.execute(maker,{...keys(),type:"wov.assign",wovId:wov.wovId,vendorId:vendor.id,executionLocation,scopeDescription:"Synthetic repair with physical custody",agreedAmount:"100.1234",currencyCode:"IDR",items:[{wovItemId:itemId,qty:quantity}]});
 const assignmentItemId=String((await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_assignment_items WHERE assignment_id=?",[assigned.id]))[0].id);
 await rejects(approvals.start({subjectType:"WOV_ASSIGNMENT",subjectId:assigned.id},maker),/APPROVAL_POLICY_NOT_CONFIGURED/u);
 adapters.WOV_ASSIGNMENT!.policy=async()=>{const base={version:"synthetic-wov-logistics",makerChecker:true,stages:[{code:"SYNTHETIC_WOV_CHECK",permission:"SYNTHETIC_WOV_CHECK",employeeIds:[checker.employeeId],roleIds:[],requiredCount:1}]};return{...base,hash:documentHash(base)};};
 const run=await approvals.start({subjectType:"WOV_ASSIGNMENT",subjectId:assigned.id},maker);const approved=await approvals.decide(run.runKey,checker,"APPROVED");
 await service.execute(maker,{...keys(),type:"wov.release",assignmentId:assigned.id,expectedVersion:1,approvalResultId:approved.resultId!});
 const vendorParty=randomUUID();await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,vendor_id,name,is_active) VALUES (?,'VENDOR',?,'Synthetic vendor custody',1)",[vendorParty,vendor.id]);
 let sourceBalanceId=op.inventory.firstBalanceId,physicalId:string|undefined;
 if(physical){physicalId=randomUUID();await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items(id,item_id,item_type,serial_number) VALUES (?,?,'INDIVIDUAL','Synthetic WOV physical')",[physicalId,op.inventory.itemId]);const posting=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:op.inventory.itemId,quantity:"1",presenceMove:true,destination:{...op.inventory.first,inventoryItemId:physicalId}}]});sourceBalanceId=posting.items[0].destinationBalanceId!;}
 const cycle=async(qty:string,rejectedCycleItemId?:string)=>{const result=await service.execute(maker,{...keys(),type:"wov.cycle",assignmentId:assigned.id,cycleType:rejectedCycleItemId?"REWORK":"INITIAL",executionResult:"Synthetic actual work result",startedAt:new Date(Date.now()-1000).toISOString(),completedAt:new Date().toISOString(),items:[{assignmentItemId,qty,rejectedCycleItemId}]});return String((await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_cycle_items WHERE cycle_id=?",[result.id]))[0].id);};
 return{op,maker,checker,service,assigned,assignmentItemId,vendorParty,sourceBalanceId,physicalId,wovId:wov.wovId,cycle};
}

actual("WOV off-site: frozen exact commercial terms, partial return/QC and rejected physical rework preserve custody and ledger",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis);
  const documentConnection=await pool.getConnection();try{const locked=await lockPurchaseApprovalDocument(documentConnection,env,{subjectType:"WOV_ASSIGNMENT",subjectId:f.assigned.id});expect(locked.document).toMatchObject({executionLocation:"OFF_SITE",agreedAmount:"100.1234",currencyCode:"IDR"});}finally{documentConnection.release();}
  await rejects(f.cycle("2"),/WOV_EXECUTION_BEFORE_DISPATCH/u);
  const dispatchCommand={...keys(),type:"wov.dispatch" as const,assignmentItemId:f.assignmentItemId,sourceBalanceId:f.sourceBalanceId,locationId:f.op.inventory.second.locationId,vendorCustodianPartyId:f.vendorParty,qty:"2"};
  const dispatched=await Promise.all(Array.from({length:5},()=>f.service.execute(f.maker,{...dispatchCommand,operationKey:keys().operationKey})));expect(new Set(dispatched.map(r=>r.id)).size).toBe(1);
  const dispatch=dispatched[0],cycleItemId=await f.cycle("2");
  const dates=(await rows(pool,"SELECT DATE_FORMAT(h.date_out,'%Y-%m-%d') dateOut,h.date_in,DATE_FORMAT(m.occurred_at,'%Y-%m-%d') movementDate FROM sms_purchase.vnd_wo_vendor h JOIN sms_purchase.vnd_wo_vendor_assignments a ON a.wov_id=h.id JOIN sms_purchase.vnd_wo_vendor_assignment_items ai ON ai.assignment_id=a.id JOIN sms_purchase.vnd_wo_vendor_inventory_links l ON l.assignment_item_id=ai.id JOIN sms_warehouse.wh_inventory_movement_items mi ON mi.id=l.movement_item_id JOIN sms_warehouse.wh_inventory_movements m ON m.id=mi.movement_id WHERE h.id=? AND l.id=?",[f.wovId,dispatch.id]))[0];
  expect(dates.dateOut).toBe(dates.movementDate);expect(dates.date_in).toBeNull();
  const held=(await rows(pool,"SELECT i.destination_balance_id id FROM sms_purchase.vnd_wo_vendor_inventory_links l JOIN sms_warehouse.wh_inventory_movement_items i ON i.id=l.movement_item_id WHERE l.id=?",[dispatch.id]))[0];
  const connection=await pool.getConnection();try{expect((await getAvailability(connection,[String(held.id)]))[0].free_qty).toBe("0.000000");}finally{connection.release();}
  const firstReturn=await f.service.execute(f.maker,{...keys(),type:"wov.return",dispatchId:dispatch.id,cycleItemId,locationId:f.op.inventory.first.locationId,qty:"1"});
  const received=(await rows(pool,"SELECT DATE_FORMAT(h.date_in,'%Y-%m-%d') dateIn,DATE_FORMAT(m.occurred_at,'%Y-%m-%d') movementDate FROM sms_purchase.vnd_wo_vendor h JOIN sms_purchase.vnd_wo_vendor_assignments a ON a.wov_id=h.id JOIN sms_purchase.vnd_wo_vendor_assignment_items ai ON ai.assignment_id=a.id JOIN sms_purchase.vnd_wo_vendor_inventory_links l ON l.assignment_item_id=ai.id JOIN sms_warehouse.wh_inventory_movement_items mi ON mi.id=l.movement_item_id JOIN sms_warehouse.wh_inventory_movements m ON m.id=mi.movement_id WHERE h.id=? AND l.id=?",[f.wovId,firstReturn.id]))[0];expect(received.dateIn).toBe(received.movementDate);
  await rejects(f.service.execute(f.checker,{...keys(),type:"wov.inspect",cycleItemId,acceptedQty:"2",rejectedQty:"0",notes:null}),/WOV_QC_BEFORE_PHYSICAL_RETURN/u);
  const secondReturn=await f.service.execute(f.maker,{...keys(),type:"wov.return",dispatchId:dispatch.id,cycleItemId,locationId:f.op.inventory.first.locationId,qty:"1"});
  await f.service.execute(f.checker,{...keys(),type:"wov.inspect",cycleItemId,acceptedQty:"1",rejectedQty:"1",notes:"Synthetic partial reject"});
  const rejected=(await rows(pool,"SELECT id,rejected_balance_id source FROM sms_purchase.vnd_wo_vendor_inventory_links WHERE cycle_item_id=? AND rejected_qty>0",[cycleItemId]))[0];expect(rejected).toBeDefined();
  const resent=await f.service.execute(f.maker,{...keys(),type:"wov.dispatch",assignmentItemId:f.assignmentItemId,sourceBalanceId:String(rejected.source),rejectedReturnId:String(rejected.id),locationId:f.op.inventory.second.locationId,vendorCustodianPartyId:f.vendorParty,qty:"1"});
  const rework=await f.cycle("1",cycleItemId);await f.service.execute(f.maker,{...keys(),type:"wov.return",dispatchId:resent.id,cycleItemId:rework,locationId:f.op.inventory.first.locationId,qty:"1"});
  await f.service.execute(f.checker,{...keys(),type:"wov.inspect",cycleItemId:rework,acceptedQty:"1",rejectedQty:"0",notes:null});
  expect((await rows(pool,"SELECT status FROM sms_purchase.vnd_wo_vendor_assignments WHERE id=?",[f.assigned.id]))[0].status).toBe("COMPLETED");
  const [totals]=await rows(pool,"SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE item_id=?",[f.op.inventory.itemId]);expect(totals.qty).toBe("20.000000");
  await rejects(f.service.execute(f.maker,{...keys(),type:"wov.return",dispatchId:dispatch.id,cycleItemId,locationId:f.op.inventory.first.locationId,qty:"1"}),/WOV_ASSIGNMENT_NOT_RELEASED|WOV_RETURN_QUANTITY_EXCEEDED/u);
  expect(secondReturn.id).not.toBe(dispatch.id);
 });
});

actual("WOV physical: unmatched vendor/owner/scope, unauthorized dispatch, fractional identity and bad destination roll back without extra links",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis,"1",true),before=(await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n;
  const input={...keys(),type:"wov.dispatch" as const,assignmentItemId:f.assignmentItemId,sourceBalanceId:f.sourceBalanceId,locationId:f.op.inventory.second.locationId,vendorCustodianPartyId:f.vendorParty,qty:"1"};
  await rejects(f.service.execute({...f.maker,permissions:[]},input),/FORBIDDEN/u);
  await rejects(f.service.execute(f.maker,{...input,...keys(),vendorCustodianPartyId:f.op.inventory.ownerPartyId}),/WOV_VENDOR_CUSTODY_MISMATCH/u);
  await rejects(f.service.execute(f.maker,{...input,...keys(),qty:"0.5"}),/PURCHASE_PHYSICAL_WHOLE_POSITION_REQUIRED/u);
  await rejects(f.service.execute(f.maker,{...input,...keys(),locationId:2147483647}),/INVENTORY_LOCATION_NOT_FOUND/u);
  expect((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n).toBe(before);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_inventory_links WHERE assignment_item_id=?",[f.assignmentItemId]))[0].n)).toBe(0);
  expect((await rows(pool,"SELECT date_out FROM sms_purchase.vnd_wo_vendor WHERE id=?",[f.wovId]))[0].date_out).toBeNull();
  const dispatch=await f.service.execute(f.maker,input),cycleItemId=await f.cycle("1");
  await f.service.execute(f.maker,{...keys(),type:"wov.return",dispatchId:dispatch.id,cycleItemId,locationId:f.op.inventory.first.locationId,qty:"1"});
  await rejects(f.service.execute(f.checker,{...keys(),type:"wov.inspect",cycleItemId,acceptedQty:"0.5",rejectedQty:"0.5",notes:null}),/PURCHASE_PHYSICAL_SPLIT_QC_FORBIDDEN/u);
  await f.service.execute(f.checker,{...keys(),type:"wov.inspect",cycleItemId,acceptedQty:"1",rejectedQty:"0",notes:null});
  const active=await rows(pool,"SELECT qty,presence_active FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1",[f.physicalId]);expect(active.length).toBe(1);expect(active[0].qty).toBe("1.000000");
 });
});

actual("WOV on-site and stale commercial terms: service execution posts no inventory, altered agreed value cannot reuse final approval",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis,"1",false,"ON_SITE"),before=Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n);
  const cycleItemId=await f.cycle("1");await f.service.execute(f.checker,{...keys(),type:"wov.inspect",cycleItemId,acceptedQty:"1",rejectedQty:"0",notes:null});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n)).toBe(before);
  expect((await rows(pool,"SELECT date_out,date_in FROM sms_purchase.vnd_wo_vendor WHERE id=?",[f.wovId]))[0]).toMatchObject({date_out:null,date_in:null});
  await pool.execute("UPDATE sms_purchase.vnd_wo_vendor_assignments SET agreed_amount=200 WHERE id=?",[f.assigned.id]);
  const connection=await pool.getConnection();try{await rejects(lockPurchaseApprovalDocument(connection,env,{subjectType:"WOV_ASSIGNMENT",subjectId:f.assigned.id}),/WOV_ASSIGNMENT_HASH_MISMATCH/u);}finally{connection.release();}
 });
});
