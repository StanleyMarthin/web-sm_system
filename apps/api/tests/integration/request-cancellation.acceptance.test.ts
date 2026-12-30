import {randomUUID} from "node:crypto";
import {test,expect} from "bun:test";
import {rejects} from "node:assert/strict";
import type {Pool,RowDataPacket,ResultSetHeader} from "mysql2/promise";
import type {AuthUser} from "@smsystem/contracts/auth";
import {createVendorRequestSchema} from "@smsystem/contracts/vendor";
import type {ApiEnv} from "@/config/env";
import {MySqlPrRepository} from "@/repositories/pr/pr.repo";
import {MySqlVendorRepository} from "@/repositories/vendor/vendor.repo";
import {PurchaseService} from "@/services/purchase/purchase.service";
import {ApprovalCoordinator,type ApprovalRedis} from "@/services/approval/approval.service";
import {createPurchaseApprovalAdapters} from "@/services/purchase/purchase-approval";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createOperationalFixture} from "../../../../tools/acceptance/operational-fixture";
import {commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",AUDIT_DB_NAME:"sms_log",CLIENT_DB_NAME:"sms_client"} as ApiEnv;
const rows=async(pool:Pool,sql:string,values:unknown[]=[])=> (await pool.query<RowDataPacket[]>(sql,values))[0];
async function fixture(pool:Pool,redis:ApprovalRedis){
 const f=await createOperationalFixture(pool,["PR_ORDER","VENDOR_UPDATE_STATUS","PURCHASE_VIEW","PURCHASE_ORDER","PURCHASE_VENDOR_MANAGE","PURCHASE_ASSIGN","PURCHASE_WOV_MANAGE"]);
 const prRepo=new MySqlPrRepository(()=>pool,env),wovRepo=new MySqlVendorRepository(()=>pool,env),purchase=new PurchaseService(pool,env),approvals=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env);
 const createWov=()=>wovRepo.create({actorId:f.actors.OP.employeeId,actorName:f.actors.OP.fullName,divisionName:f.actors.OP.divisionName!,scope:f.actors.OP.scope},createVendorRequestSchema.parse({...keys(),carId:f.carId,targetDivisionId:f.divisionId,items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic cancellation WOV",quantity:1,uom:"pcs"}]}));
 const approve=async(subjectType:"PR"|"WOV",subjectId:string)=>{const run=await approvals.start({subjectType,subjectId},f.actors.KD);await approvals.decide(run.runKey,f.actors.KP,"APPROVED");await approvals.decide(run.runKey,f.actors.PM,"APPROVED");await purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"request.accept",subjectType,subjectId,expectedVersion:1});};
 return{...f,prRepo,wovRepo,purchase,approvals,createWov,approve};
}
function faultPool(pool:Pool,mode:"OUTBOX"|"COMMIT"){
 let fail=true;
 return new Proxy(pool,{get(target,key){
  if(key==="getConnection")return async()=>{const connection=await target.getConnection();return new Proxy(connection,{get(c,k){
   if(k==="execute")return async(sql:string,values:unknown[]=[])=>{if(fail&&mode==="OUTBOX"&&sql.includes("sm_transaction_outbox")&&values[1]==="procurement.cancelled"){fail=false;throw Error("SYNTHETIC_CANCEL_OUTBOX_FAILURE");}return c.execute(sql,values);};
   if(k==="commit")return async()=>{await c.commit();if(fail&&mode==="COMMIT"){fail=false;throw Object.assign(Error("Synthetic lost commit response"),{code:"ECONNRESET"});}};
   const value=Reflect.get(c,k);return typeof value==="function"?value.bind(c):value;
  }});};
  const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;
 }});
}

actual("canonical cancellation: recommendation and pending PR/WOV preserve history, invalidate old approval and replay once",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),pr=await f.create(),wov=await f.createWov();
  const run=await f.approvals.start({subjectType:"PR",subjectId:pr.prId},f.actors.KD);
  const input={...keys(),expectedVersion:1,reason:"Synthetic request no longer needed"};
  const result=await f.prRepo.cancel(pr.prId,input.reason,{actor:f.actors.OP,input});expect(result.status).toBe("CANCELLED");
  expect(await f.prRepo.cancel(pr.prId,input.reason,{actor:f.actors.OP,input})).toEqual(result);
  expect(await f.prRepo.cancel(pr.prId,input.reason,{actor:f.actors.OP,input:{...input,operationKey:keys().operationKey}})).toEqual(result);
  await rejects(f.approvals.decide(run.runKey,f.actors.KP,"APPROVED"),/APPROVAL_DOCUMENT_CHANGED/u);
  const header=(await rows(pool,"SELECT status,document_version,submitted_by,requested_by FROM sms_purchase.pur_pr_header WHERE id=?",[pr.prId]))[0];expect(header.status).toBe("CANCELLED");expect(header.document_version).toBe(2);expect(header.submitted_by).toBe(f.actors.KD.employeeId);expect(header.requested_by).toBe(f.actors.OP.employeeId);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_approval_results WHERE pr_id=?",[pr.prId]))[0].n)).toBe(0);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='procurement.cancelled' AND aggregate_reference=?",[`PR:${pr.prId}`]))[0].n)).toBe(1);
  const legacy={reason:"Synthetic legacy-compatible cancellation"};expect((await f.wovRepo.cancel(wov.wovId,legacy.reason,{actor:f.actors.OP,input:legacy})).status).toBe("CANCELLED");
  expect((await f.wovRepo.cancel(wov.wovId,legacy.reason,{actor:f.actors.OP,input:legacy})).status).toBe("CANCELLED");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?",[wov.wovId]))[0].n)).toBe(1);
 });
});
actual("canonical cancellation: active draft PO snapshot protects PR even before any live allocation exists",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),pr=await f.create();await f.approve("PR",pr.prId);
  const item=String((await rows(pool,"SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?",[pr.prId]))[0].id);
  const vendor=await f.purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"vendor.save",code:`SYN-C-${randomUUID().slice(0,8)}`,name:"Synthetic cancel dependency",active:true});
  const order=await f.purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"order.create",vendorId:vendor.id,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"1",unitPrice:"1",uom:"pcs",allocations:[{prItemId:item,qty:"1"}]}]});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_pr_po_allocations WHERE pr_item_id=?",[item]))[0].n)).toBe(0);
  const input={...keys(),expectedVersion:1,reason:"Synthetic blocked draft dependency"};await rejects(f.prRepo.cancel(pr.prId,input.reason,{actor:f.actors.OP,input}),/REQUEST_CANCEL_DEPENDENCY/u);
  expect((await rows(pool,"SELECT status,document_version FROM sms_purchase.pur_pr_header WHERE id=?",[pr.prId]))[0]).toMatchObject({status:"HUNTING",document_version:1});
  expect((await rows(pool,"SELECT document_status FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0].document_status).toBe("DRAFT");
 });
});
actual("canonical cancellation: WOV internal PIC closes with history while a vendor commitment stays fail-closed",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),wov=await f.createWov();await f.approve("WOV",wov.wovId);
  await f.purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"assignment.set",wovId:wov.wovId,employeeId:f.actors.KD_PURCHASE.employeeId,role:"HUNTER"});
  const input={...keys(),expectedVersion:1,reason:"Synthetic internal work withdrawn"};expect((await f.wovRepo.cancel(wov.wovId,input.reason,{actor:f.actors.OP,input})).status).toBe("CANCELLED");
  const pics=await rows(pool,"SELECT ended_at FROM sms_purchase.vnd_wo_vendor_pic_assignments WHERE wov_id=?",[wov.wovId]);expect(pics.length).toBe(1);expect(pics[0].ended_at!==null).toBe(true);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_approval_results WHERE wov_id=?",[wov.wovId]))[0].n)).toBe(1);
  const second=await f.createWov();await f.approve("WOV",second.wovId);
  const item=String((await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?",[second.wovId]))[0].id);
  const vendor=await f.purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"vendor.save",code:`SYN-V-${randomUUID().slice(0,8)}`,name:"Synthetic WOV commitment",active:true});
  await f.purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"wov.assign",wovId:second.wovId,vendorId:vendor.id,items:[{wovItemId:item,qty:"1"}]});
  await rejects(f.wovRepo.cancel(second.wovId,input.reason,{actor:f.actors.OP,input:{...input,...keys()}}),/REQUEST_CANCEL_DEPENDENCY/u);
  expect((await rows(pool,"SELECT status,document_version FROM sms_purchase.vnd_wo_vendor WHERE id=?",[second.wovId]))[0]).toMatchObject({status:"OPEN",document_version:1});
 });
});
actual("canonical cancellation: stale document, revoked actor and forged global scope cannot cancel another request",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),pr=await f.create(),input={...keys(),expectedVersion:9,reason:"Synthetic denied cancellation"};
  await rejects(f.prRepo.cancel(pr.prId,input.reason,{actor:f.actors.OP,input}),/REQUEST_CANCEL_DOCUMENT_CHANGED/u);
  const [role]=await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_role(role_name,description) VALUES (?,'Synthetic cancellation negative scope')",[`SYN-CANCEL-${randomUUID()}`]);
  await pool.execute("INSERT INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code='PR_ORDER'",[role.insertId]);
  const [division]=await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('Synthetic separate cancellation division',?)",[`C${randomUUID().slice(0,8)}`]);
  const id=`QA-CANCEL-${randomUUID().slice(0,14)}`;await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) VALUES (?,'Synthetic scoped cancel','NO-LOGIN',?,?,1)",[id,role.insertId,division.insertId]);
  const forged={...f.actors.OP,employeeId:id,permissions:["PR_ORDER","view_all_units"],scope:{...f.actors.OP.scope,canViewAllUnits:true}} as AuthUser;
  await rejects(f.prRepo.cancel(pr.prId,input.reason,{actor:forged,input:{...input,expectedVersion:1}}),/REQUEST_CANCEL_FORBIDDEN/u);
  await pool.execute("UPDATE sms_db.sm_employee SET is_active=0 WHERE employee_id=?",[f.actors.OP.employeeId]);
  await rejects(f.prRepo.cancel(pr.prId,input.reason,{actor:f.actors.OP,input:{...input,expectedVersion:1}}),/REQUEST_CANCEL_FORBIDDEN/u);
  expect((await rows(pool,"SELECT status,document_version FROM sms_purchase.pur_pr_header WHERE id=?",[pr.prId]))[0]).toMatchObject({status:"OPEN",document_version:1});
 });
});
actual("canonical cancellation: outbox failure rolls back every side effect and uncertain commit recovers the original result",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),pr=await f.create(),input={...keys(),expectedVersion:1,reason:"Synthetic cancellation fault recovery"};
  const broken=new MySqlPrRepository(()=>faultPool(pool,"OUTBOX"),env);
  await rejects(broken.cancel(pr.prId,input.reason,{actor:f.actors.OP,input}),/SYNTHETIC_CANCEL_OUTBOX_FAILURE/u);
  expect((await rows(pool,"SELECT status,document_version FROM sms_purchase.pur_pr_header WHERE id=?",[pr.prId]))[0]).toMatchObject({status:"OPEN",document_version:1});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='procurement.cancelled' AND aggregate_reference=?",[`PR:${pr.prId}`]))[0].n)).toBe(0);
  const uncertain=new MySqlPrRepository(()=>faultPool(pool,"COMMIT"),env),saved=await uncertain.cancel(pr.prId,input.reason,{actor:f.actors.OP,input});expect(saved.status).toBe("CANCELLED");
  expect(await f.prRepo.cancel(pr.prId,input.reason,{actor:f.actors.OP,input})).toEqual(saved);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='procurement.cancelled' AND aggregate_reference=?",[`PR:${pr.prId}`]))[0].n)).toBe(1);
 });
});

actual("canonical cancellation: concurrent retries post once and racing a new PO draft cannot leave cancelled allocated demand",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),pr=await f.create(),input={...keys(),expectedVersion:1,reason:"Synthetic concurrent cancellation"};
  const results=await Promise.all(Array.from({length:4},()=>f.prRepo.cancel(pr.prId,input.reason,{actor:f.actors.OP,input})));
  expect(results.every(result=>result.status==="CANCELLED")).toBe(true);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='procurement.cancelled' AND aggregate_reference=?",[`PR:${pr.prId}`]))[0].n)).toBe(1);
  const second=await f.create();await f.approve("PR",second.prId);
  const item=String((await rows(pool,"SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?",[second.prId]))[0].id);
  const vendor=await f.purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"vendor.save",code:`SYN-R-${randomUUID().slice(0,8)}`,name:"Synthetic cancellation race",active:true});
  const cancel={...keys(),expectedVersion:1,reason:"Synthetic cancellation versus draft"};
  const raced=await Promise.allSettled([
   f.prRepo.cancel(second.prId,cancel.reason,{actor:f.actors.OP,input:cancel}),
   f.purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"order.create",vendorId:vendor.id,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"1",unitPrice:"1",uom:"pcs",allocations:[{prItemId:item,qty:"1"}]}]}),
  ]);
  expect(raced.filter(result=>result.status==="fulfilled").length).toBe(1);
  const header=(await rows(pool,"SELECT status,document_version FROM sms_purchase.pur_pr_header WHERE id=?",[second.prId]))[0];
  if(raced[0].status==="fulfilled"){
   expect(header).toMatchObject({status:"CANCELLED",document_version:2});
   expect(raced[1].status).toBe("rejected");
  }else{
   expect(header).toMatchObject({status:"HUNTING",document_version:1});
   await rejects(f.prRepo.cancel(second.prId,cancel.reason,{actor:f.actors.OP,input:cancel}),/REQUEST_CANCEL_DEPENDENCY/u);
  }
 });
});
