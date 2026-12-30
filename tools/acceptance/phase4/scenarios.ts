import type {Pool,RowDataPacket} from "mysql2/promise";
import type {ApiEnv} from "../../../apps/api/src/config/env";
import {createOperationalFixture} from "../operational-fixture";
import {commandIdentity} from "../warehouse-fixture";
import {MySqlVendorRepository} from "../../../apps/api/src/repositories/vendor/vendor.repo";
import {PurchaseService} from "../../../apps/api/src/services/purchase/purchase.service";
import {createPurchaseApprovalAdapters} from "../../../apps/api/src/services/purchase/purchase-approval";
import {ApprovalCoordinator,type ApprovalRedis,type ApprovalSubjectType} from "../../../apps/api/src/services/approval/approval.service";
import {documentHash} from "../../../apps/api/src/services/transactions/business-transaction";
import {randomUUID} from "node:crypto";
import {createWarehouseFixture} from "../warehouse-fixture";
import {syntheticFixture} from "../../local/synthetic";

export async function seedPhase4ControlReferences(pool:Pool,redis:ApprovalRedis){
 const warehouse=await createWarehouseFixture(pool,redis),permission="WAREHOUSE_STOCK_OPNAME_CREATE";
 await pool.execute("INSERT IGNORE INTO sms_db.sys_permissions(permission_code,description,module_name) VALUES (?,?,'synthetic')",[permission,"Synthetic Phase4 count fixture"]);
 await pool.execute("INSERT IGNORE INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code=?",[warehouse.checker.roleId,permission]);
 const [balances]=await pool.query<RowDataPacket[]>("SELECT CAST(qty AS CHAR) qty,CAST(row_version AS CHAR) version FROM sms_warehouse.wh_inventory_balances WHERE id=?",[warehouse.inventory.firstBalanceId]);
 if(!balances[0])throw new Error("PHASE4_COUNT_BALANCE_REQUIRED");
 const keys=commandIdentity();
 const count=await warehouse.service.execute({...keys,action:"COUNT",balanceId:warehouse.inventory.firstBalanceId,quantity:String(balances[0].qty),presence:false,expectedVersion:String(balances[0].version),countedAt:new Date().toISOString()},{...warehouse.checker,permissions:[...warehouse.checker.permissions,permission]});
 const [items]=await pool.query<RowDataPacket[]>("SELECT opname_id FROM sms_warehouse.wh_stock_opname_items WHERE id=? AND verification_status='COUNTED'",[count.id]);
 if(!items[0])throw new Error("PHASE4_COUNT_FIXTURE_REQUIRED");
 return {countOpnameId:String(items[0].opname_id),countItemId:count.id,replayOperationKey:keys.operationKey,missingCountId:randomUUID(),missingOperationKey:`phase4:missing:${randomUUID()}`};
}

export async function verifyPhase4ControlReferences(pool:Pool,references:Awaited<ReturnType<typeof seedPhase4ControlReferences>>){
 const [rows]=await pool.query<RowDataPacket[]>(`SELECT
  (SELECT COUNT(*) FROM sms_warehouse.wh_stock_opname_items WHERE opname_id=? AND id=? AND verification_status='COUNTED') positiveCount,
  (SELECT COUNT(*) FROM sms_db.sm_transaction_operations WHERE operation_key=? AND completed_at IS NOT NULL AND result_json IS NOT NULL) positiveReplay,
  (SELECT COUNT(*) FROM sms_warehouse.wh_stock_opname_items WHERE opname_id=?) missingCount,
  (SELECT COUNT(*) FROM sms_db.sm_transaction_operations WHERE operation_key=?) missingReplay`,[references.countOpnameId,references.countItemId,references.replayOperationKey,references.missingCountId,references.missingOperationKey]);
 if(Number(rows[0]?.positiveCount)!==1||Number(rows[0]?.positiveReplay)!==1||Number(rows[0]?.missingCount)!==0||Number(rows[0]?.missingReplay)!==0)throw new Error("PHASE4_CONTROL_REFERENCE_MISMATCH");
 return {positiveCount:1,positiveReplay:1,missingCount:0,missingReplay:0};
}

export async function seedPhase4Scenarios(pool:Pool,redis:ApprovalRedis,env:ApiEnv){
 const rows=async(sql:string,values:unknown[]=[])=> (await pool.query<RowDataPacket[]>(sql,values))[0];
 const operational=await createOperationalFixture(pool,["PURCHASE_ACCEPT","PURCHASE_VIEW","PURCHASE_ORDER","PURCHASE_RECEIVE","PURCHASE_HANDOVER","PURCHASE_RETURN","PURCHASE_VENDOR_MANAGE","PURCHASE_WOV_MANAGE","QC_SUBMIT","SYNTHETIC_PHASE4_CHECK"]);
 const maker=operational.actors.KD!,checker=operational.actors.QA!,service=new PurchaseService(pool,env);
 const vendor=await service.execute(maker,{...commandIdentity(),type:"vendor.save",code:`PH4-${randomUUID()}`,name:"Phase4 synthetic scenario vendor",active:true});
 const adapters=createPurchaseApprovalAdapters(env);
 for(const type of ["PO_REVISION","WOV_ASSIGNMENT"] as const)adapters[type]!.policy=async()=>{const policy={version:"synthetic-phase4-only",makerChecker:true,stages:[{code:"SYNTHETIC_PHASE4_CHECK",permission:"SYNTHETIC_PHASE4_CHECK",employeeIds:[checker.employeeId],roleIds:[],requiredCount:1}]};return{...policy,hash:documentHash(policy)};};
 const coordinator=new ApprovalCoordinator(adapters,pool,async()=>redis,env);
 const approve=async(subjectType:ApprovalSubjectType,subjectId:string)=>{
  const run=await coordinator.start({subjectType,subjectId},maker);
  if(subjectType==="WOV"){
   await coordinator.decide(run.runKey,operational.actors.KP!,"APPROVED");const final=await coordinator.decide(run.runKey,operational.actors.PM!,"APPROVED");
   await service.execute(operational.actors.KD_PURCHASE!,{...commandIdentity(),type:"request.accept",subjectType,subjectId,expectedVersion:1});return final;
  }
  return coordinator.decide(run.runKey,checker,"APPROVED");
 };
 const receipts:string[]=[];
 const party=randomUUID();await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name) VALUES (?,'EMPLOYEE',?,'Phase4 synthetic scenario recipient')",[party,maker.employeeId]);
 let receiving:{poId:string;poItemId:string;locationId:number;ownerPartyId:string}|undefined;
 for(const[index,method]of (["NORMAL","EMERGENCY","NORMAL"] as const).entries()){
  const order=await service.execute(maker,{...commandIdentity(),type:"order.create",vendorId:vendor.id,currency:"IDR",method,items:[{itemId:operational.inventory.itemId,qty:index===2?"1000000":"10",unitPrice:"100.123456",uom:"pcs",allocations:[]}]});
  const pending=(await rows("SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?",[order.id]))[0];
  const approved=await approve("PO_REVISION",String(pending.pending_revision_id));
  await service.execute(maker,{...commandIdentity(),type:"order.number",poId:order.id,poNumber:`PH4-SCENARIO-${order.id}`});
  await service.execute(maker,{...commandIdentity(),type:"order.release",poId:order.id,expectedVersion:1,approvalResultId:approved.resultId!});
  await service.execute(maker,{...commandIdentity(),type:"order.purchase",poId:order.id,expectedVersion:1,purchasedAt:new Date().toISOString()});
  const line=(await rows("SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?",[order.id]))[0];
  if(index===2){receiving={poId:order.id,poItemId:String(line.id),locationId:operational.inventory.first.locationId,ownerPartyId:operational.inventory.ownerPartyId};continue;}
  await service.execute(maker,{...commandIdentity(),type:"shipment.create",carrierName:"Phase4 synthetic courier",trackingNumber:`PH4-${order.id}`,items:[{poItemId:String(line.id),qty:"8"}],estimatedArrival:null});
  const receipt=await service.execute(maker,{...commandIdentity(),type:"receipt.create",poId:order.id,items:[{poItemId:String(line.id),qty:"8",locationId:operational.inventory.first.locationId,ownerPartyId:operational.inventory.ownerPartyId,custodianPartyId:null,conditionCode:"GOOD",discrepancyNotes:"Synthetic partial receipt;2remainoutstanding"}]});
  const gr=String((await rows("SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?",[receipt.id]))[0].id);receipts.push(gr);
  await service.execute(checker,{...commandIdentity(),type:"receipt.inspect",grItemId:gr,acceptedQty:"6",rejectedQty:"1",notes:"Synthetic partial QC;1 remains pending"});
  await service.execute(maker,{...commandIdentity(),type:"handover.create",recipientEmployeeId:maker.employeeId,items:[{grItemId:gr,qty:"4",locationId:operational.inventory.second.locationId,custodianPartyId:party}]});
  const reject=(await rows("SELECT rejected_balance_id FROM sms_purchase.pur_gr_items WHERE id=?",[gr]))[0];
  await service.execute(maker,{...commandIdentity(),type:"return.create",reason:"Synthetic Phase4 rejected replacement",items:[{grItemId:gr,qty:"1",sourceBalanceId:String(reject.rejected_balance_id),disposition:"REJECTED",resolution:"REPLACE"}]});
 }
 const vendorRepo=new MySqlVendorRepository(()=>pool,env);
 const wov=await vendorRepo.create({actorId:maker.employeeId,actorName:maker.fullName,divisionName:"SYNTHETIC",scope:maker.scope},{...commandIdentity(),carId:operational.carId,targetDivisionId:operational.divisionId,coreId:null,prId:null,vendorId:vendor.id,vendorName:"Phase4 scenario vendor",picVendor:null,itemName:null,quantity:null,uom:null,goodsConditionOut:null,targetDateReturn:null,estimatedCost:null,remarks:null,items:[{masterItemId:operational.inventory.itemId,itemName:"Phase4 rework task",quantity:3,uom:"pcs",goodsConditionOut:null,estimatedCost:null}]});
 await approve("WOV",wov.wovId);
 const item=String((await rows("SELECT id FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?",[wov.wovId]))[0].id);
 const assignment=await service.execute(maker,{...commandIdentity(),type:"wov.assign",wovId:wov.wovId,vendorId:vendor.id,targetAt:new Date(Date.now()+86_400_000).toISOString(),items:[{wovItemId:item,qty:"3"}]});
 const approved=await approve("WOV_ASSIGNMENT",assignment.id);
 await service.execute(maker,{...commandIdentity(),type:"wov.release",assignmentId:assignment.id,expectedVersion:1,approvalResultId:approved.resultId!});
 const assignmentItem=String((await rows("SELECT id FROM sms_purchase.vnd_wo_vendor_assignment_items WHERE assignment_id=?",[assignment.id]))[0].id);
 let previous:string|null=null;
 for(const[index,quantity]of ["3","2","1"].entries()){
  const cycle=await service.execute(maker,{...commandIdentity(),type:"wov.cycle",assignmentId:assignment.id,cycleType:index===0?"INITIAL":"REWORK",items:[{assignmentItemId:assignmentItem,qty:quantity,rejectedCycleItemId:previous}]});
  previous=String((await rows("SELECT id FROM sms_purchase.vnd_wo_vendor_cycle_items WHERE cycle_id=?",[cycle.id]))[0].id);
  await service.execute(checker,{...commandIdentity(),type:"wov.inspect",cycleItemId:previous,acceptedQty:"1",rejectedQty:String(2-index),notes:"Synthetic first-pass/rework QC"});
 }
 const warehouse=await createWarehouseFixture(pool,redis),request=await warehouse.createRequest("10","MATERIAL");
 await warehouse.approve(request.id);
 const materialParty=randomUUID();await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name) VALUES (?,'EMPLOYEE',?,'Phase4 material recipient')",[materialParty,warehouse.maker.employeeId]);
 const issued=await warehouse.service.execute({...commandIdentity(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:warehouse.inventory.firstBalanceId,quantity:"10",destination:{...warehouse.inventory.second,custodianPartyId:materialParty}},warehouse.checker);
 const field=String((await rows("SELECT balance_id FROM sms_warehouse.wh_material_issues WHERE id=?",[issued.id]))[0].balance_id);
 await warehouse.service.execute({...commandIdentity(),action:"CONSUME_MATERIAL",materialIssueId:issued.id,sourceBalanceId:field,quantity:"7",notes:"Phase4 synthetic consumption"},warehouse.maker);
 await warehouse.service.execute({...commandIdentity(),action:"RETURN_MATERIAL",materialIssueId:issued.id,sourceBalanceId:field,quantity:"3",destination:warehouse.inventory.first},warehouse.checker);
 if(!receiving)throw new Error("PHASE4_RECEIVING_FIXTURE_REQUIRED");
 const controls=await seedPhase4ControlReferences(pool,redis);await verifyPhase4ControlReferences(pool,controls);
 return{carId:operational.carId,vendorId:vendor.id,materialCarId:syntheticFixture.virtualUnitId,receipts,wovId:wov.wovId,wovAssignmentId:assignment.id,receiving,syntheticCommercialPolicy:true,...controls};
}
