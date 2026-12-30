import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { MySqlPrRepository } from "@/repositories/pr/pr.repo";
import { MySqlVendorRepository } from "@/repositories/vendor/vendor.repo";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { createPurchaseApprovalAdapters } from "@/services/purchase/purchase-approval";
import { ApprovalCoordinator, type ApprovalRedis, type ApprovalSubjectType } from "@/services/approval/approval.service";
import { documentHash } from "@/services/transactions/business-transaction";
import { getAvailability } from "@/services/inventory/inventory-engine";
import { withVerifiedServices } from "../../../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../../../tools/acceptance/operational-fixture";
import { createInventoryFixture } from "../../../../../../tools/acceptance/inventory-fixture";
import { commandIdentity, createWarehouseFixture } from "../../../../../../tools/acceptance/warehouse-fixture";
import { syntheticFixture } from "../../../../../../tools/local/synthetic";

const localTest=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
async function rows(pool:Pool,sql:string,values:unknown[]=[]){return(await pool.query<RowDataPacket[]>(sql,values))[0];}
async function purchaseFixture(pool:Pool,redis:ApprovalRedis){

  const permissions=["PURCHASE_ACCEPT","PURCHASE_VIEW","PURCHASE_ASSIGN","PURCHASE_SOURCE","PURCHASE_ORDER","PURCHASE_RECEIVE","PURCHASE_HANDOVER","PURCHASE_RETURN","PURCHASE_VENDOR_MANAGE","PURCHASE_WOV_MANAGE","QC_SUBMIT","SYNTHETIC_CHECK"];
  const operational=await createOperationalFixture(pool,permissions),{actors,inventory}=operational;
  const maker=actors.KD!,checker=actors.QA!;
  const service=new PurchaseService(pool,env);
  const vendor=await service.execute(maker,{...commandIdentity(),type:"vendor.save",code:`QA-${randomUUID()}`,name:"Synthetic flow vendor",active:true});
  const adapters=createPurchaseApprovalAdapters(env);
  for(const subjectType of ["PO_REVISION","WOV_ASSIGNMENT"] as const) adapters[subjectType]!.policy=async()=>{
    const base={version:"synthetic-domain-flow-v1",makerChecker:true,stages:[{code:"SYNTHETIC_CHECK",permission:"SYNTHETIC_CHECK",roleIds:[],employeeIds:[checker.employeeId],requiredCount:1}]};
    return {...base,hash:documentHash(base)};
  };
  const approvals=new ApprovalCoordinator(adapters,pool,async()=>redis,env);
  const approve=async(subjectType:ApprovalSubjectType,subjectId:string)=>{
    const run=await approvals.start({subjectType,subjectId},maker);
    if(subjectType==="PR"||subjectType==="WOV"){
      let result=await approvals.decide(run.runKey,actors.KP!,"APPROVED");
      if(result.status!=="TERMINAL")result=await approvals.decide(run.runKey,actors.PM!,"APPROVED");
      await service.execute(actors.KD_PURCHASE!,{...commandIdentity(),type:"request.accept",subjectType,subjectId,expectedVersion:1});
      return result;
    }
    return approvals.decide(run.runKey,checker,"APPROVED");
  };
  return{maker,checker,inventory,service,vendorId:vendor.id,approve,carId:operational.carId,divisionId:operational.divisionId,purchaseProcessor:actors.KD_PURCHASE!};
}

localTest("APP-01/APP-07: canonical PR allocation, partial GR, QC, handover and replacement return reconcile",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await purchaseFixture(pool,redis),repo=new MySqlPrRepository(()=>pool,env);
    const request={...commandIdentity(),carId:f.carId,targetDivisionId:f.divisionId,panelId:null,divisionName:"SYNTHETIC",targetDate:null,priority:"NORMAL",notes:null,items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic flow item",description:null,originType:null,qty:10,uom:"pcs",estimatedPrice:100,photoUrl:null}]};
    const context={actorId:f.maker.employeeId,actorName:f.maker.fullName,divisionName:"SYNTHETIC",scope:f.maker.scope};
    const pr=await repo.create(context,request);
    expect((await repo.create(context,request)).prId).toBe(pr.prId);
    const prItem=(await rows(pool,"SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?",[pr.prId]))[0];
    await f.approve("PR",pr.prId);
    const order=await f.service.execute(f.maker,{...commandIdentity(),type:"order.create",vendorId:f.vendorId,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"10",unitPrice:"100",uom:"pcs",allocations:[{prItemId:String(prItem.id),qty:"10"}]}]});
    const orderRow=(await rows(pool,"SELECT * FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0];
    const approval=await f.approve("PO_REVISION",String(orderRow.pending_revision_id));
    await f.service.execute(f.maker,{...commandIdentity(),type:"order.number",poId:order.id,poNumber:`QA-PO-${order.id}`});
    await f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:1,approvalResultId:approval.resultId!});
    await f.service.execute(f.maker,{...commandIdentity(),type:"order.purchase",poId:order.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
    const poItem=(await rows(pool,"SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[order.id]))[0];
    const receiptCommand={...commandIdentity(),type:"receipt.create" as const,poId:order.id,items:[{poItemId:String(poItem.id),qty:"8",discrepancyNotes:"Synthetic partial delivery: two units follow in next shipment",locationId:f.inventory.first.locationId,ownerPartyId:f.inventory.ownerPartyId,custodianPartyId:null,conditionCode:"GOOD"}]};
    const receipt=await f.service.execute(f.maker,receiptCommand);
    expect((await f.service.execute(f.maker,receiptCommand)).id).toBe(receipt.id);
    expect((await f.service.execute(f.maker,{...receiptCommand,operationKey:`retry:${randomUUID()}`})).id).toBe(receipt.id);
    expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_gr_header WHERE id=?",[receipt.id]))[0].n)).toBe(1);
    const item=(await rows(pool,"SELECT * FROM sms_purchase.pur_gr_items WHERE gr_id=?",[receipt.id]))[0];
    await f.service.execute(f.checker,{...commandIdentity(),type:"receipt.inspect",grItemId:String(item.id),acceptedQty:"7",rejectedQty:"1",notes:null});
    const qcResult=(await rows(pool,"SELECT rejected_balance_id FROM sms_purchase.pur_gr_items WHERE id=?",[item.id]))[0];
    const qcConnection=await pool.getConnection();try{expect((await getAvailability(qcConnection,[String(qcResult.rejected_balance_id)]))[0].free_qty).toBe("0.000000");}finally{qcConnection.release();}
    const recipientParty=randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic recipient',1)",[recipientParty,f.maker.employeeId]);
    await f.service.execute(f.maker,{...commandIdentity(),type:"handover.create",recipientEmployeeId:f.maker.employeeId,items:[{grItemId:String(item.id),qty:"5",locationId:f.inventory.second.locationId,custodianPartyId:recipientParty}]});
    const disposition=(await rows(pool,"SELECT * FROM sms_purchase.pur_gr_items WHERE id=?",[item.id]))[0];
    expect(String(disposition.accepted_qty)).toBe("7.000000");expect(String(disposition.rejected_qty)).toBe("1.000000");expect(String(disposition.handed_qty)).toBe("5.000000");
    await f.service.execute(f.maker,{...commandIdentity(),type:"return.create",reason:"Synthetic rejected replacement",items:[{grItemId:String(item.id),qty:"1",sourceBalanceId:String(disposition.rejected_balance_id),disposition:"REJECTED",resolution:"REPLACE"}]});
    const allocations=await rows(pool,"SELECT qty,returned_qty,handed_qty FROM sms_purchase.pur_gr_allocations WHERE gr_item_id=?",[item.id]);
    expect(allocations.map(a=>String(a.qty))).toEqual(["8.000000"]);
    expect(String(allocations[0].returned_qty)).toBe("1.000000");expect(String(allocations[0].handed_qty)).toBe("5.000000");
    await rejects(()=>f.service.execute({...f.maker,permissions:[]},{...commandIdentity(),type:"receipt.create",poId:order.id,items:receiptCommand.items}),/FORBIDDEN/u);
    const work=await f.service.workspace(f.maker,"requests");
    const receiptDetail=await f.service.detail({section:"receiving",id:receipt.id},f.maker);
    expect(receiptDetail.lines.total).toBe(1);expect(receiptDetail.lines.rows[0]).toMatchObject({receivedQty:"8.000000",acceptedQty:"7.000000",rejectedQty:"1.000000",handedQty:"5.000000",rejectedReturnedQty:"1.000000"});
    const [handoverId]=await rows(pool,"SELECT handover_id id FROM sms_purchase.pur_handover_items WHERE gr_item_id=?",[item.id]);
    const [returnId]=await rows(pool,"SELECT return_id id FROM sms_purchase.pur_return_items WHERE gr_item_id=?",[item.id]);
    expect((await f.service.detail({section:"handovers",id:handoverId.id},f.maker)).lines.rows[0].qty).toBe("5.000000");
    expect((await f.service.detail({section:"returns",id:returnId.id},f.maker)).lines.rows[0]).toMatchObject({qty:"1.000000",resolution:"REPLACE"});
    expect(work.rows.filter(row=>row.id===String(prItem.id)).length).toBe(1);
    expect(Number((await rows(pool,"SELECT COUNT(*) total FROM sms_db.sm_qc_inspections WHERE gr_item_id=? AND core_id IS NULL",[item.id]))[0].total)).toBe(1);
  });
});

localTest("APP-04: canonical WOV assignments preserve two rework cycles and typed QC",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await purchaseFixture(pool,redis),repo=new MySqlVendorRepository(()=>pool,env);
    const input={...commandIdentity(),carId:f.carId,targetDivisionId:f.divisionId,coreId:null,prId:null,vendorId:f.vendorId,vendorName:"Synthetic flow vendor",picVendor:null,itemName:null,quantity:null,uom:null,goodsConditionOut:null,targetDateReturn:null,estimatedCost:null,remarks:null,items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic WOV item",quantity:3,uom:"pcs",goodsConditionOut:null,estimatedCost:null}]};
    const wov=await repo.create({actorId:f.maker.employeeId,actorName:f.maker.fullName,divisionName:"SYNTHETIC",scope:f.maker.scope},input);
    await f.approve("WOV",wov.wovId);
    await f.service.execute(f.maker,{...commandIdentity(),type:"assignment.set",wovId:wov.wovId,employeeId:f.purchaseProcessor.employeeId,role:"HUNTER"});
    const item=(await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?",[wov.wovId]))[0];
    const assigned=await f.service.execute(f.maker,{...commandIdentity(),type:"wov.assign",wovId:wov.wovId,vendorId:f.vendorId,targetAt:new Date(Date.now()+86_400_000).toISOString(),items:[{wovItemId:String(item.id),qty:"3"}]});
    const approval=await f.approve("WOV_ASSIGNMENT",assigned.id);
    await f.service.execute(f.maker,{...commandIdentity(),type:"wov.release",assignmentId:assigned.id,expectedVersion:1,approvalResultId:approval.resultId!});
    const assignmentItem=(await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_assignment_items WHERE assignment_id=?",[assigned.id]))[0];
    let previous:string|null=null;
    for(const [index,quantity] of ["3","2","1"].entries()){
      const cycle=await f.service.execute(f.maker,{...commandIdentity(),type:"wov.cycle",assignmentId:assigned.id,cycleType:index===0?"INITIAL":"REWORK",items:[{assignmentItemId:String(assignmentItem.id),qty:quantity,rejectedCycleItemId:previous}]});
      const cycleItem=(await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_cycle_items WHERE cycle_id=?",[cycle.id]))[0];previous=String(cycleItem.id);
      await f.service.execute(f.checker,{...commandIdentity(),type:"wov.inspect",cycleItemId:previous,acceptedQty:"1",rejectedQty:String(2-index),notes:null});
    }
    const completed=(await rows(pool,"SELECT status FROM sms_purchase.vnd_wo_vendor_assignments WHERE id=?",[assigned.id]))[0];
    expect(completed.status).toBe("COMPLETED");
    const detail=await f.service.detail({section:"wov",id:wov.wovId},f.maker);expect(detail.lines.rows[0].acceptedQty).toBe("3.000000");expect(detail.history.rows[0].assignmentId).toBe(assigned.id);
    const current=(await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_pic_assignments WHERE wov_id=? AND ended_at IS NULL",[wov.wovId]))[0];expect(Number(current.n)).toBe(0);
    expect(Number((await rows(pool,"SELECT COUNT(*) total FROM sms_purchase.vnd_wo_vendor_rework_refs WHERE resolving_cycle_item_id IN (SELECT i.id FROM sms_purchase.vnd_wo_vendor_cycle_items i JOIN sms_purchase.vnd_wo_vendor_cycles c ON c.id=i.cycle_id WHERE c.assignment_id=?)",[assigned.id]))[0].total)).toBe(2);
  });
});

localTest("APP-08: pooled loan attribution excludes outstanding stock and releases only partial returns",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("6","LOAN");await f.approve(request.id);
    const borrowerParty=randomUUID();await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic borrower',1)",[borrowerParty,f.maker.employeeId]);
    const loan=await f.service.execute({...commandIdentity(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,quantity:"6",sourceBalanceId:f.inventory.firstBalanceId,destination:{...f.inventory.second,custodianPartyId:borrowerParty}},f.checker);
    const balances=await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND custodian_party_id=?",[f.inventory.itemId,borrowerParty]);
    const borrowed=String(balances[0].id),connection=await pool.getConnection();
    try{expect((await getAvailability(connection,[borrowed]))[0].free_qty).toBe("0.000000");}finally{connection.release();}
    await f.service.execute({...commandIdentity(),action:"RETURN_LOAN",loanId:loan.id,sourceBalanceId:borrowed,quantity:"2",destination:f.inventory.first},f.checker);
    const after=await pool.getConnection();
    try{const values=await getAvailability(after,[borrowed,f.inventory.firstBalanceId]);expect(values.find(row=>row.id===borrowed)!.free_qty).toBe("0.000000");expect(values.find(row=>row.id===f.inventory.firstBalanceId)!.free_qty).toBe("6.000000");}finally{after.release();}
    await rejects(()=>f.service.execute({...commandIdentity(),action:"RETURN_LOAN",loanId:loan.id,sourceBalanceId:borrowed,quantity:"5",destination:f.inventory.first},f.checker),/INVENTORY_RETURN_EXCEEDED/u);
  });
});


localTest("TC-20: simultaneous Hunter assignments retain history with one active employee per role",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await purchaseFixture(pool,redis),repo=new MySqlPrRepository(()=>pool,env);
  const pr=await repo.create({actorId:f.maker.employeeId,actorName:f.maker.fullName,divisionName:"SYNTHETIC",scope:f.maker.scope},{...commandIdentity(),carId:f.carId,targetDivisionId:f.divisionId,panelId:null,divisionName:"SYNTHETIC",targetDate:null,priority:"NORMAL",notes:null,items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic assignment item",description:null,originType:null,qty:10,uom:"pcs",estimatedPrice:100,photoUrl:null}]});
  const item=(await rows(pool,"SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?",[pr.prId]))[0];await f.approve("PR",pr.prId);
  await pool.execute("UPDATE sms_db.sm_employee SET division_id=(SELECT id FROM sms_db.sm_divisi WHERE code='PRC') WHERE employee_id IN (?,?)",[f.maker.employeeId,f.checker.employeeId]);
  await Promise.all([f.maker.employeeId,f.checker.employeeId].map(employeeId=>f.service.execute(f.maker,{...commandIdentity(),type:"assignment.set",prItemId:String(item.id),employeeId,role:"HUNTER"})));
  const assignments=await rows(pool,"SELECT id,ended_at FROM sms_purchase.pur_pr_assignments WHERE pr_item_id=? AND assignment_role='HUNTER'",[item.id]);
  expect(assignments.length).toBe(2);expect(assignments.filter(assignment=>assignment.ended_at===null).length).toBe(1);expect(assignments.filter(assignment=>assignment.ended_at!==null).length).toBe(1);
  const active=assignments.find(assignment=>assignment.ended_at===null)!;
  const reassigned=await f.service.execute(f.maker,{...commandIdentity(),type:"assignment.set",prItemId:String(item.id),employeeId:f.maker.employeeId,role:"HUNTER",assignmentReason:"Synthetic routing to available Purchasing member",completionResult:"Synthetic prior sources checked"});
  expect((await rows(pool,"SELECT completion_result FROM sms_purchase.pur_pr_assignments WHERE id=?",[active.id]))[0].completion_result).toBe("Synthetic prior sources checked");
  expect((await rows(pool,"SELECT assignment_reason,completion_result FROM sms_purchase.pur_pr_assignments WHERE id=?",[reassigned.id]))[0]).toMatchObject({assignment_reason:"Synthetic routing to available Purchasing member",completion_result:null});
 });
});


localTest("TC-16: emergency PO number assigned after GR does not repost stock",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await purchaseFixture(pool,redis);
  const order=await f.service.execute(f.maker,{...commandIdentity(),type:"order.create",vendorId:f.vendorId,currency:"IDR",method:"EMERGENCY",items:[{itemId:f.inventory.itemId,qty:"2",unitPrice:"100",uom:"pcs",allocations:[]}]});
  const pending=(await rows(pool,"SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0];
  const decision=await f.approve("PO_REVISION",String(pending.pending_revision_id));
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:1,approvalResultId:decision.resultId!});
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.purchase",poId:order.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
  const line=(await rows(pool,"SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[order.id]))[0];
  await f.service.execute(f.maker,{...commandIdentity(),type:"receipt.create",poId:order.id,items:[{poItemId:String(line.id),qty:"2",locationId:f.inventory.first.locationId,ownerPartyId:f.inventory.ownerPartyId,custodianPartyId:null,conditionCode:"GOOD"}]});
  const before=await rows(pool,"SELECT i.id,i.base_qty,i.source_balance_id,i.destination_balance_id FROM sms_warehouse.wh_inventory_movement_items i WHERE i.item_id=? ORDER BY i.id",[f.inventory.itemId]);
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.number",poId:order.id,poNumber:`SYN-EMERGENCY-${order.id}`});
  const after=await rows(pool,"SELECT i.id,i.base_qty,i.source_balance_id,i.destination_balance_id FROM sms_warehouse.wh_inventory_movement_items i WHERE i.item_id=? ORDER BY i.id",[f.inventory.itemId]);
  expect(after).toEqual(before);
  expect((await rows(pool,"SELECT document_status FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0].document_status).toBe("PURCHASED");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_gr_header WHERE po_id=?",[order.id]))[0].n)).toBe(1);
 });
});

for(const [testId,changed] of [["TC-25","price"],["TC-26","quantity"]] as const)localTest(`${testId}: changing approved PO ${changed} requires a new typed approval before release`,async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await purchaseFixture(pool,redis),order=await f.service.execute(f.maker,{...commandIdentity(),type:"order.create",vendorId:f.vendorId,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"10",unitPrice:"100",uom:"pcs",allocations:[]}]});
  const initial=(await rows(pool,"SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0],oldApproval=await f.approve("PO_REVISION",String(initial.pending_revision_id));
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.number",poId:order.id,poNumber:`SYN-REV-${order.id}`});
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:1,approvalResultId:oldApproval.resultId!});
  const line=(await rows(pool,"SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[order.id]))[0];
  const revision=await f.service.execute(f.maker,{...commandIdentity(),type:"order.revise",poId:order.id,expectedVersion:1,reason:`Synthetic approved ${changed} amendment`,items:[{poItemId:String(line.id),itemId:f.inventory.itemId,qty:changed==="quantity"?"12":"10",unitPrice:changed==="price"?"120":"100",uom:"pcs",allocations:[]}]});
  expect(revision.version).toBe(2);
  await rejects(f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:2,approvalResultId:oldApproval.resultId!}),/FINAL_APPROVAL_REQUIRED/u);
  await rejects(f.service.execute(f.maker,{...commandIdentity(),type:"order.purchase",poId:order.id,expectedVersion:1,purchasedAt:new Date().toISOString()}),/DOCUMENT_VERSION_CONFLICT/u);
  const amended=(await rows(pool,"SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0],approved=await f.approve("PO_REVISION",String(amended.pending_revision_id));
  expect(approved.resultId===oldApproval.resultId).toBe(false);
  expect((await f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:2,approvalResultId:approved.resultId!})).status).toBe("RELEASED");
 });
});

localTest("TC-11: split shipments retain tracking history and partial GR cannot exceed a shipment line",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await purchaseFixture(pool,redis),order=await f.service.execute(f.maker,{...commandIdentity(),type:"order.create",vendorId:f.vendorId,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"8",unitPrice:"100",uom:"pcs",allocations:[]}]});
  const header=(await rows(pool,"SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0];
  const approval=await f.approve("PO_REVISION",String(header.pending_revision_id));
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.number",poId:order.id,poNumber:`QA-SHIP-${order.id}`});
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:1,approvalResultId:approval.resultId!});
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.purchase",poId:order.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
  const poItemId=String((await rows(pool,"SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[order.id]))[0].id);
  const first=await f.service.execute(f.maker,{...commandIdentity(),type:"shipment.create",carrierName:"Synthetic carrier",trackingNumber:`QA-TRACK-${randomUUID()}`,origin:"Synthetic vendor origin",destination:"Synthetic receiving workshop",estimatedArrival:null,items:[{poItemId,qty:"3"}]});
  const second=await f.service.execute(f.maker,{...commandIdentity(),type:"shipment.create",carrierName:"Synthetic carrier",trackingNumber:`QA-TRACK-${randomUUID()}`,estimatedArrival:null,items:[{poItemId,qty:"5"}]});
  const firstLine=String((await rows(pool,"SELECT id FROM sms_purchase.pur_shipment_items WHERE shipment_id=?",[first.id]))[0].id);
  const secondLine=String((await rows(pool,"SELECT id FROM sms_purchase.pur_shipment_items WHERE shipment_id=?",[second.id]))[0].id);
  const track={...commandIdentity(),type:"shipment.track" as const,shipmentId:first.id,expectedVersion:1,status:"ARRIVED" as const,occurredAt:new Date().toISOString(),notes:"Synthetic carrier arrival verified"};
  expect((await f.service.execute(f.maker,track)).version).toBe(2);
  await f.service.execute(f.maker,track);
  await rejects(f.service.execute(f.maker,{...track,...commandIdentity()}),/DOCUMENT_VERSION_CONFLICT/u);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.pur_shipment_events WHERE shipment_id=?",[first.id]))[0].n)).toBe(2);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?",[track.businessEventKey]))[0].n)).toBe(0);
  const originalShipment=(await rows(pool,"SELECT i.po_revision_item_id,h.origin,h.destination FROM sms_purchase.pur_shipment_items i JOIN sms_purchase.pur_shipments h ON h.id=i.shipment_id WHERE i.id=?",[firstLine]))[0];
  expect(originalShipment).toMatchObject({origin:"Synthetic vendor origin",destination:"Synthetic receiving workshop"});
  const revise=(quantity:string)=>f.service.execute(f.maker,{...commandIdentity(),type:"order.revise",poId:order.id,expectedVersion:1,reason:"Synthetic revised price after dispatch",items:[{poItemId,itemId:f.inventory.itemId,qty:quantity,unitPrice:"120",uom:"pcs",allocations:[]}]});
  await rejects(revise("7"),/PO_REVISION_BELOW_SHIPPED/u);
  await revise("8");
  const revised=(await rows(pool,"SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0];
  const approvedRevision=await f.approve("PO_REVISION",String(revised.pending_revision_id));
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:2,approvalResultId:approvedRevision.resultId!});
  const receive=(shipmentItemId:string,qty:string)=>f.service.execute(f.maker,{...commandIdentity(),type:"receipt.create",poId:order.id,items:[{poItemId,shipmentItemId,qty,discrepancyNotes:"Synthetic split shipment with remaining quantity to follow",locationId:f.inventory.first.locationId,ownerPartyId:f.inventory.ownerPartyId,custodianPartyId:null,conditionCode:"GOOD"}]});
  await receive(firstLine,"2");
  await rejects(receive(firstLine,"2"),/GR_SHIPMENT_QUANTITY_EXCEEDED/u);
  const race=await Promise.allSettled([receive(firstLine,"1"),receive(firstLine,"1")]);
  expect(race.filter(result=>result.status==="fulfilled").length).toBe(1);
  expect(race.filter(result=>result.status==="rejected").length).toBe(1);
  await receive(secondLine,"5");
  const linked=await rows(pool,"SELECT shipment_item_id,CAST(SUM(received_qty) AS CHAR) qty FROM sms_purchase.pur_gr_items WHERE po_item_id=? GROUP BY shipment_item_id ORDER BY qty",[poItemId]);
  expect(linked.map(row=>row.qty)).toEqual(["3.000000","5.000000"]);
  const frozen=await rows(pool,"SELECT DISTINCT po_revision_item_id FROM sms_purchase.pur_gr_items WHERE po_item_id=?",[poItemId]);
  expect(frozen.map(row=>row.po_revision_item_id)).toEqual([originalShipment.po_revision_item_id]);
  const shipped=(await rows(pool,"SELECT po_revision_item_id FROM sms_purchase.pur_shipment_items WHERE id=?",[firstLine]))[0];expect(shipped.po_revision_item_id).toBe(originalShipment.po_revision_item_id);
  const workspace=await f.service.workspace(f.maker,"shipments");
  expect(workspace.references.shipmentEvents?.some(event=>event.shipmentId===first.id&&event.notes===track.notes)).toBe(true);
 });
});

localTest("FR-PUR-17: approved PO revision reallocates outstanding demand across units without moving received stock",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await purchaseFixture(pool,redis),repo=new MySqlPrRepository(()=>pool,env),otherCarId=randomUUID();
  await pool.execute("INSERT INTO sms_db.cars(id,unit_name,status,unit_type) VALUES (?,'Synthetic reallocation destination','PLAN','VIRTUAL')",[otherCarId]);
  const createPr=async(carId:string)=>{
   const pr=await repo.create({actorId:f.maker.employeeId,actorName:f.maker.fullName,divisionName:"SYNTHETIC",scope:f.maker.scope},{...commandIdentity(),carId,targetDivisionId:f.divisionId,panelId:null,divisionName:"SYNTHETIC",targetDate:null,priority:"NORMAL",notes:null,items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic cross-unit demand",description:null,originType:null,qty:10,uom:"pcs",estimatedPrice:100,photoUrl:null}]});
   await f.approve("PR",pr.prId);
   return{id:pr.prId,itemId:String((await rows(pool,"SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?",[pr.prId]))[0].id)};
  };
  const a=await createPr(f.carId),b=await createPr(otherCarId);
  const requests=()=>rows(pool,"SELECT h.id,h.car_id,h.document_version,i.id item_id,CAST(i.qty AS CHAR) qty,r.id approval_id,r.document_hash FROM sms_purchase.pur_pr_header h JOIN sms_purchase.pur_pr_items i ON i.pr_id=h.id JOIN sms_db.sm_approval_results r ON r.pr_id=h.id AND r.subject_type='PR' WHERE h.id IN (?,?) ORDER BY h.id,i.id",[a.id,b.id]);
  const originalRequests=await requests();expect(originalRequests.length).toBe(2);
  const order=await f.service.execute(f.maker,{...commandIdentity(),type:"order.create",vendorId:f.vendorId,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"10",unitPrice:"100",uom:"pcs",allocations:[{prItemId:a.itemId,qty:"10"}]}]});
  const initial=(await rows(pool,"SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0];
  const initialRevision=(await rows(pool,"SELECT id,document_hash,CAST(snapshot_json AS CHAR) snapshot FROM sms_purchase.pur_po_revisions WHERE id=?",[initial.pending_revision_id]))[0];
  const oldApproval=await f.approve("PO_REVISION",String(initial.pending_revision_id));
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.number",poId:order.id,poNumber:`SYN-REALLOC-${order.id}`});
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:1,approvalResultId:oldApproval.resultId!});
  await f.service.execute(f.maker,{...commandIdentity(),type:"order.purchase",poId:order.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
  const poItemId=String((await rows(pool,"SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[order.id]))[0].id);
  const receive=(qty:string)=>f.service.execute(f.maker,{...commandIdentity(),type:"receipt.create",poId:order.id,items:[{poItemId,qty,discrepancyNotes:"Synthetic partial delivery for approved unit allocation",locationId:f.inventory.first.locationId,ownerPartyId:f.inventory.ownerPartyId,custodianPartyId:null,conditionCode:"GOOD"}]});
  await receive("4");
  const header=()=>rows(pool,"SELECT document_version,active_revision_id,pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]);
  const allocations=()=>rows(pool,"SELECT pr_item_id,CAST(qty-cancelled_qty AS CHAR) qty FROM sms_purchase.pur_pr_po_allocations WHERE po_item_id=? AND qty>cancelled_qty ORDER BY pr_item_id",[poItemId]);
  const stock=async()=>({ledger:await rows(pool,"SELECT id,base_qty,source_balance_id,destination_balance_id FROM sms_warehouse.wh_inventory_movement_items WHERE item_id=? ORDER BY id",[f.inventory.itemId]),balances:await rows(pool,"SELECT id,qty,row_version FROM sms_warehouse.wh_inventory_balances WHERE item_id=? ORDER BY id",[f.inventory.itemId])});
  const beforeHeader=await header(),beforeAllocations=await allocations(),beforeStock=await stock();
  const revision={...commandIdentity(),type:"order.revise" as const,poId:order.id,expectedVersion:1,reason:"Synthetic outstanding demand reassigned from unit A to unit B",items:[{poItemId,itemId:f.inventory.itemId,qty:"10",unitPrice:"100",uom:"pcs",allocations:[{prItemId:a.itemId,qty:"4"},{prItemId:b.itemId,qty:"6"}]}]};
  await rejects(f.service.execute({...f.maker,permissions:[]},revision),/FORBIDDEN/u);
  await rejects(f.service.execute(f.maker,{...revision,...commandIdentity(),items:[{...revision.items[0],allocations:[{prItemId:a.itemId,qty:"3"},{prItemId:b.itemId,qty:"7"}]}]}),/PO_ALLOCATION_BELOW_RECEIVED/u);
  expect(await header()).toEqual(beforeHeader);expect(await allocations()).toEqual(beforeAllocations);expect(await stock()).toEqual(beforeStock);
  expect((await f.service.execute(f.maker,revision)).version).toBe(2);
  expect(await allocations()).toEqual(beforeAllocations);
  await rejects(f.service.execute(f.maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:2,approvalResultId:oldApproval.resultId!}),/FINAL_APPROVAL_REQUIRED/u);
  const amended=(await header())[0],newApproval=await f.approve("PO_REVISION",String(amended.pending_revision_id));
  expect(newApproval.resultId).not.toBe(oldApproval.resultId);
  const release={...commandIdentity(),type:"order.release" as const,poId:order.id,expectedVersion:2,approvalResultId:newApproval.resultId!};
  const released=await f.service.execute(f.maker,release);expect(released.status).toBe("PURCHASED");
  expect(await f.service.execute(f.maker,{...release,operationKey:commandIdentity().operationKey})).toEqual(released);
  const active=await allocations();expect(active.length).toBe(2);
  expect(active.find(row=>row.pr_item_id===a.itemId)?.qty).toBe("4.000000");expect(active.find(row=>row.pr_item_id===b.itemId)?.qty).toBe("6.000000");
  expect(await stock()).toEqual(beforeStock);
  const snapshots=await rows(pool,"SELECT id,document_hash,CAST(snapshot_json AS CHAR) snapshot FROM sms_purchase.pur_po_revisions WHERE po_id=? ORDER BY version_number",[order.id]);
  expect(snapshots.length).toBe(2);expect(snapshots[0]).toEqual(initialRevision);
  expect(JSON.parse(String(snapshots[1].snapshot)).items[0].allocations).toEqual([...revision.items[0].allocations].sort((left,right)=>left.prItemId.localeCompare(right.prItemId)).map(entry=>({...entry,qty:`${entry.qty}.000000`})));
  const secondReceipt=await receive("6");
  const received=await rows(pool,"SELECT a.pr_item_id,CAST(SUM(g.qty-g.returned_qty) AS CHAR) qty FROM sms_purchase.pur_gr_allocations g JOIN sms_purchase.pur_pr_po_allocations a ON a.id=g.pr_po_allocation_id WHERE a.po_item_id=? GROUP BY a.pr_item_id",[poItemId]);
  expect(received.find(row=>row.pr_item_id===a.itemId)?.qty).toBe("4.000000");expect(received.find(row=>row.pr_item_id===b.itemId)?.qty).toBe("6.000000");
  expect((await rows(pool,"SELECT a.pr_item_id FROM sms_purchase.pur_gr_allocations g JOIN sms_purchase.pur_pr_po_allocations a ON a.id=g.pr_po_allocation_id JOIN sms_purchase.pur_gr_items i ON i.id=g.gr_item_id WHERE i.gr_id=?",[secondReceipt.id])).map(row=>row.pr_item_id)).toEqual([b.itemId]);
  expect(await requests()).toEqual(originalRequests);
  expect((await rows(pool,"SELECT id,document_hash,CAST(snapshot_json AS CHAR) snapshot FROM sms_purchase.pur_po_revisions WHERE po_id=? ORDER BY version_number",[order.id]))).toEqual(snapshots);
 });
});
