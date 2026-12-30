import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect,test } from "bun:test";
import type { Pool,RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { MySqlPrRepository } from "@/repositories/pr/pr.repo";
import { MySqlVendorRepository } from "@/repositories/vendor/vendor.repo";
import { createVendorRequestSchema } from "@smsystem/contracts/vendor";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { ApprovalCoordinator } from "@/services/approval/approval.service";
import type { ApprovalRedis } from "@/services/approval/approval.service";
import { createPurchaseApprovalAdapters } from "@/services/purchase/purchase-approval";
import { documentHash } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import {createPrRequestSchema} from "@smsystem/contracts/pr";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
const permissions=["PURCHASE_VIEW","PURCHASE_SOURCE","PURCHASE_ORDER","PURCHASE_ASSIGN","PURCHASE_VENDOR_MANAGE","PURCHASE_RECEIVE","SYNTHETIC_CHECK"];

async function processingFixture(pool:Pool,redis:ApprovalRedis,intents:Array<"PURCHASE"|"HUNTING"|"PRICE_CHECK">=["PURCHASE"]){
 const f=await createOperationalFixture(pool,[...permissions,"PR_ORDER","QC_SUBMIT","PURCHASE_RETURN"]),service=new PurchaseService(pool,env),maker=f.actors.KD,repo=new MySqlPrRepository(()=>pool,env);
 const pr=await repo.create({actorId:maker.employeeId,actorName:maker.fullName,divisionName:maker.divisionName!,scope:maker.scope},createPrRequestSchema.parse({...keys(),carId:f.carId,targetDivisionId:f.divisionId,items:intents.map((intent,index)=>({intent,masterItemId:f.inventory.itemId,itemName:`Synthetic completion ${index}`,qty:10,uom:"pcs"}))}));
 const adapters=createPurchaseApprovalAdapters(env);
 adapters.PO_REVISION!.policy=async()=>{const policy={version:"synthetic-pr-remainder",makerChecker:true,stages:[{code:"SYNTHETIC_CHECK",permission:"SYNTHETIC_CHECK",roleIds:[],employeeIds:[f.actors.QA.employeeId],requiredCount:1}]};return{...policy,hash:documentHash(policy)};};
 const approvals=new ApprovalCoordinator(adapters,pool,async()=>redis,env),run=await approvals.start({subjectType:"PR",subjectId:pr.prId},maker);
 await approvals.decide(run.runKey,f.actors.KP,"APPROVED");await approvals.decide(run.runKey,f.actors.PM,"APPROVED");
 await service.execute(f.actors.KD_PURCHASE,{...keys(),type:"request.accept",subjectType:"PR",subjectId:pr.prId,expectedVersion:1});
 const [items]=await pool.query<RowDataPacket[]>("SELECT id,intent FROM sms_purchase.pur_pr_items WHERE pr_id=? ORDER BY item_name",[pr.prId]);
 const vendor=await service.execute(maker,{...keys(),type:"vendor.save",code:`SYN-${randomUUID()}`,name:"Synthetic remainder vendor",active:true});
 const order=async(qty:string,prItemId=String(items[0].id))=>service.execute(maker,{...keys(),type:"order.create",vendorId:vendor.id,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty,unitPrice:"1",uom:"pcs",allocations:[{prItemId,qty}]}]});
 const receive=async(qty:string)=>{
  const po=await order(qty),[orders]=await pool.query<RowDataPacket[]>("SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[po.id]);
  const approvalRun=await approvals.start({subjectType:"PO_REVISION",subjectId:String(orders[0].pending_revision_id)},maker),approved=await approvals.decide(approvalRun.runKey,f.actors.QA,"APPROVED");
  await service.execute(maker,{...keys(),type:"order.number",poId:po.id,poNumber:`SYN-PO-${po.id}`});
  await service.execute(maker,{...keys(),type:"order.release",poId:po.id,expectedVersion:1,approvalResultId:approved.resultId!});
  await service.execute(maker,{...keys(),type:"order.purchase",poId:po.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
  const [lines]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[po.id]);
  const gr=await service.execute(maker,{...keys(),type:"receipt.create",poId:po.id,items:[{poItemId:String(lines[0].id),qty,locationId:f.inventory.first.locationId,ownerPartyId:f.inventory.ownerPartyId,custodianPartyId:null,conditionCode:"GOOD"}]});
  const [receipts]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?",[gr.id]);
  return{poId:po.id,grItemId:String(receipts[0].id)};
 };
 const read=()=>repo.findById({prId:pr.prId,employeeId:maker.employeeId,scope:maker.scope});
 return{f,service,maker,repo,pr,items,vendor,order,receive,read,approvals};
}

actual("PR intent completion: Hunting and price-check close independently, preserve source results and expose one closed canonical header",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const t=await processingFixture(pool,redis,["HUNTING","PRICE_CHECK"]);
  const [hunting,price]=t.items;
  const finish={...keys(),type:"request.complete-information" as const,prItemId:String(hunting.id),expectedVersion:1,notes:"Pencarian selesai; hasil tersedia untuk keputusan pemohon tanpa pembelian."};
  await rejects(t.service.execute(t.maker,finish),/PR_PRICE_CHECK_RESULT_REQUIRED/u);
  await t.service.execute(t.maker,{...keys(),type:"sourcing.record",prItemId:String(hunting.id),availability:"UNAVAILABLE",notes:"Hasil pencarian: belum ada vendor atau harga yang terverifikasi."});
  const [unknown]=await pool.query<RowDataPacket[]>("SELECT vendor_id,unit_price,qty,currency,availability FROM sms_purchase.pur_pr_sourcing WHERE pr_item_id=?",[hunting.id]);
  expect(unknown[0]).toMatchObject({vendor_id:null,unit_price:null,qty:null,currency:null,availability:"UNAVAILABLE"});
  await t.service.execute(t.maker,{...keys(),type:"sourcing.record",prItemId:String(price.id),vendorId:t.vendor.id,itemId:t.f.inventory.itemId,qty:"10",unitPrice:"1",currency:"IDR",notes:"Penawaran informasi sintetis"});
  expect((await t.service.execute(t.maker,finish)).status).toBe("COMPLETED");
  expect(await t.service.execute(t.maker,{...finish,operationKey:keys().operationKey})).toMatchObject({id:String(hunting.id),status:"COMPLETED"});
  expect((await t.read())?.header.processingStatus).toBe("PARTIAL");
  await t.service.execute(t.maker,{...keys(),type:"request.complete-price-check",prItemId:String(price.id),expectedVersion:1,notes:"Cek harga selesai; tidak ada instruksi pembelian."});
  const detail=await t.read();expect(detail?.header.processingStatus).toBe("CLOSED");
  expect(detail?.items[0]).toMatchObject({originalQuantity:"10.000000",cancelledQuantity:"0.000000",processingStatus:"COMPLETED",processingResult:finish.notes});
  expect((await t.service.workspace(t.maker,"overview",{search:detail!.header.prNumber,limit:25})).rows[0].status).toBe("CLOSED");
  const [orders]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_po_header WHERE vendor_id=?",[t.vendor.id]);expect(Number(orders[0].n)).toBe(0);
  await rejects(t.order("1",String(hunting.id)),/PR_CLOSED/u);
 });
});

actual("PR remainder: partial delivery plus uncommitted cancellation closes tracking without changing original approval, stock or document quantity",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const t=await processingFixture(pool,redis),itemId=String(t.items[0].id);await t.receive("6");
  const [before]=await pool.query<RowDataPacket[]>("SELECT document_hash FROM sms_db.sm_approval_results WHERE subject_type='PR' AND pr_id=?",[t.pr.prId]);
  const cancel={...keys(),type:"request.cancel-remainder" as const,prItemId:itemId,expectedVersion:1,expectedProcessingVersion:1,quantity:"4",reason:"Sisa empat tidak lagi diperlukan; enam telah diterima."};
  const result=await t.service.execute(t.maker,cancel);expect(result.version).toBe(2);expect(await t.service.execute(t.maker,{...cancel,operationKey:keys().operationKey})).toEqual(result);
  const detail=await t.read();expect(detail?.header.processingStatus).toBe("CLOSED");expect(detail?.header.documentVersion).toBe(1);
  expect(detail?.items[0]).toMatchObject({qty:10,originalQuantity:"10.000000",cancelledQuantity:"4.000000",effectiveQuantity:"6.000000",receivedQuantity:"6.000000",processingVersion:2});
  const [after]=await pool.query<RowDataPacket[]>("SELECT document_hash FROM sms_db.sm_approval_results WHERE subject_type='PR' AND pr_id=?",[t.pr.prId]);expect(after).toEqual(before);
  const [audit]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_log.log_audit_trails WHERE change_reason='pr.cancel-remainder' AND record_id=?",[itemId]);expect(Number(audit[0].n)).toBe(1);
  await rejects(t.order("1"),/PR_OVERALLOCATED/u);
  await rejects(t.service.execute(t.maker,{...cancel,...keys(),quantity:"0.000001",expectedProcessingVersion:1}),/PR_PROCESSING_VERSION_CONFLICT/u);
 });
});

actual("PR remainder: PO draft, stale version, current authority and concurrent command boundaries remain fail-closed",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const t=await processingFixture(pool,redis),itemId=String(t.items[0].id),base={type:"request.cancel-remainder" as const,prItemId:itemId,expectedVersion:1,expectedProcessingVersion:1,quantity:"4",reason:"Hanya kebutuhan yang belum terikat."};
  await rejects(t.service.execute({...t.maker,permissions:[]},{...keys(),...base}),/FORBIDDEN/u);
  await rejects(t.service.execute(t.maker,{...keys(),...base,expectedVersion:2}),/DOCUMENT_VERSION_CONFLICT/u);
  const raced=await Promise.allSettled([t.order("8"),t.service.execute(t.maker,{...keys(),...base})]);
  expect(raced.filter(result=>result.status==="fulfilled").length).toBe(1);
  const [line]=await pool.query<RowDataPacket[]>("SELECT CAST(cancelled_qty AS CHAR) cancelled_qty FROM sms_purchase.pur_pr_items WHERE id=?",[itemId]);
  if(line[0].cancelled_qty==="0.000000")await rejects(t.service.execute(t.maker,{...keys(),...base}),/PR_CANCEL_COMMITTED_QUANTITY/u);
  else await rejects(t.order("8"),/PR_OVERALLOCATED/u);
  const [role]=await pool.query<RowDataPacket[]>("SELECT role_id FROM sms_db.sm_employee WHERE employee_id=?",[t.maker.employeeId]);
  await pool.execute("DELETE rp FROM sms_db.sys_role_permissions rp JOIN sms_db.sys_permissions p ON p.id=rp.permission_id WHERE rp.role_id=? AND p.permission_code='PR_ORDER'",[role[0].role_id]);
  await rejects(t.service.execute(t.maker,{...keys(),...base,expectedProcessingVersion:2,quantity:"1"}),/FORBIDDEN/u);
 });
});

actual("PR remainder: audit/outbox rollback preserves original demand and failed identity can be retried",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const t=await processingFixture(pool,redis),itemId=String(t.items[0].id),command={...keys(),type:"request.cancel-remainder" as const,prItemId:itemId,expectedVersion:1,expectedProcessingVersion:1,quantity:"4",reason:"Sintetis rollback setelah audit."};
  const failingPool={getConnection:async()=>{const connection=await pool.getConnection();return new Proxy(connection,{get(target,key){if(key==="execute")return async(sql:string,params:unknown[])=>{if(sql.includes("INSERT INTO `sms_db`.`sm_transaction_outbox`"))throw new Error("SYNTHETIC_REMAINDER_OUTBOX_FAILURE");return target.execute(sql,params);};const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;}});}} as Pool;
  await rejects(new PurchaseService(failingPool,env).execute(t.maker,command),/SYNTHETIC_REMAINDER_OUTBOX_FAILURE/u);
  const [line]=await pool.query<RowDataPacket[]>("SELECT CAST(cancelled_qty AS CHAR) cancelled_qty,processing_version FROM sms_purchase.pur_pr_items WHERE id=?",[itemId]);expect(line[0]).toMatchObject({cancelled_qty:"0.000000",processing_version:1});
  const [operation]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?",[command.businessEventKey]);expect(Number(operation[0].n)).toBe(0);
  const [audit]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_log.log_audit_trails WHERE change_reason='pr.cancel-remainder' AND record_id=?",[itemId]);expect(Number(audit[0].n)).toBe(0);
  expect((await t.service.execute(t.maker,command)).version).toBe(2);
 });
});

actual("PR remainder: an active canonical WOV dependency preserves original demand and rejects cancellation",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const t=await processingFixture(pool,redis),itemId=String(t.items[0].id);
  const input=createVendorRequestSchema.parse({...keys(),carId:t.f.carId,targetDivisionId:t.f.divisionId,prId:t.pr.prId,items:[{masterItemId:t.f.inventory.itemId,itemName:"Synthetic linked vendor work",quantity:1,uom:"pcs"}]});
  const wov=await new MySqlVendorRepository(()=>pool,env).create({actorId:t.maker.employeeId,actorName:t.maker.fullName,divisionName:t.maker.divisionName!,scope:t.maker.scope},input);
  const command={...keys(),type:"request.cancel-remainder" as const,prItemId:itemId,expectedVersion:1,expectedProcessingVersion:1,quantity:"1",reason:"Synthetic dependent work must be resolved first."};
  await rejects(t.service.execute(t.maker,command),/PR_CANCEL_VENDOR_DEPENDENCY/u);
  const [line]=await pool.query<RowDataPacket[]>("SELECT CAST(qty AS CHAR) qty,CAST(cancelled_qty AS CHAR) cancelled_qty,processing_version FROM sms_purchase.pur_pr_items WHERE id=?",[itemId]);
  expect(line[0]).toMatchObject({qty:"10.000000",cancelled_qty:"0.000000",processing_version:1});
  const [canonical]=await pool.query<RowDataPacket[]>("SELECT pr_id,status FROM sms_purchase.vnd_wo_vendor WHERE id=?",[wov.wovId]);
  expect(canonical[0]).toMatchObject({pr_id:t.pr.prId,status:"OPEN"});
  const [operations]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?",[command.businessEventKey]);
  expect(Number(operations[0].n)).toBe(0);
 });
});

actual("PR remainder: replacement returns reopen demand, while credit returns do not double-count item cancellation",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  for(const resolution of ["REPLACE","CREDIT"] as const){
   const t=await processingFixture(pool,redis),itemId=String(t.items[0].id),receipt=await t.receive("6");
   await t.service.execute(t.maker,{...keys(),type:"request.cancel-remainder",prItemId:itemId,expectedVersion:1,expectedProcessingVersion:1,quantity:"4",reason:"Sisa awal tidak diperlukan."});
   await t.service.execute(t.maker,{...keys(),type:"receipt.inspect",grItemId:receipt.grItemId,acceptedQty:"6",rejectedQty:"0",notes:null});
   const [received]=await pool.query<RowDataPacket[]>("SELECT accepted_balance_id FROM sms_purchase.pur_gr_items WHERE id=?",[receipt.grItemId]);
   await t.service.execute(t.maker,{...keys(),type:"return.create",reason:"Retur sintetis memeriksa kebutuhan bersih.",items:[{grItemId:receipt.grItemId,qty:"1",sourceBalanceId:String(received[0].accepted_balance_id),disposition:"ACCEPTED",resolution}]});
   expect((await t.read())?.header.processingStatus).toBe("PARTIAL");
   const cancel={...keys(),type:"request.cancel-remainder" as const,prItemId:itemId,expectedVersion:1,expectedProcessingVersion:2,quantity:"1",reason:"Tidak meminta pengadaan ulang atas barang retur kredit."};
   if(resolution==="REPLACE")await rejects(t.service.execute(t.maker,cancel),/PR_CANCEL_COMMITTED_QUANTITY/u);
   else{await t.service.execute(t.maker,cancel);const detail=await t.read();expect(detail?.header.processingStatus).toBe("CLOSED");expect(detail?.items[0]).toMatchObject({cancelledQuantity:"5.000000",effectiveQuantity:"5.000000",receivedQuantity:"5.000000"});}
  }
 });
});

async function wovPicFixture(pool:Pool,redis:ApprovalRedis){
 const f=await createOperationalFixture(pool,[...permissions,"PURCHASE_WOV_MANAGE"]),service=new PurchaseService(pool,env),maker=f.actors.OP;
 const input=createVendorRequestSchema.parse({...keys(),carId:f.carId,targetDivisionId:f.divisionId,coreId:null,prId:null,vendorId:null,vendorName:null,picVendor:null,itemName:null,quantity:null,uom:null,goodsConditionOut:null,targetDateReturn:null,estimatedCost:null,remarks:null,items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic WOV processing",quantity:1,uom:"pcs",goodsConditionOut:null,estimatedCost:null}]});
 const repo=new MySqlVendorRepository(()=>pool,env),context={actorId:maker.employeeId,actorName:maker.fullName,divisionName:maker.divisionName!,scope:maker.scope};
 const wov=await repo.create(context,input);
 const approve=async()=>{
  const coordinator=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env);
  const run=await coordinator.start({subjectType:"WOV",subjectId:wov.wovId},f.actors.KD);
  await coordinator.decide(run.runKey,f.actors.KP,"APPROVED");await coordinator.decide(run.runKey,f.actors.PM,"APPROVED");
 };
 return{f,service,wov,approve,repo,context,input};
}

actual("WOV recommendation: public create and update need no vendor and preserve canonical detail identity",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const {wov,repo,context,input}=await wovPicFixture(pool,redis);
  const [before]=await pool.query<RowDataPacket[]>("SELECT h.vendor_id,h.vendor_name,i.id FROM sms_purchase.vnd_wo_vendor h JOIN sms_purchase.vnd_wo_vendor_items i ON i.wov_id=h.id WHERE h.id=?",[wov.wovId]);
  expect(before).toHaveLength(1);expect(before[0].vendor_id).toBeNull();expect(before[0].vendor_name).toBe("");
  const changed=createVendorRequestSchema.parse({...input,...keys(),expectedVersion:1,vendorName:undefined,remarks:"Synthetic no-vendor recommendation revised",items:[{...input.items[0],detailId:String(before[0].id)}]});
  const result=await repo.update(wov.wovId,changed,context);expect(result.wovId).toBe(wov.wovId);expect(await repo.update(wov.wovId,changed,context)).toEqual(result);
  const [after]=await pool.query<RowDataPacket[]>("SELECT h.vendor_id,h.vendor_name,h.document_version,h.submitted_by,i.id FROM sms_purchase.vnd_wo_vendor h JOIN sms_purchase.vnd_wo_vendor_items i ON i.wov_id=h.id WHERE h.id=?",[wov.wovId]);
  expect(after).toHaveLength(1);expect(after[0]).toMatchObject({vendor_id:null,vendor_name:"",document_version:2,submitted_by:null,id:String(before[0].id)});
  const [vendorWork]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_assignments WHERE wov_id=?",[wov.wovId]);expect(Number(vendorWork[0].n)).toBe(0);
 });
});

actual("WOV internal PIC: only current accepted-final canonical WOV can be assigned, without granting commercial authority",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const {f,service,wov,approve}=await wovPicFixture(pool,redis),actor=f.actors.KD_PURCHASE;
  const input={...keys(),type:"assignment.set" as const,wovId:wov.wovId,employeeId:actor.employeeId,role:"HUNTER" as const};
  await rejects(service.execute({...actor,permissions:[]},input),/FORBIDDEN/u);
  await rejects(service.execute(actor,input),/PURCHASE_ACCEPTANCE_REQUIRED/u);
  await approve();await rejects(service.execute(actor,input),/PURCHASE_ACCEPTANCE_REQUIRED/u);
  await service.execute(actor,{...keys(),type:"request.accept",subjectType:"WOV",subjectId:wov.wovId,expectedVersion:1});
  const [canonical]=await pool.query<RowDataPacket[]>("SELECT requested_by,submitted_by,purchase_received_by FROM sms_purchase.vnd_wo_vendor WHERE id=?",[wov.wovId]);expect(canonical).toHaveLength(1);expect(canonical[0]).toMatchObject({requested_by:f.actors.OP.employeeId,submitted_by:f.actors.KD.employeeId,purchase_received_by:actor.employeeId});
  await rejects(service.execute(actor,{...input,...keys(),employeeId:f.actors.OP.employeeId}),/PURCHASE_ASSIGNEE_NOT_ELIGIBLE/u);
  const assigned=await service.execute(actor,input);expect(await service.execute(actor,input)).toEqual(assigned);
  const [records]=await pool.query<RowDataPacket[]>("SELECT id,wov_id,employee_id,assigned_by FROM sms_purchase.vnd_wo_vendor_pic_assignments WHERE wov_id=?",[wov.wovId]);
  expect(records).toHaveLength(1);expect(records[0]).toMatchObject({id:assigned.id,wov_id:wov.wovId,employee_id:actor.employeeId,assigned_by:actor.employeeId});
  const [scope]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_employee_responsibilities WHERE employee_id=?",[actor.employeeId]);expect(Number(scope[0].n)).toBe(0);
  const [vendorWork]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_assignments WHERE wov_id=?",[wov.wovId]);expect(Number(vendorWork[0].n)).toBe(0);
  const [approval]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.sm_approval_results WHERE wov_id=? AND subject_type='WOV'",[wov.wovId]);expect(Number(approval[0].n)).toBe(1);
  const detail=await service.detail({section:"assignments",id:assigned.id},actor);expect(detail.header.employee).toBe(actor.fullName);expect(detail.lines.total).toBe(1);
  const wovDetail=await service.detail({section:"wov",id:wov.wovId},actor);expect(wovDetail.header.processingHunter).toBe(actor.fullName);
  const queue=await service.workspace(actor,"wov",{search:actor.fullName,limit:500},"mine");expect(queue.rows.some(row=>row.id===wov.wovId&&row.processingEmployeeId===actor.employeeId)).toBe(true);
  await pool.execute("UPDATE sms_purchase.vnd_wo_vendor SET document_version=document_version+1 WHERE id=?",[wov.wovId]);
  await rejects(service.execute(actor,{...input,...keys()}),/PURCHASE_ACCEPTANCE_REQUIRED/u);
  const [unchanged]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_pic_assignments WHERE wov_id=?",[wov.wovId]);expect(Number(unchanged[0].n)).toBe(1);
 });
});

actual("WOV internal PIC: concurrent reassignment keeps one active employee per role, history and current authority",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const {f,service,wov,approve}=await wovPicFixture(pool,redis),actor=f.actors.KD_PURCHASE,other=f.actors.QA;
  await approve();await service.execute(actor,{...keys(),type:"request.accept",subjectType:"WOV",subjectId:wov.wovId,expectedVersion:1});
  await pool.execute("UPDATE sms_db.sm_employee SET division_id=? WHERE employee_id=?",[actor.divisionId,other.employeeId]);
  const results=await Promise.all([actor.employeeId,other.employeeId].map(employeeId=>service.execute(actor,{...keys(),type:"assignment.set",wovId:wov.wovId,employeeId,role:"HUNTER"})));
  expect(results).toHaveLength(2);
  const [history]=await pool.query<RowDataPacket[]>("SELECT id,employee_id,ended_at FROM sms_purchase.vnd_wo_vendor_pic_assignments WHERE wov_id=? AND assignment_role='HUNTER'",[wov.wovId]);
  expect(history).toHaveLength(2);expect(history.filter(row=>row.ended_at===null)).toHaveLength(1);
  const admin=await service.execute(actor,{...keys(),type:"assignment.set",wovId:wov.wovId,employeeId:actor.employeeId,role:"ADMIN"});
  const [active]=await pool.query<RowDataPacket[]>("SELECT assignment_role FROM sms_purchase.vnd_wo_vendor_pic_assignments WHERE wov_id=? AND ended_at IS NULL",[wov.wovId]);expect(active).toHaveLength(2);
  const detail=await service.detail({section:"assignments",id:admin.id},actor);expect(detail.lines.total).toBe(3);
  const [header]=await pool.query<RowDataPacket[]>("SELECT wov_number FROM sms_purchase.vnd_wo_vendor WHERE id=?",[wov.wovId]);
  const queue=await service.workspace(actor,"assignments",{search:String(header[0].wov_number),limit:100});expect(queue.rows).toHaveLength(3);expect(queue.rows.every(row=>row.subjectType==="WOV"&&row.subjectId===wov.wovId)).toBe(true);
  const mine=await service.workspace(actor,"assignments",{search:String(header[0].wov_number),limit:100},"mine");expect(mine.rows.every(row=>row.employeeId===actor.employeeId&&row.status==="ACTIVE")).toBe(true);expect(mine.rows.some(row=>row.id===admin.id)).toBe(true);
  await pool.execute("UPDATE sms_db.sm_employee SET is_active=0 WHERE employee_id=?",[other.employeeId]);
  await rejects(service.execute(actor,{...keys(),type:"assignment.set",wovId:wov.wovId,employeeId:other.employeeId,role:"ADMIN"}),/EMPLOYEE_NOT_FOUND/u);
  await pool.execute("UPDATE sms_db.sm_employee SET is_active=0 WHERE employee_id=?",[actor.employeeId]);
  await rejects(service.execute(actor,{...keys(),type:"assignment.set",wovId:wov.wovId,employeeId:other.employeeId,role:"ADMIN"}),/APPROVAL_ACTOR_REVOKED/u);
  const [preserved]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_pic_assignments WHERE wov_id=? AND ended_at IS NULL",[wov.wovId]);expect(Number(preserved[0].n)).toBe(2);
 });
});

actual("PUR04/PUR05: official price-check closes with its actual quotation without creating PO or inventory",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createOperationalFixture(pool,permissions),service=new PurchaseService(pool,env),maker=f.actors.KD;
  const pr=await new MySqlPrRepository(()=>pool,env).create({actorId:maker.employeeId,actorName:maker.fullName,divisionName:maker.divisionName!,scope:maker.scope},{...keys(),carId:f.carId,targetDivisionId:f.divisionId,panelId:null,divisionName:maker.divisionName,targetDate:null,priority:"NORMAL",notes:null,items:[{intent:"PRICE_CHECK",masterItemId:f.inventory.itemId,itemName:"Synthetic price-check",qty:2,uom:"pcs",originType:null,description:null,estimatedPrice:null,photoUrl:null}]});
  const approvals=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env);
  const run=await approvals.start({subjectType:"PR",subjectId:pr.prId},maker);await approvals.decide(run.runKey,f.actors.KP,"APPROVED");await approvals.decide(run.runKey,f.actors.PM,"APPROVED");
  await service.execute(f.actors.KD_PURCHASE,{...keys(),type:"request.accept",subjectType:"PR",subjectId:pr.prId,expectedVersion:1});
  const [items]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?",[pr.prId]);const itemId=String(items[0].id);
  const close={...keys(),type:"request.complete-price-check" as const,prItemId:itemId,expectedVersion:1,notes:"Harga diperoleh; pemohon tidak melanjutkan pembelian."};
  await rejects(service.execute(maker,close),/PR_PRICE_CHECK_RESULT_REQUIRED/u);
  const vendor=await service.execute(maker,{...keys(),type:"vendor.save",code:`SYN-${randomUUID()}`,name:"Synthetic quotation vendor",active:true});
  const quoteInput={...keys(),type:"quotation.record" as const,vendorId:vendor.id,quotationNumber:`Q-${randomUUID()}`,quotedDate:"2026-11-30",validUntil:"2026-12-30",currency:"IDR",documentUrl:null};
  await rejects(service.execute(maker,{...quoteInput,quotedDate:"2026-02-30"}),/QUOTATION_DATE_INVALID/u);
  const quotation=await service.execute(maker,quoteInput);expect(await service.execute(maker,quoteInput)).toEqual(quotation);
  await rejects(service.execute(maker,{...keys(),type:"sourcing.record",prItemId:itemId,vendorId:vendor.id,itemId:f.inventory.itemId,qty:"2",unitPrice:"1.234567",currency:"USD",notes:null,quotationId:quotation.id}),/QUOTATION_OFFER_MISMATCH/u);
  await service.execute(maker,{...keys(),type:"sourcing.record",prItemId:itemId,vendorId:vendor.id,itemId:f.inventory.itemId,qty:"2",unitPrice:"1.234567",currency:"IDR",notes:"Penawaran resmi sintetis",quotationId:quotation.id,availability:"PREORDER",leadTimeDays:7});
  const result=await service.execute(maker,close);expect(result.status).toBe("COMPLETED");expect(await service.execute(maker,close)).toEqual(result);
  const [completed]=await pool.query<RowDataPacket[]>("SELECT processing_result,completed_by FROM sms_purchase.pur_pr_items WHERE id=?",[itemId]);expect(completed[0].completed_by).toBe(maker.employeeId);expect(completed[0].processing_result).toBe(close.notes);
  await rejects(service.execute(maker,{...keys(),type:"order.create",vendorId:vendor.id,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"2",unitPrice:"1",uom:"pcs",allocations:[{prItemId:itemId,qty:"2"}]}]}),/PR_CLOSED/u);
  const [orders]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_po_header WHERE vendor_id=?",[vendor.id]);expect(Number(orders[0].n)).toBe(0);
 });
});

actual("TX23: assignment requires current Purchasing division and applicable permission, without responsibility ACL",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createOperationalFixture(pool,permissions),service=new PurchaseService(pool,env),maker=f.actors.KD;
  const pr=await f.create(maker),approvals=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env),run=await approvals.start({subjectType:"PR",subjectId:pr.prId},maker);
  await approvals.decide(run.runKey,f.actors.KP,"APPROVED");await approvals.decide(run.runKey,f.actors.PM,"APPROVED");await service.execute(f.actors.KD_PURCHASE,{...keys(),type:"request.accept",subjectType:"PR",subjectId:pr.prId,expectedVersion:1});
  const [items]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?",[pr.prId]);
  const input={...keys(),type:"assignment.set" as const,prItemId:String(items[0].id),employeeId:f.actors.QA.employeeId,role:"HUNTER" as const};
  await rejects(service.execute(maker,input),/PURCHASE_ASSIGNEE_NOT_ELIGIBLE/u);
  await pool.execute("UPDATE sms_db.sm_employee SET division_id=? WHERE employee_id=?",[f.actors.KD_PURCHASE.divisionId,f.actors.QA.employeeId]);
  const result=await service.execute(maker,input);expect(result.status).toBe("ASSIGNED");
  await pool.execute("UPDATE sms_db.sm_employee SET is_active=0 WHERE employee_id=?",[f.actors.QA.employeeId]);
  await rejects(service.execute(maker,{...input,...keys()}),/EMPLOYEE_NOT_FOUND/u);
  const [assignments]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_pr_assignments WHERE pr_item_id=? AND ended_at IS NULL",[input.prItemId]);expect(Number(assignments[0].n)).toBe(1);
 });
});

actual("GR03: a partial receipt requires actual discrepancy notes and retries create one receipt",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createOperationalFixture(pool,[...permissions,"WAREHOUSE_VIEW","INVENTORY_POST","QC_SUBMIT","PURCHASE_RETURN"]),service=new PurchaseService(pool,env),maker=f.actors.KD,checker=f.actors.QA;
  const vendor=await service.execute(maker,{...keys(),type:"vendor.save",code:`SYN-${randomUUID()}`,name:"Synthetic discrepancy vendor",active:true});
  const order=await service.execute(maker,{...keys(),type:"order.create",vendorId:vendor.id,currency:"IDR",method:"EMERGENCY",items:[{itemId:f.inventory.itemId,qty:"10",unitPrice:"1",uom:"pcs",allocations:[]}]});
  const adapters=createPurchaseApprovalAdapters(env),policy={version:"synthetic-discrepancy-v1",makerChecker:true,stages:[{code:"SYNTHETIC_CHECK",permission:"SYNTHETIC_CHECK",employeeIds:[checker.employeeId],roleIds:[],requiredCount:1}]};adapters.PO_REVISION!.policy=async()=>({...policy,hash:documentHash(policy)});
  const [po]=await pool.query<RowDataPacket[]>("SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]);const approvals=new ApprovalCoordinator(adapters,pool,async()=>redis,env),run=await approvals.start({subjectType:"PO_REVISION",subjectId:String(po[0].pending_revision_id)},maker),approval=await approvals.decide(run.runKey,checker,"APPROVED");
  await service.execute(maker,{...keys(),type:"order.release",poId:order.id,expectedVersion:1,approvalResultId:approval.resultId!});await service.execute(maker,{...keys(),type:"order.purchase",poId:order.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
  const [lines]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[order.id]);
  const input={...keys(),type:"receipt.create" as const,poId:order.id,items:[{poItemId:String(lines[0].id),qty:"6",locationId:f.inventory.first.locationId,ownerPartyId:f.inventory.ownerPartyId,conditionCode:"GOOD"}]};
  await rejects(service.execute(maker,input),/GR_DISCREPANCY_NOTES_REQUIRED/u);
  const [empty]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_gr_header WHERE po_id=?",[order.id]);expect(Number(empty[0].n)).toBe(0);
  const annotated={...input,items:[{...input.items[0],discrepancyNotes:"Empat unit akan dikirim pada pengiriman berikutnya."}]};const result=await service.execute(maker,annotated);expect(await service.execute(maker,annotated)).toEqual(result);
  const [received]=await pool.query<RowDataPacket[]>("SELECT received_qty,discrepancy_notes FROM sms_purchase.pur_gr_items WHERE gr_id=?",[result.id]);expect(received.length).toBe(1);expect(received[0].received_qty).toBe("6.000000");expect(received[0].discrepancy_notes).toBe(annotated.items[0].discrepancyNotes);
  const inventory=new DefaultInventoryService(pool,env),marker=`Synthetic inbound ${randomUUID()}`;
  const [policyWarehouse]=await pool.execute("INSERT INTO sms_warehouse.wh_warehouses(code,name,type,is_active) VALUES (?,?,'STOCK',1)",[`SYN-${randomUUID().slice(0,20)}`,marker]);
  await pool.execute("UPDATE sms_warehouse.wh_storage_locations SET warehouse_id=? WHERE id=?",[(policyWarehouse as {insertId:number}).insertId,f.inventory.first.locationId]);
  await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_name=? WHERE id=?",[marker,f.inventory.itemId]);
  await inventory.execute({...keys(),action:"REPLENISHMENT_POLICY",itemId:f.inventory.itemId,locationId:f.inventory.first.locationId,minimumQuantity:"12",targetQuantity:"20"},maker);
  const read=async()=> (await inventory.read("replenishment",maker,false,{search:marker,limit:1})).rows[0];
  expect(await read()).toMatchObject({availableQuantity:"10.000000",unallocatedInboundQuantity:"4.000000",replenishmentQuantity:"10.000000"});
  const [gr]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?",[result.id]);
  await service.execute(checker,{...keys(),type:"receipt.inspect",grItemId:String(gr[0].id),acceptedQty:"0",rejectedQty:"6",notes:"Synthetic replacement inbound"});
  const [rejected]=await pool.query<RowDataPacket[]>("SELECT rejected_balance_id FROM sms_purchase.pur_gr_items WHERE id=?",[gr[0].id]);
  await service.execute(maker,{...keys(),type:"return.create",reason:"Synthetic replacement order remains incoming",items:[{grItemId:String(gr[0].id),sourceBalanceId:String(rejected[0].rejected_balance_id),qty:"2",disposition:"REJECTED",resolution:"REPLACE"}]});
  expect((await read()).unallocatedInboundQuantity).toBe("6.000000");
  const draft=await service.execute(maker,{...keys(),type:"order.create",vendorId:vendor.id,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"100",unitPrice:"1",uom:"pcs",allocations:[]}]});
  expect(draft.status).toBe("DRAFT");expect((await read()).unallocatedInboundQuantity).toBe("6.000000");
  for(let n=0;n<2;n++){
   const large=await service.execute(maker,{...keys(),type:"order.create",vendorId:vendor.id,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"600000000000",unitPrice:"1",uom:"pcs",allocations:[]}]});
   const [pending]=await pool.query<RowDataPacket[]>("SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[large.id]);
   const largeRun=await approvals.start({subjectType:"PO_REVISION",subjectId:String(pending[0].pending_revision_id)},maker),approved=await approvals.decide(largeRun.runKey,checker,"APPROVED");
   await service.execute(maker,{...keys(),type:"order.number",poId:large.id,poNumber:`SYN-LARGE-${large.id}`});
   await service.execute(maker,{...keys(),type:"order.release",poId:large.id,expectedVersion:1,approvalResultId:approved.resultId!});
   await service.execute(maker,{...keys(),type:"order.purchase",poId:large.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
  }
  expect((await read()).unallocatedInboundQuantity).toBe("1200000000006.000000");
 });
});


actual("LOG01: carrier master is authorized, replayable, unique and atomic with audit/outbox",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,permissions),service=new PurchaseService(pool,env),actor=f.actors.KD;
  const command={...keys(),type:"carrier.save" as const,code:`SYN-CARRIER-${randomUUID()}`,name:"Synthetic registered carrier",active:true,trackingUrl:"https://carrier.example.invalid/track"};
  const saved=await Promise.all([service.execute(actor,command),service.execute(actor,command)]);expect(saved[0]).toEqual(saved[1]);
  const read=async()=>(await pool.query<RowDataPacket[]>("SELECT * FROM sms_purchase.pur_carriers WHERE id=?",[saved[0].id]))[0][0];
  expect(await read()).toMatchObject({code:command.code,name:command.name,is_active:1,tracking_url:command.trackingUrl});
  await rejects(service.execute(actor,{...command,...keys()}),/CARRIER_CODE_EXISTS/u);
  await rejects(service.execute({...actor,permissions:[]},{...command,...keys(),code:`DENIED-${randomUUID()}`}),/FORBIDDEN/u);
  await expect(pool.execute("INSERT INTO sms_purchase.pur_carriers(code,name,is_active) VALUES (?,'Synthetic invalid flag',2)",[`FLAG-${randomUUID()}`])).rejects.toMatchObject({code:"ER_CHECK_CONSTRAINT_VIOLATED"});
  const failing={getConnection:async()=>{const connection=await pool.getConnection();return new Proxy(connection,{get(target,key){if(key==="execute")return async(sql:string,params:unknown[])=>{if(sql.includes("sm_transaction_outbox"))throw new Error("SYNTHETIC_CARRIER_OUTBOX_FAILURE");return target.execute(sql,params);};const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;}});}} as Pool;
  const rolledBack={...command,...keys(),code:`ROLLBACK-${randomUUID()}`};
  await rejects(new PurchaseService(failing,env).execute(actor,rolledBack),/SYNTHETIC_CARRIER_OUTBOX_FAILURE/u);
  expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_carriers WHERE code=?",[rolledBack.code]))[0][0].n)).toBe(0);
  expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE operation_key=?",[rolledBack.operationKey]))[0][0].n)).toBe(0);
  expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='purchase.carrier.save' AND aggregate_reference=?",[saved[0].id]))[0][0].n)).toBe(1);
  await pool.execute("DELETE rp FROM sms_db.sys_role_permissions rp JOIN sms_db.sys_permissions p ON p.id=rp.permission_id WHERE rp.role_id=? AND p.permission_code='PURCHASE_ORDER'",[actor.roleId]);
  const before=await read();await rejects(service.execute(actor,{...command,...keys(),id:saved[0].id,name:"Must not overwrite"}),/FORBIDDEN/u);expect(await read()).toEqual(before);
 });
});

actual("LOG01/LOG02: shipment freezes carrier and ETD/ETA separately from actual events while preserving legacy requests",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const t=await processingFixture(pool,redis),po=await t.order("10");
  const [headers]=await pool.query<RowDataPacket[]>("SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[po.id]);
  const run=await t.approvals.start({subjectType:"PO_REVISION",subjectId:String(headers[0].pending_revision_id)},t.maker),approved=await t.approvals.decide(run.runKey,t.f.actors.QA,"APPROVED");
  await t.service.execute(t.maker,{...keys(),type:"order.number",poId:po.id,poNumber:`SYN-CARRIER-${po.id}`});
  await t.service.execute(t.maker,{...keys(),type:"order.release",poId:po.id,expectedVersion:1,approvalResultId:approved.resultId!});
  await t.service.execute(t.maker,{...keys(),type:"order.purchase",poId:po.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
  const [lines]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[po.id]),poItemId=String(lines[0].id);
  const profile={type:"carrier.save" as const,code:`SHIP-${randomUUID()}`,name:"Synthetic original carrier",active:true,trackingUrl:"https://carrier.example.invalid/track"};
  const carrier=await t.service.execute(t.maker,{...keys(),...profile});
  const command={...keys(),type:"shipment.create" as const,carrierId:carrier.id,carrierName:"Forged carrier name",trackingNumber:`SYN-TRACK-${randomUUID()}`,estimatedDeparture:"2099-12-10",estimatedArrival:"2099-12-15",items:[{poItemId,qty:"2"}]};
  const before=Date.now();
  const shipment=await t.service.execute(t.maker,command);expect(await t.service.execute(t.maker,command)).toEqual(shipment);
  const detail=await t.service.detail({section:"shipments",id:shipment.id},t.maker);
  expect(detail.header).toMatchObject({carrierName:profile.name,trackingUrl:profile.trackingUrl});
  const calendar=(value:unknown)=>new Date(value as string).toISOString().slice(0,10);
  expect(calendar(detail.header.estimatedDeparture)).toBe(command.estimatedDeparture);expect(calendar(detail.header.estimatedArrival)).toBe(command.estimatedArrival);
  const workspace=await t.service.workspace(t.maker,"shipments",{search:command.trackingNumber});
  expect(calendar(workspace.rows[0].estimatedDeparture)).toBe(command.estimatedDeparture);expect(calendar(workspace.rows[0].estimatedArrival)).toBe(command.estimatedArrival);
  const [events]=await pool.query<RowDataPacket[]>("SELECT status,occurred_at FROM sms_purchase.pur_shipment_events WHERE shipment_id=?",[shipment.id]);
  expect(events).toHaveLength(1);expect(events[0].status).toBe("IN_TRANSIT");
  expect(new Date(events[0].occurred_at).getTime()).toBeGreaterThanOrEqual(before-1000);expect(new Date(events[0].occurred_at).getTime()).toBeLessThanOrEqual(Date.now()+1000);
  for(const estimatedDeparture of ["2099-12-16","2026-02-30","10-12-2099"]){
   const invalid={...command,...keys(),trackingNumber:`INVALID-${randomUUID()}`,estimatedDeparture};
   await rejects(t.service.execute(t.maker,invalid));
   expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE operation_key=?",[invalid.operationKey]))[0][0].n)).toBe(0);
  }
  await t.service.execute(t.maker,{...keys(),...profile,id:carrier.id,name:"Synthetic renamed inactive carrier",active:false});
  expect((await t.service.detail({section:"shipments",id:shipment.id},t.maker)).header.carrierName).toBe(profile.name);
  await rejects(t.service.execute(t.maker,{...command,...keys(),trackingNumber:"SYN-INACTIVE"}),/CARRIER_NOT_ACTIVE/u);
  const manual=await t.service.execute(t.maker,{...keys(),type:"shipment.create",carrierName:"Synthetic legacy manual carrier",trackingNumber:`LEGACY-${randomUUID()}`,estimatedArrival:null,items:[{poItemId,qty:"2"}]});
  expect((await t.service.detail({section:"shipments",id:manual.id},t.maker)).header).toMatchObject({estimatedDeparture:null,estimatedArrival:null});
  const [stored]=await pool.query<RowDataPacket[]>("SELECT carrier_id,carrier_name FROM sms_purchase.pur_shipments WHERE id IN (?,?) ORDER BY id",[shipment.id,manual.id]);
  expect(stored.find(row=>row.carrier_id===null)?.carrier_name).toBe("Synthetic legacy manual carrier");
  for(const tracking of [{},{trackingNumber:null},{trackingNumber:(`SYN-LONG-${randomUUID()}-`+"T".repeat(150)).slice(0,150)}]){
   const optionalCommand={...keys(),type:"shipment.create" as const,carrierName:"Synthetic carrier without mandatory resi",...tracking,items:[{poItemId,qty:"1"}]};
   const optional=await t.service.execute(t.maker,optionalCommand);
   expect(await t.service.execute(t.maker,optionalCommand)).toEqual(optional);
   const optionalDetail=await t.service.detail({section:"shipments",id:optional.id},t.maker);
   expect(optionalDetail.header.trackingNumber).toBe(tracking.trackingNumber??null);
   const label=tracking.trackingNumber??optional.id;
   const list=await t.service.workspace(t.maker,"shipments",{search:label});
   expect(list.rows.find(row=>row.id===optional.id)?.number).toBe(label);
   const picker=await t.service.references({reference:"shipments",search:label},t.maker);
   expect(picker.rows.find(row=>row.id===optional.id)?.label).toBe(label);
   const itemPicker=await t.service.references({reference:"shipmentItems",search:label},t.maker);
   expect(itemPicker.rows.find(row=>row.shipmentId===optional.id)?.label).toContain(label+" / ");
   expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_shipment_events WHERE shipment_id=?",[optional.id]))[0][0].n)).toBe(1);
  }
  const tooLong={...keys(),type:"shipment.create" as const,carrierName:"Synthetic carrier",trackingNumber:"T".repeat(151),items:[{poItemId,qty:"1"}]};
  await rejects(t.service.execute(t.maker,tooLong));
  expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE operation_key=?",[tooLong.operationKey]))[0][0].n)).toBe(0);
  const reference=await t.service.references({reference:"carriers",search:profile.code},t.maker);expect(reference.rows).toHaveLength(1);expect(reference.rows[0]).toMatchObject({id:carrier.id,name:"Synthetic renamed inactive carrier",active:0});
  await expect(pool.execute("DELETE FROM sms_purchase.pur_carriers WHERE id=?",[carrier.id])).rejects.toMatchObject({code:"ER_ROW_IS_REFERENCED_2"});
 });
});
