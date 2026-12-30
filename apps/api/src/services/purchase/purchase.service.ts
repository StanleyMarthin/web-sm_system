import { randomUUID,createHash } from "node:crypto";
import type { Pool,PoolConnection,RowDataPacket,ResultSetHeader } from "mysql2/promise";
import { purchaseCommandSchema,purchaseWorkspaceQuerySchema,type PurchaseReadOptions,type PurchaseCommand,type PurchaseCommandResult,type PurchaseOrderLine,type PurchaseSection,type PurchaseQueue } from "@smsystem/contracts/purchase";
import type { AuthUser } from "@smsystem/contracts/auth";
import { getApiEnv,type ApiEnv } from "@/config/env";
import { getMySqlPool } from "@/db/mysql";
import { qualifyTable } from "@/db/identifier";
import { PurchaseRepository } from "@/repositories/purchase/purchase.repo";
import { runBusinessTransaction,documentHash,emitTransactionEvent } from "@/services/transactions/business-transaction";
import { parseQuantity,formatQuantity,parseDecimal,formatDecimal } from "@/services/transactions/decimal";
import {wovCommercialTerms} from "./wov-document";
import {processWovLogistics,inspectWovReturns} from "./wov-logistics.service";
import {recordPurchaseInspection,correctPurchaseInspection,type InspectionPostingReference} from "./purchase-qc-correction";
import { assertFinalApproval } from "@/services/approval/approval.service";
import { postInventory,positionFromBalance,type InventoryBalance } from "@/services/inventory/inventory-engine";
import type { InventoryPostCommand } from "@smsystem/contracts/inventory";
import { assertPurchaseDocumentApproved,assertPurchaseReceived,lockPurchaseApprovalDocument } from "./purchase-approval";
import { PurchaseError,assertPurchasePermission,purchaseCommandPermission,assertUnique,inspectionQuantities,assertQuantityWithin } from "./purchase-policy";
import { currentBusinessActor } from "@/services/rbac/business-role";
import { DefaultPurchaseReportsService } from "./purchase-reports.service";
import { preparePhysicalReceipt, receiptPresenceMove } from "./purchase-physical.service";
import { prepareReturnLineage } from "./purchase-return.service";
import { DefaultPurchaseReferenceService } from "./purchase-reference.service";
import { assertPurchasingAssignee,processPurchase } from "./purchase-processing";
import {purchaseDetailQuerySchema} from "@smsystem/contracts/purchase";
import {PurchaseDetailRepository} from "@/repositories/purchase/purchase-detail.repo";
import { assertReceiptQcScope, currentPurchaseQcActor } from "./purchase-qc-scope";

type Command<T extends PurchaseCommand["type"]> = Extract<PurchaseCommand,{type:T}>;
const q=(value:unknown)=>parseQuantity(String(value));
const sqlDate=(value:string)=>new Date(value).toISOString().slice(0,23).replace("T"," ");

export class PurchaseService {
  async detail(input:unknown,actor:AuthUser){
    assertPurchasePermission(actor.permissions,"PURCHASE_VIEW");const query=purchaseDetailQuerySchema.parse(input),connection=await this.pool.getConnection();
    try{const current=await currentBusinessActor(connection,this.env,actor.employeeId);assertPurchasePermission(current.permissions,"PURCHASE_VIEW");return await new PurchaseDetailRepository(connection,this.env).read(query);}finally{connection.release();}
  }
  constructor(private readonly pool:Pool=getMySqlPool(),private readonly env:ApiEnv=getApiEnv()) {}
  private p(name:string){return qualifyTable(this.env.PURCHASE_DB_NAME,name);}
  private w(name:string){return qualifyTable(this.env.WAREHOUSE_DB_NAME,name);}
  private c(name:string){return qualifyTable(this.env.CORE_DB_NAME,name);}
  report(input:unknown,actor:AuthUser){return new DefaultPurchaseReportsService(this.pool,this.env).read(input,actor);}
  references(input:unknown,actor:AuthUser){return new DefaultPurchaseReferenceService(this.pool,this.env).read(input,actor);}
  async workspace(actor:AuthUser,section:PurchaseSection,page:PurchaseReadOptions={offset:0,limit:100},queue:PurchaseQueue="all"){
    assertPurchasePermission(actor.permissions,"PURCHASE_VIEW");
    const options=purchaseWorkspaceQuerySchema.parse({...page,section,queue});
    const connection=await this.pool.getConnection();
    try{
      const current=await currentBusinessActor(connection,this.env,actor.employeeId);
      const data=await new PurchaseRepository(connection,this.env).workspace(section,options,queue,actor.employeeId);
      return {...data,capabilities:{canAcceptRequests:current.role==="KD"&&current.divisionCode==="PRC"&&current.permissions.includes("PURCHASE_ACCEPT")}};
    }finally{connection.release();}
  }
  async execute(actor:AuthUser,input:PurchaseCommand):Promise<PurchaseCommandResult>{
    const command=purchaseCommandSchema.parse(input);
    assertPurchasePermission(actor.permissions,purchaseCommandPermission[command.type]);
    const {operationKey,...request}=command;
    return runBusinessTransaction(this.pool,this.env,{operationKey,businessEventKey:command.businessEventKey,operationType:`purchase.${command.type}`,actorId:actor.employeeId,request},async connection=>{
      const result=await this.dispatch(connection,actor,command);
      await emitTransactionEvent(connection,this.env,{eventType:`purchase.${command.type}`,aggregateReference:result.id,aggregateVersion:result.version,payload:{actorId:actor.employeeId,result,...(command.type==="receipt.create"?{...(command.occurredAt?{occurredAt:command.occurredAt}:{}),...(command.reason?{reason:command.reason}:{})}:{})}});
      return result;
    });
  }
  private async one(connection:PoolConnection,sql:string,params:unknown[],code:string){const [rows]=await connection.query<RowDataPacket[]>(sql,params);if(!rows[0])throw new PurchaseError(code,404);return rows[0];}
  private async employee(connection:PoolConnection,id:string){return this.one(connection,`SELECT employee_id FROM ${this.c("sm_employee")} WHERE employee_id=? AND is_active=1`,[id],"EMPLOYEE_NOT_FOUND");}
  private async vendor(connection:PoolConnection,id:string){return this.one(connection,`SELECT id FROM ${this.p("pur_vendors")} WHERE id=? AND is_active=1`,[id],"VENDOR_NOT_FOUND");}
  private async master(connection:PoolConnection,id:string,uom?:string){const row=await this.one(connection,`SELECT id,uom,item_name,part_number,brand_name,specification,description FROM ${this.w("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`,[id],"ITEM_NOT_FOUND");if(uom&&row.uom!==uom)throw new PurchaseError("ITEM_UOM_MISMATCH");return row;}
  private event(command:PurchaseCommand,suffix:string){return createHash("sha256").update(`${command.businessEventKey}:${suffix}`).digest("hex");}
  private async balance(connection:PoolConnection,id:string){return await this.one(connection,`SELECT * FROM ${this.w("wh_inventory_balances")} WHERE id=?`,[id],"INVENTORY_BALANCE_NOT_FOUND") as InventoryBalance;}
  private async post(connection:PoolConnection,actor:AuthUser,command:PurchaseCommand,movementType:InventoryPostCommand["movementType"],items:InventoryPostCommand["items"],suffix="post"){
    return postInventory(connection,{businessEventKey:this.event(command,suffix),movementType,items,...(command.type==="receipt.create"&&command.occurredAt?{occurredAt:command.occurredAt}:{})},actor.employeeId,this.env.WAREHOUSE_DB_NAME,{purchaseSource:true});
  }
  private async dispatch(connection:PoolConnection,actor:AuthUser,command:PurchaseCommand):Promise<PurchaseCommandResult>{
    switch(command.type){
      case "carrier.save":{
        const current=await currentBusinessActor(connection,this.env,actor.employeeId);assertPurchasePermission(current.permissions,"PURCHASE_ORDER");
        try{
          if(command.id){
            await this.one(connection,`SELECT id FROM ${this.p("pur_carriers")} WHERE id=? FOR UPDATE`,[command.id],"CARRIER_NOT_FOUND");
            await connection.execute(`UPDATE ${this.p("pur_carriers")} SET code=?,name=?,is_active=?,tracking_url=? WHERE id=?`,[command.code,command.name,command.active?1:0,command.trackingUrl,command.id]);
            return{id:command.id,status:command.active?"ACTIVE":"INACTIVE"};
          }
          const [created]=await connection.execute<ResultSetHeader>(`INSERT INTO ${this.p("pur_carriers")} (code,name,is_active,tracking_url) VALUES (?,?,?,?)`,[command.code,command.name,command.active?1:0,command.trackingUrl]);
          return{id:String(created.insertId),status:command.active?"ACTIVE":"INACTIVE"};
        }catch(error){if((error as {code?:string}).code==="ER_DUP_ENTRY")throw new PurchaseError("CARRIER_CODE_EXISTS");throw error;}
      }
      case "receipt.correct-inspection":case "wov.correct-inspection":return correctPurchaseInspection(connection,this.env,actor,command);
      case "wov.dispatch":case "wov.return":return processWovLogistics(connection,this.env,actor,command);
      case "quotation.record":case "request.complete-price-check":case "request.complete-information":case "request.cancel-remainder":return processPurchase(connection,this.env,actor,command);
      case "request.accept":{
        const current=await currentBusinessActor(connection,this.env,actor.employeeId);
        if(current.role!=="KD"||current.divisionCode!=="PRC"||!current.permissions.includes("PURCHASE_ACCEPT"))throw new PurchaseError("PURCHASE_ACCEPT_FORBIDDEN",403);
        const reference={subjectType:command.subjectType,subjectId:command.subjectId};
        const document=await lockPurchaseApprovalDocument(connection,this.env,reference,actor);
        if(document.version!==command.expectedVersion)throw new PurchaseError("DOCUMENT_VERSION_CONFLICT");
        await assertPurchaseDocumentApproved(connection,this.env,reference);
        const table=this.p(command.subjectType==="PR"?"pur_pr_header":"vnd_wo_vendor");
        const header=await this.one(connection,`SELECT purchase_received_by,purchase_received_version FROM ${table} WHERE id=? FOR UPDATE`,[command.subjectId],"REQUEST_NOT_FOUND");
        if(header.purchase_received_by&&Number(header.purchase_received_version)!==document.version)throw new PurchaseError("PURCHASE_ACCEPTANCE_REVISION_REQUIRED");
        if(!header.purchase_received_by)await connection.execute(`UPDATE ${table} SET purchase_received_by=?,purchase_received_at=UTC_TIMESTAMP(3),purchase_received_version=?,status=IF(?='PR','HUNTING',status) WHERE id=?`,[actor.employeeId,document.version,command.subjectType,command.subjectId]);
        return{id:command.subjectId,status:"ACCEPTED_FOR_PROCESSING",version:document.version};
      }
      case "responsibility.set":{
        await assertPurchasingAssignee(connection,this.env,command.employeeId);assertUnique(command.scopeCodes);
        const sorted=[...command.scopeCodes].sort();
        for(const code of sorted)await this.one(connection,`SELECT code FROM ${this.p("pur_responsibility_scopes")} WHERE code=? AND is_active=1`,[code],"RESPONSIBILITY_NOT_FOUND");
        await connection.query(`SELECT id FROM ${this.p("pur_employee_responsibilities")} WHERE employee_id=? AND ended_at IS NULL ORDER BY id FOR UPDATE`,[command.employeeId]);
        await connection.execute(`UPDATE ${this.p("pur_employee_responsibilities")} SET ended_at=UTC_TIMESTAMP(3) WHERE employee_id=? AND ended_at IS NULL`,[command.employeeId]);
        for(const code of sorted)await connection.execute(`INSERT INTO ${this.p("pur_employee_responsibilities")} (id,employee_id,scope_code,started_at,assigned_by) VALUES (?,?,?,UTC_TIMESTAMP(3),?)`,[randomUUID(),command.employeeId,code,actor.employeeId]);
        return {id:command.employeeId,status:"MAPPED"};
      }
      case "assignment.set":{
        const current=await currentBusinessActor(connection,this.env,actor.employeeId);
        assertPurchasePermission(current.permissions,"PURCHASE_ASSIGN");
        await assertPurchasingAssignee(connection,this.env,command.employeeId,command.wovId?"WOV":command.role);
        if(command.wovId){
          const reference={subjectType:"WOV" as const,subjectId:command.wovId};
          await lockPurchaseApprovalDocument(connection,this.env,reference,actor);
          await assertPurchaseReceived(connection,this.env,reference);
          const header=await this.one(connection,`SELECT status FROM ${this.p("vnd_wo_vendor")} WHERE id=? FOR UPDATE`,[command.wovId],"WOV_NOT_FOUND");
          if(["COMPLETED","CLOSED","RECEIVED","CANCELLED","REJECTED"].includes(header.status))throw new PurchaseError("WOV_CLOSED");
          await connection.execute(`UPDATE ${this.p("vnd_wo_vendor_pic_assignments")} SET ended_at=UTC_TIMESTAMP(3),completion_result=COALESCE(?,completion_result) WHERE wov_id=? AND assignment_role=? AND ended_at IS NULL`,[command.completionResult??null,command.wovId,command.role]);
          const id=randomUUID();await connection.execute(`INSERT INTO ${this.p("vnd_wo_vendor_pic_assignments")} (id,wov_id,employee_id,assignment_role,assigned_by,assignment_reason) VALUES (?,?,?,?,?,?)`,[id,command.wovId,command.employeeId,command.role,actor.employeeId,command.assignmentReason??null]);
          return{id,status:"ASSIGNED"};
        }
        if(!command.prItemId)throw new PurchaseError("PR_ITEM_NOT_FOUND");
        const item=await this.one(connection,`SELECT i.*,h.status AS header_status FROM ${this.p("pur_pr_items")} i JOIN ${this.p("pur_pr_header")} h ON h.id=i.pr_id WHERE i.id=? FOR UPDATE`,[command.prItemId],"PR_ITEM_NOT_FOUND");
        if(item.completed_at||item.status==='CANCELLED'||["CANCELLED","REJECTED","ARRIVED"].includes(item.header_status))throw new PurchaseError("PR_CLOSED");
        await assertPurchaseReceived(connection,this.env,{subjectType:"PR",subjectId:String(item.pr_id)});
        await connection.execute(`UPDATE ${this.p("pur_pr_assignments")} SET ended_at=UTC_TIMESTAMP(3),completion_result=COALESCE(?,completion_result) WHERE pr_item_id=? AND assignment_role=? AND ended_at IS NULL`,[command.completionResult??null,command.prItemId,command.role]);
        const id=randomUUID();await connection.execute(`INSERT INTO ${this.p("pur_pr_assignments")} (id,pr_item_id,employee_id,assignment_role,assigned_by,started_at,assignment_reason) VALUES (?,?,?,?,?,UTC_TIMESTAMP(3),?)`,[id,command.prItemId,command.employeeId,command.role,actor.employeeId,command.assignmentReason??null]);
        return {id,status:"ASSIGNED"};
      }
      case "sourcing.record":{
        if(command.vendorId)await this.vendor(connection,command.vendorId);if(command.itemId)await this.master(connection,command.itemId);
        const item=await this.one(connection,`SELECT i.*,h.status AS header_status FROM ${this.p("pur_pr_items")} i JOIN ${this.p("pur_pr_header")} h ON h.id=i.pr_id WHERE i.id=? FOR UPDATE`,[command.prItemId],"PR_ITEM_NOT_FOUND");
        await lockPurchaseApprovalDocument(connection,this.env,{subjectType:"PR",subjectId:String(item.pr_id)},actor);
        if(item.completed_at||item.status==='CANCELLED'||["CANCELLED","REJECTED"].includes(item.header_status))throw new PurchaseError("PR_CLOSED");
        await assertPurchaseReceived(connection,this.env,{subjectType:"PR",subjectId:String(item.pr_id)});
        if(item.item_id&&command.itemId&&item.item_id!==command.itemId)throw new PurchaseError("PR_ITEM_IDENTITY_MISMATCH");
        if(!item.item_id&&command.itemId){
          await connection.execute(`UPDATE ${this.p("pur_pr_items")} SET item_id=? WHERE id=?`,[command.itemId,item.id]);
          await connection.execute(`UPDATE ${this.p("pur_pr_header")} SET document_version=document_version+1,acc_tracking='PENDING_ADV',submitted_by=NULL,submitted_at=NULL,purchase_received_by=NULL,purchase_received_at=NULL,purchase_received_version=NULL WHERE id=?`,[item.pr_id]);
        }
        if(command.quotationId){const quotation=await this.one(connection,`SELECT vendor_id,currency FROM ${this.p("pur_vendor_quotations")} WHERE id=? FOR SHARE`,[command.quotationId],"QUOTATION_NOT_FOUND");if(quotation.vendor_id!==command.vendorId||(command.currency!=null&&quotation.currency!==command.currency))throw new PurchaseError("QUOTATION_OFFER_MISMATCH");}
        const [assignments]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.p("pur_pr_assignments")} WHERE pr_item_id=? AND employee_id=? AND assignment_role='HUNTER' AND ended_at IS NULL`,[command.prItemId,actor.employeeId]);
        const id=randomUUID();await connection.execute(`INSERT INTO ${this.p("pur_pr_sourcing")} (id,pr_item_id,assignment_id,vendor_id,item_id,qty,unit_price,currency,notes,sourced_by,sourced_at,quotation_id,availability,lead_time_days,source_url) VALUES (?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),?,?,?,?)`,[id,command.prItemId,assignments[0]?.id??null,command.vendorId??null,command.itemId??item.item_id,command.qty??null,command.unitPrice??null,command.currency??null,command.notes,actor.employeeId,command.quotationId??null,command.availability??"UNKNOWN",command.leadTimeDays??null,command.sourceUrl??null]);
        return {id,status:"RECORDED"};
      }
      case "vendor.save":{
        const id=command.id??randomUUID(),current=command.id?await this.one(connection,`SELECT * FROM ${this.p("pur_vendors")} WHERE id=? FOR UPDATE`,[id],"VENDOR_NOT_FOUND"):null;
        const vendorType=command.vendorType??current?.vendor_type??"SUPPLIER";
        const suppliesGoods=command.suppliesGoods??(current?.supplies_goods==null?vendorType!=="BENGKEL_LUAR":Number(current.supplies_goods)===1);
        const providesServices=command.providesServices??(current?.provides_services==null?vendorType==="BENGKEL_LUAR":Number(current.provides_services)===1);
        if(!suppliesGoods&&!providesServices)throw new PurchaseError("VENDOR_CAPABILITY_REQUIRED");
        const profile=[vendorType,command.contactPhone===undefined?current?.contact_phone??null:command.contactPhone,command.address===undefined?current?.address??null:command.address,command.notes===undefined?current?.notes??null:command.notes,
          command.contactName===undefined?current?.contact_name??null:command.contactName,command.email===undefined?current?.email??null:command.email,command.suppliesGoods===undefined?current?.supplies_goods??null:command.suppliesGoods?1:0,command.providesServices===undefined?current?.provides_services??null:command.providesServices?1:0];
        if(command.id)await connection.execute(`UPDATE ${this.p("pur_vendors")} SET vendor_code=?,vendor_name=?,is_active=?,vendor_type=?,contact_phone=?,address=?,notes=?,contact_name=?,email=?,supplies_goods=?,provides_services=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[command.code,command.name,command.active?1:0,...profile,id]);
        else await connection.execute(`INSERT INTO ${this.p("pur_vendors")} (id,vendor_code,vendor_name,is_active,vendor_type,contact_phone,address,notes,contact_name,email,supplies_goods,provides_services,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,[id,command.code,command.name,command.active?1:0,...profile,actor.employeeId]);
        return {id,status:command.active?"ACTIVE":"INACTIVE"};
      }
      case "order.create":return this.createOrder(connection,actor,command);
      case "order.revise":return this.reviseOrder(connection,actor,command);
      case "order.release":{
        const order=await this.lockOrder(connection,command.poId);this.version(order,command.expectedVersion);
        if(!order.pending_revision_id)throw new PurchaseError("PO_REVISION_REQUIRED");
        const reference={subjectType:"PO_REVISION" as const,subjectId:String(order.pending_revision_id)};
        const doc=await lockPurchaseApprovalDocument(connection,this.env,reference);
        const result=await assertFinalApproval(connection,{...reference,documentVersion:doc.version,documentHash:documentHash(doc.document)},this.env);
        if(result.id!==command.approvalResultId)throw new PurchaseError("APPROVAL_RESULT_MISMATCH");
        if(order.order_method==="NORMAL"&&!order.po_number)throw new PurchaseError("PO_NUMBER_BEFORE_RELEASE_REQUIRED");
        await this.activateAllocations(connection,order,doc.document);
        await connection.execute(`UPDATE ${this.p("pur_po_header")} SET active_revision_id=pending_revision_id,pending_revision_id=NULL,document_status=IF(purchased_at IS NULL,'RELEASED','PURCHASED'),released_at=UTC_TIMESTAMP(3),updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[order.id]);
        return {id:String(order.id),status:order.purchased_at?"PURCHASED":"RELEASED",version:Number(order.document_version)};
      }
      case "order.purchase":{
        const order=await this.lockOrder(connection,command.poId);this.version(order,command.expectedVersion);
        if(order.document_status!=="RELEASED"||!order.active_revision_id||order.pending_revision_id)throw new PurchaseError("PO_NOT_RELEASED");
        await connection.execute(`UPDATE ${this.p("pur_po_header")} SET purchased_at=?,document_status='PURCHASED',updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[sqlDate(command.purchasedAt),order.id]);
        return {id:String(order.id),status:"PURCHASED",version:Number(order.document_version)};
      }
      case "order.number":{
        const order=await this.lockOrder(connection,command.poId);
        if(order.po_number&&order.po_number!==command.poNumber)throw new PurchaseError("PO_NUMBER_IMMUTABLE");
        if(order.order_method!=="EMERGENCY"&&!order.po_number&&order.document_status!=="DRAFT")throw new PurchaseError("PO_NUMBER_BEFORE_RELEASE_REQUIRED");
        await connection.execute(`UPDATE ${this.p("pur_po_header")} SET po_number=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[command.poNumber,order.id]);
        return {id:String(order.id),status:String(order.document_status)};
      }
      case "shipment.create":return this.shipment(connection,actor,command);
      case "shipment.track":return this.trackShipment(connection,actor,command);
      case "receipt.create":return this.receipt(connection,actor,command);
      case "receipt.inspect":return this.inspectReceipt(connection,actor,command);
      case "handover.create":return this.handover(connection,actor,command);
      case "return.create":return this.returnGoods(connection,actor,command);
      case "wov.assign":return this.assignWov(connection,actor,command);
      case "wov.release":{
        const reference={subjectType:"WOV_ASSIGNMENT" as const,subjectId:command.assignmentId};
        const doc=await lockPurchaseApprovalDocument(connection,this.env,reference);
        if(doc.version!==command.expectedVersion)throw new PurchaseError("DOCUMENT_VERSION_CONFLICT");
        const result=await assertFinalApproval(connection,{...reference,documentVersion:doc.version,documentHash:documentHash(doc.document)},this.env);
        if(result.id!==command.approvalResultId)throw new PurchaseError("APPROVAL_RESULT_MISMATCH");
        const assignment=await this.one(connection,`SELECT * FROM ${this.p("vnd_wo_vendor_assignments")} WHERE id=? FOR UPDATE`,[command.assignmentId],"WOV_ASSIGNMENT_NOT_FOUND");
        if(assignment.status!=="DRAFT")throw new PurchaseError("WOV_ASSIGNMENT_NOT_DRAFT");
        await connection.execute(`UPDATE ${this.p("vnd_wo_vendor_assignments")} SET status='RELEASED',updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[assignment.id]);
        return {id:String(assignment.id),status:"RELEASED",version:doc.version};
      }
      case "wov.cycle":return this.wovCycle(connection,actor,command);
      case "wov.inspect":return this.inspectWov(connection,actor,command);
    }
  }
  private version(row:RowDataPacket,expected:number){if(Number(row.document_version)!==expected)throw new PurchaseError("DOCUMENT_VERSION_CONFLICT");}
  private lockOrder(connection:PoolConnection,id:string){return this.one(connection,`SELECT * FROM ${this.p("pur_po_header")} WHERE id=? FOR UPDATE`,[id],"PO_NOT_FOUND");}
  private async createOrder(connection:PoolConnection,actor:AuthUser,command:Command<"order.create">){
    await this.vendor(connection,command.vendorId);const id=randomUUID();
    await connection.execute(`INSERT INTO ${this.p("pur_po_header")} (id,vendor_id,currency,order_method,document_version,document_status,maker_id,created_at,updated_at) VALUES (?,?,?,?,1,'DRAFT',?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,[id,command.vendorId,command.currency,command.method,actor.employeeId]);
    const order=await this.lockOrder(connection,id);await this.writeRevision(connection,actor,order,command.items,"Initial order");
    return {id,status:"DRAFT",version:1};
  }
  private async reviseOrder(connection:PoolConnection,actor:AuthUser,command:Command<"order.revise">){
    const order=await this.lockOrder(connection,command.poId);this.version(order,command.expectedVersion);
    if(order.document_status==="CLOSED")throw new PurchaseError("PO_CLOSED");
    order.document_version=Number(order.document_version)+1;
    await connection.execute(`UPDATE ${this.p("pur_po_header")} SET document_version=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[order.document_version,order.id]);
    await this.writeRevision(connection,actor,order,command.items,command.reason);
    return {id:String(order.id),status:"DRAFT_REVISION",version:Number(order.document_version)};
  }
  private async writeRevision(connection:PoolConnection,actor:AuthUser,order:RowDataPacket,lines:PurchaseOrderLine[],reason:string){
    assertUnique(lines.filter(l=>l.poItemId).map(l=>l.poItemId!));
    const [previous]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.p("pur_po_items")} WHERE po_id=? ORDER BY id FOR UPDATE`,[order.id]);
    const ids=new Set(previous.map(l=>String(l.id)));
    const newLines=lines.map(l=>({...l,poItemId:l.poItemId??randomUUID()}));
    const masters=new Map<string,RowDataPacket>();
    for(const line of newLines){
      masters.set(line.itemId,await this.master(connection,line.itemId,line.uom));assertUnique(line.allocations.map(a=>a.prItemId));
      if(line.poItemId&&ids.has(line.poItemId)){
        const prior=previous.find(l=>l.id===line.poItemId)!;
        if(prior.item_id!==line.itemId||prior.uom!==line.uom)throw new PurchaseError("PO_LINE_IDENTITY_IMMUTABLE");
      }else if(lines.some(l=>l.poItemId===line.poItemId))throw new PurchaseError("PO_LINE_NOT_FOUND",404);
      const [receipts]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(received_qty),0)-COALESCE((SELECT SUM(r.qty) FROM ${this.p("pur_return_items")} r JOIN ${this.p("pur_gr_items")} g ON g.id=r.gr_item_id WHERE g.po_item_id=? AND r.resolution='REPLACE'),0) AS qty FROM ${this.p("pur_gr_items")} WHERE po_item_id=?`,[line.poItemId,line.poItemId]);
      if(q(receipts[0].qty)>q(line.qty))throw new PurchaseError("PO_REVISION_BELOW_RECEIVED");
      const [shipped]=await connection.query<RowDataPacket[]>(`SELECT GREATEST(0,COALESCE(SUM(qty),0)-COALESCE((SELECT SUM(r.qty) FROM ${this.p("pur_return_items")} r JOIN ${this.p("pur_gr_items")} g ON g.id=r.gr_item_id WHERE g.po_item_id=? AND r.resolution='REPLACE'),0)) qty FROM ${this.p("pur_shipment_items")} WHERE po_item_id=?`,[line.poItemId,line.poItemId]);
      if(q(shipped[0].qty)>q(line.qty))throw new PurchaseError("PO_REVISION_BELOW_SHIPPED");
      if(q(line.allocations.reduce((sum,a)=>formatQuantity(q(sum)+q(a.qty)),"0"))>q(line.qty))throw new PurchaseError("PO_ALLOCATION_EXCEEDS_LINE");
    }
    for(const old of previous.filter(l=>!newLines.some(n=>n.poItemId===l.id))){
      const [used]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.p("pur_gr_items")} WHERE po_item_id=? LIMIT 1`,[old.id]);
      if(used.length)throw new PurchaseError("PO_RECEIVED_LINE_CANNOT_REMOVE");
      const [shipped]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.p("pur_shipment_items")} WHERE po_item_id=? LIMIT 1`,[old.id]);
      if(shipped.length)throw new PurchaseError("PO_SHIPPED_LINE_CANNOT_REMOVE");
    }
    // Serializing PR rows prevents separate orders from allocating the same outstanding demand.
    const prIds=[...new Set(newLines.flatMap(l=>l.allocations.map(a=>a.prItemId)))].sort();
    const prRows=new Map<string,RowDataPacket>();
    for(const id of prIds){
      const item=await this.one(connection,`SELECT * FROM ${this.p("pur_pr_items")} WHERE id=? FOR UPDATE`,[id],"PR_ITEM_NOT_FOUND");
      await assertPurchaseReceived(connection,this.env,{subjectType:"PR",subjectId:String(item.pr_id)});if(item.completed_at)throw new PurchaseError("PR_CLOSED");prRows.set(id,item);
    }
    for(const id of prIds){
      const item=prRows.get(id)!;const allocated=newLines.flatMap(l=>l.allocations.filter(a=>a.prItemId===id).map(a=>({line:l,allocation:a})));
      for(const entry of allocated)if(item.item_id!==entry.line.itemId||item.uom!==entry.line.uom)throw new PurchaseError("PR_PO_IDENTITY_MISMATCH");
      const [other]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(a.qty-a.cancelled_qty),0) AS qty FROM ${this.p("pur_pr_po_allocations")} a JOIN ${this.p("pur_po_items")} i ON i.id=a.po_item_id WHERE a.pr_item_id=? AND i.po_id<>?`,[id,order.id]);
      const desired=allocated.reduce((sum,a)=>sum+q(a.allocation.qty),0n);
      if(q(other[0].qty)+desired>q(item.qty)-q(item.cancelled_qty))throw new PurchaseError("PR_OVERALLOCATED");
    }
    await connection.execute(`UPDATE ${this.p("pur_po_items")} SET is_active=0 WHERE po_id=?`,[order.id]);
    const snapshotLines=[];
    for(const line of newLines){
      await connection.execute(`INSERT INTO ${this.p("pur_po_items")} (id,po_id,item_id,qty,unit_price,uom,is_active) VALUES (?,?,?,?,?,?,1) ON DUPLICATE KEY UPDATE qty=VALUES(qty),unit_price=VALUES(unit_price),is_active=1`,[line.poItemId,order.id,line.itemId,line.qty,line.unitPrice,line.uom]);
      const [existing]=await connection.query<RowDataPacket[]>(`SELECT a.*,COALESCE((SELECT SUM(g.qty-g.returned_qty) FROM ${this.p("pur_gr_allocations")} g WHERE g.pr_po_allocation_id=a.id),0) AS received FROM ${this.p("pur_pr_po_allocations")} a WHERE a.po_item_id=? ORDER BY a.id FOR UPDATE`,[line.poItemId]);
      for(const old of existing){const desired=line.allocations.find(a=>a.prItemId===old.pr_item_id);if(q(old.received)>q(desired?.qty??"0"))throw new PurchaseError("PO_ALLOCATION_BELOW_RECEIVED");}
      const master=masters.get(line.itemId)!;
      snapshotLines.push({poItemId:line.poItemId,itemId:line.itemId,itemName:String(master.item_name),partNumber:master.part_number??null,brandName:master.brand_name??null,specification:master.specification??null,description:master.description??null,qty:formatQuantity(q(line.qty)),unitPrice:formatQuantity(q(line.unitPrice)),uom:line.uom,allocations:[...line.allocations].sort((a,b)=>a.prItemId.localeCompare(b.prItemId)).map(a=>({prItemId:a.prItemId,qty:formatQuantity(q(a.qty))}))});
    }
    const revisionId=randomUUID();const snapshot={type:"PO_REVISION",poId:String(order.id),version:Number(order.document_version),vendorId:String(order.vendor_id),currency:String(order.currency),method:String(order.order_method),reason,items:snapshotLines.sort((a,b)=>a.poItemId.localeCompare(b.poItemId))};
    await connection.execute(`INSERT INTO ${this.p("pur_po_revisions")} (id,po_id,version_number,document_hash,snapshot_json,reason,created_by,created_at) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,[revisionId,order.id,order.document_version,documentHash(snapshot),JSON.stringify(snapshot),reason,actor.employeeId]);
    for(const line of snapshotLines)await connection.execute(`INSERT INTO ${this.p("pur_po_revision_items")} (id,revision_id,po_item_id,item_id,qty,unit_price,uom) VALUES (?,?,?,?,?,?,?)`,[randomUUID(),revisionId,line.poItemId,line.itemId,line.qty,line.unitPrice,line.uom]);
    await connection.execute(`UPDATE ${this.p("pur_po_header")} SET pending_revision_id=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[revisionId,order.id]);
  }
  private async activateAllocations(connection:PoolConnection,order:RowDataPacket,document:unknown){
    const snapshot=document as {items:Array<{poItemId:string;itemId:string;uom:string;allocations:Array<{prItemId:string;qty:string}>}>};
    if(!snapshot?.items?.length)throw new PurchaseError("PO_REVISION_INVALID");
    const prIds=[...new Set(snapshot.items.flatMap(line=>line.allocations.map(a=>a.prItemId)))].sort();
    for(const id of prIds){
      const item=await this.one(connection,`SELECT * FROM ${this.p("pur_pr_items")} WHERE id=? FOR UPDATE`,[id],"PR_ITEM_NOT_FOUND");
      await assertPurchaseReceived(connection,this.env,{subjectType:"PR",subjectId:String(item.pr_id)});
      if(item.completed_at)throw new PurchaseError("PR_CLOSED");
      const desired=snapshot.items.flatMap(line=>line.allocations.filter(a=>a.prItemId===id).map(a=>({line,allocation:a})));
      if(desired.some(a=>a.line.itemId!==item.item_id||a.line.uom!==item.uom))throw new PurchaseError("PR_PO_IDENTITY_MISMATCH");
      const [other]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(a.qty-a.cancelled_qty),0) AS qty FROM ${this.p("pur_pr_po_allocations")} a JOIN ${this.p("pur_po_items")} i ON i.id=a.po_item_id WHERE a.pr_item_id=? AND i.po_id<>?`,[id,order.id]);
      if(q(other[0].qty)+desired.reduce((sum,a)=>sum+q(a.allocation.qty),0n)>q(item.qty)-q(item.cancelled_qty))throw new PurchaseError("PR_OVERALLOCATED");
    }
    const [existing]=await connection.query<RowDataPacket[]>(`SELECT a.*,COALESCE((SELECT SUM(g.qty-g.returned_qty) FROM ${this.p("pur_gr_allocations")} g WHERE g.pr_po_allocation_id=a.id),0) AS received FROM ${this.p("pur_pr_po_allocations")} a JOIN ${this.p("pur_po_items")} i ON i.id=a.po_item_id WHERE i.po_id=? ORDER BY a.id FOR UPDATE`,[order.id]);
    for(const old of existing){const wanted=snapshot.items.find(l=>l.poItemId===old.po_item_id)?.allocations.find(a=>a.prItemId===old.pr_item_id);if(q(old.received)>q(wanted?.qty??"0"))throw new PurchaseError("PO_ALLOCATION_BELOW_RECEIVED");if(!wanted)await connection.execute(`UPDATE ${this.p("pur_pr_po_allocations")} SET cancelled_qty=qty WHERE id=?`,[old.id]);}
    for(const line of snapshot.items)for(const allocation of line.allocations)await connection.execute(`INSERT INTO ${this.p("pur_pr_po_allocations")} (id,pr_item_id,po_item_id,qty,cancelled_qty) VALUES (?,?,?,?,0) ON DUPLICATE KEY UPDATE qty=VALUES(qty),cancelled_qty=0`,[randomUUID(),allocation.prItemId,line.poItemId,allocation.qty]);
  }
  private async approvedLine(connection:PoolConnection,id:string){
    const line=await this.one(connection,`SELECT r.*,h.id AS po_id,h.document_status,h.active_revision_id FROM ${this.p("pur_po_items")} i JOIN ${this.p("pur_po_header")} h ON h.id=i.po_id JOIN ${this.p("pur_po_revision_items")} r ON r.revision_id=h.active_revision_id AND r.po_item_id=i.id WHERE i.id=? FOR UPDATE`,[id],"APPROVED_PO_LINE_NOT_FOUND");
    if(line.document_status!=="PURCHASED")throw new PurchaseError("PO_NOT_PURCHASED");
    return line;
  }
  private async shipment(connection:PoolConnection,actor:AuthUser,command:Command<"shipment.create">){
    assertUnique(command.items.map(i=>i.poItemId));const id=randomUUID();
    const carrier=command.carrierId?await this.one(connection,`SELECT name FROM ${this.p("pur_carriers")} WHERE id=? AND is_active=1 FOR SHARE`,[command.carrierId],"CARRIER_NOT_ACTIVE"):null;
    await connection.execute(`INSERT INTO ${this.p("pur_shipments")} (id,carrier_id,carrier_name,tracking_number,origin,destination,estimated_departure,estimated_arrival,shipment_status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,'IN_TRANSIT',?,UTC_TIMESTAMP(3))`,[id,command.carrierId??null,carrier?.name??command.carrierName,command.trackingNumber??null,command.origin??null,command.destination??null,command.estimatedDeparture??null,command.estimatedArrival,actor.employeeId]);
    await connection.execute(`INSERT INTO ${this.p("pur_shipment_events")} (id,shipment_id,status,occurred_at,notes,created_by) VALUES (?,?,'IN_TRANSIT',UTC_TIMESTAMP(3),'Pengiriman dicatat',?)`,[randomUUID(),id,actor.employeeId]);
    for(const item of [...command.items].sort((a,b)=>a.poItemId.localeCompare(b.poItemId))){
      const line=await this.approvedLine(connection,item.poItemId);
      const [previous]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(qty),0)-COALESCE((SELECT SUM(r.qty) FROM ${this.p("pur_return_items")} r JOIN ${this.p("pur_gr_items")} g ON g.id=r.gr_item_id WHERE g.po_item_id=? AND r.resolution='REPLACE'),0) AS qty FROM ${this.p("pur_shipment_items")} WHERE po_item_id=?`,[item.poItemId,item.poItemId]);
      assertQuantityWithin(item.qty,formatQuantity(q(line.qty)-q(previous[0].qty)),"SHIPMENT_QUANTITY_EXCEEDED");
      await connection.execute(`INSERT INTO ${this.p("pur_shipment_items")} (id,shipment_id,po_item_id,po_revision_item_id,qty) VALUES (?,?,?,?,?)`,[randomUUID(),id,item.poItemId,line.id,item.qty]);
    }
    return {id,status:"IN_TRANSIT"};
  }
  private async trackShipment(connection:PoolConnection,actor:AuthUser,command:Command<"shipment.track">){
    const shipment=await this.one(connection,`SELECT * FROM ${this.p("pur_shipments")} WHERE id=? FOR UPDATE`,[command.shipmentId],"SHIPMENT_NOT_FOUND");
    if(Number(shipment.document_version)!==command.expectedVersion)throw new PurchaseError("DOCUMENT_VERSION_CONFLICT");
    const [events]=await connection.query<RowDataPacket[]>(`SELECT MAX(occurred_at) last_event FROM ${this.p("pur_shipment_events")} WHERE shipment_id=?`,[shipment.id]);
    if(new Date(command.occurredAt).getTime()>Date.now()+1000||events[0].last_event&&new Date(command.occurredAt)<new Date(events[0].last_event))throw new PurchaseError("SHIPMENT_EVENT_TIME_INVALID");
    await connection.execute(`INSERT INTO ${this.p("pur_shipment_events")} (id,shipment_id,status,occurred_at,notes,created_by) VALUES (?,?,?,?,?,?)`,[randomUUID(),shipment.id,command.status,sqlDate(command.occurredAt),command.notes,actor.employeeId]);
    await connection.execute(`UPDATE ${this.p("pur_shipments")} SET shipment_status=?,document_version=document_version+1 WHERE id=?`,[command.status,shipment.id]);
    return{id:String(shipment.id),status:command.status,version:Number(shipment.document_version)+1};
  }
  private async receipt(connection:PoolConnection,actor:AuthUser,command:Command<"receipt.create">){
    assertUnique(command.items.map(i=>i.poItemId));const order=await this.lockOrder(connection,command.poId);
    if(order.document_status!=="PURCHASED"||!order.active_revision_id)throw new PurchaseError("PO_NOT_PURCHASED");
    const id=randomUUID(),number=`GR-${id}`;
    await connection.execute(`INSERT INTO ${this.p("pur_gr_header")} (id,po_id,gr_number,created_by,created_at,status) VALUES (?,?,?,?,UTC_TIMESTAMP(3),'POSTED')`,[id,order.id,number,actor.employeeId]);
    for(const item of [...command.items].sort((a,b)=>a.poItemId.localeCompare(b.poItemId))){
      let line=await this.approvedLine(connection,item.poItemId);if(line.po_id!==order.id)throw new PurchaseError("GR_PO_MISMATCH");
      const [previous]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(g.received_qty),0)-COALESCE((SELECT SUM(r.qty) FROM ${this.p("pur_return_items")} r JOIN ${this.p("pur_gr_items")} x ON x.id=r.gr_item_id WHERE x.po_item_id=? AND r.resolution='REPLACE'),0) AS qty FROM ${this.p("pur_gr_items")} g WHERE g.po_item_id=?`,[item.poItemId,item.poItemId]);
      assertQuantityWithin(item.qty,formatQuantity(q(line.qty)-q(previous[0].qty)),"GR_QUANTITY_EXCEEDED");
      let expected=q(line.qty)-q(previous[0].qty);
      if(item.shipmentItemId){
        const shipment=await this.one(connection,`SELECT * FROM ${this.p("pur_shipment_items")} WHERE id=? FOR UPDATE`,[item.shipmentItemId],"SHIPMENT_ITEM_NOT_FOUND");
        if(shipment.po_item_id!==item.poItemId)throw new PurchaseError("GR_SHIPMENT_MISMATCH");
        if(shipment.po_revision_item_id){
          line=await this.one(connection,`SELECT i.*,r.po_id FROM ${this.p("pur_po_revision_items")} i JOIN ${this.p("pur_po_revisions")} r ON r.id=i.revision_id WHERE i.id=? AND i.po_item_id=? AND r.po_id=? FOR SHARE`,[shipment.po_revision_item_id,item.poItemId,order.id],"GR_SHIPMENT_REVISION_MISMATCH");
        }
        const [received]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(received_qty),0) qty FROM ${this.p("pur_gr_items")} WHERE shipment_item_id=?`,[shipment.id]);
        assertQuantityWithin(item.qty,formatQuantity(q(shipment.qty)-q(received[0].qty)),"GR_SHIPMENT_QUANTITY_EXCEEDED");
        expected=q(shipment.qty)-q(received[0].qty);
      }
      const receivedItemId=item.receivedItemId??String(line.item_id),wrongSku=receivedItemId!==line.item_id;
      if((q(item.qty)<expected||wrongSku)&&!item.discrepancyNotes)throw new PurchaseError("GR_DISCREPANCY_NOTES_REQUIRED",400);
      if(wrongSku){const actual=await this.one(connection,`SELECT uom FROM ${this.w("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`,[receivedItemId],"ITEM_NOT_FOUND");if(String(actual.uom).trim().toUpperCase()!==String(line.uom).trim().toUpperCase())throw new PurchaseError("GR_DISCREPANCY_UOM_MISMATCH",400);}
      const received=await preparePhysicalReceipt(connection,this.env,actor.employeeId,receivedItemId,item.qty,item.physicalItems);
      for(const physical of received){
        const grItemId=randomUUID();
        const movement=await this.post(connection,actor,command,"PURCHASE_RECEIPT",[{itemId:receivedItemId,quantity:physical.quantity,presenceMove:physical.presenceMove,destination:{locationId:item.locationId,ownerPartyId:item.ownerPartyId,custodianPartyId:item.custodianPartyId,conditionCode:item.conditionCode,availabilityState:"HOLD",...(physical.inventoryItemId?{inventoryItemId:physical.inventoryItemId}:{})}}],grItemId);
        const balanceId=movement.items[0].destinationBalanceId;if(!balanceId)throw new PurchaseError("GR_BALANCE_REQUIRED");
        await connection.execute(`INSERT INTO ${this.p("pur_gr_items")} (id,gr_id,po_item_id,po_revision_item_id,item_id,received_qty,balance_id,document_version,shipment_item_id,discrepancy_notes,receipt_movement_item_id) VALUES (?,?,?,?,?,?,?,1,?,?,?)`,[grItemId,id,item.poItemId,line.id,receivedItemId,physical.quantity,balanceId,item.shipmentItemId??null,item.discrepancyNotes??null,movement.items[0].movementItemId]);
        if(wrongSku)continue;
        const [allocations]=await connection.query<RowDataPacket[]>(`SELECT a.*,COALESCE((SELECT SUM(g.qty-g.returned_qty) FROM ${this.p("pur_gr_allocations")} g WHERE g.pr_po_allocation_id=a.id),0) AS received FROM ${this.p("pur_pr_po_allocations")} a WHERE a.po_item_id=? AND a.qty>a.cancelled_qty ORDER BY a.pr_item_id,a.id FOR UPDATE`,[item.poItemId]);
        let remaining=q(physical.quantity);
        for(const allocation of allocations){const outstanding=q(allocation.qty)-q(allocation.cancelled_qty)-q(allocation.received);const amount=remaining<outstanding?remaining:outstanding;if(amount<=0n)continue;await connection.execute(`INSERT INTO ${this.p("pur_gr_allocations")} (id,gr_item_id,pr_po_allocation_id,qty) VALUES (?,?,?,?)`,[randomUUID(),grItemId,allocation.id,formatQuantity(amount)]);remaining-=amount;}
      }
    }
    await this.refreshPrStatus(connection,command.items.map(i=>i.poItemId));
    return {id,status:"POSTED"};
  }
  private async inspectReceipt(connection:PoolConnection,actor:AuthUser,command:Command<"receipt.inspect">){
    actor=await currentPurchaseQcActor(connection,actor.employeeId,"QC_SUBMIT");
    const item=await this.one(connection,`SELECT * FROM ${this.p("pur_gr_items")} WHERE id=? FOR UPDATE`,[command.grItemId],"GR_ITEM_NOT_FOUND");
    await assertReceiptQcScope(connection,this.env,actor,String(item.id));
    if(q(command.acceptedQty)>0n){const expected=await this.one(connection,`SELECT item_id FROM ${this.p("pur_po_revision_items")} WHERE id=?`,[item.po_revision_item_id],"PO_ITEM_NOT_FOUND");if(expected.item_id!==item.item_id)throw new PurchaseError("GR_WRONG_SKU_ACCEPTANCE_FORBIDDEN");}
    inspectionQuantities(command.acceptedQty,command.rejectedQty,formatQuantity(q(item.received_qty)-q(item.accepted_qty)-q(item.rejected_qty)));
    const balance=await this.balance(connection,String(item.balance_id));
    if(balance.inventory_item_id&&q(command.acceptedQty)>0n&&q(command.rejectedQty)>0n)throw new PurchaseError("PURCHASE_PHYSICAL_SPLIT_QC_FORBIDDEN",400);
    const accepted=q(command.acceptedQty)>0n?await this.post(connection,actor,command,"QC_DISPOSITION",[{itemId:String(item.item_id),quantity:command.acceptedQty,sourceBalanceId:balance.id,presenceMove:receiptPresenceMove(balance,command.acceptedQty),destination:{...positionFromBalance(balance),availabilityState:"PENDING_HANDOVER"}}],"accepted"):null;
    const rejected=q(command.rejectedQty)>0n?await this.post(connection,actor,command,"QC_DISPOSITION",[{itemId:String(item.item_id),quantity:command.rejectedQty,sourceBalanceId:balance.id,presenceMove:receiptPresenceMove(balance,command.rejectedQty),destination:{...positionFromBalance(balance),availabilityState:"UNVERIFIED"}}],"rejected"):null;
    const postings:InspectionPostingReference[]=[];
    if(accepted)postings.push({movementId:accepted.movementId,disposition:"ACCEPTED"});
    if(rejected)postings.push({movementId:rejected.movementId,disposition:"REJECTED"});
    await recordPurchaseInspection(connection,this.env,actor.employeeId,{grItemId:String(item.id)},command.acceptedQty,command.rejectedQty,command.notes,postings);
    await connection.execute(`UPDATE ${this.p("pur_gr_items")} SET accepted_qty=accepted_qty+?,rejected_qty=rejected_qty+?,accepted_balance_id=COALESCE(?,accepted_balance_id),rejected_balance_id=COALESCE(?,rejected_balance_id),document_version=document_version+1 WHERE id=?`,[command.acceptedQty,command.rejectedQty,accepted?.items[0].destinationBalanceId??null,rejected?.items[0].destinationBalanceId??null,item.id]);
    return {id:String(item.id),status:q(item.received_qty)===q(item.accepted_qty)+q(item.rejected_qty)+q(command.acceptedQty)+q(command.rejectedQty)?"INSPECTED":"PARTIAL_QC"};
  }
  private async handover(connection:PoolConnection,actor:AuthUser,command:Command<"handover.create">){
    await this.employee(connection,command.recipientEmployeeId);assertUnique(command.items.map(i=>i.grItemId));const id=randomUUID();
    await connection.execute(`INSERT INTO ${this.p("pur_handover_header")} (id,recipient_employee_id,created_by,created_at,status) VALUES (?,?,?,UTC_TIMESTAMP(3),'POSTED')`,[id,command.recipientEmployeeId,actor.employeeId]);
    for(const input of [...command.items].sort((a,b)=>a.grItemId.localeCompare(b.grItemId))){
      const item=await this.one(connection,`SELECT * FROM ${this.p("pur_gr_items")} WHERE id=? FOR UPDATE`,[input.grItemId],"GR_ITEM_NOT_FOUND");
      assertQuantityWithin(input.qty,formatQuantity(q(item.accepted_qty)-q(item.handed_qty)-q(item.accepted_returned_qty)),"HANDOVER_QUANTITY_EXCEEDED");
      const party=await this.one(connection,`SELECT employee_id FROM ${this.w("wh_inventory_parties")} WHERE id=? AND is_active=1`,[input.custodianPartyId],"INVENTORY_PARTY_NOT_FOUND");
      if(party.employee_id!==command.recipientEmployeeId)throw new PurchaseError("HANDOVER_RECIPIENT_CUSTODY_MISMATCH");
      const balance=await this.balance(connection,String(item.accepted_balance_id));
      const movement=await this.post(connection,actor,command,"HANDOVER",[{itemId:String(item.item_id),quantity:input.qty,sourceBalanceId:balance.id,presenceMove:receiptPresenceMove(balance,input.qty),destination:{...positionFromBalance(balance),availabilityState:"AVAILABLE",locationId:input.locationId,custodianPartyId:input.custodianPartyId}}],String(item.id));
      await connection.execute(`UPDATE ${this.p("pur_gr_items")} SET handed_qty=handed_qty+? WHERE id=?`,[input.qty,item.id]);
      const [allocations]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.p("pur_gr_allocations")} WHERE gr_item_id=? ORDER BY id FOR UPDATE`,[item.id]);
      let remaining=q(input.qty);
      for(const allocation of allocations){const outstanding=q(allocation.qty)-q(allocation.handed_qty)-q(allocation.returned_qty);const amount=remaining<outstanding?remaining:outstanding;if(amount<=0n)continue;await connection.execute(`UPDATE ${this.p("pur_gr_allocations")} SET handed_qty=handed_qty+? WHERE id=?`,[formatQuantity(amount),allocation.id]);await connection.execute(`INSERT INTO ${this.p("pur_handover_items")} (id,handover_id,gr_item_id,gr_allocation_id,qty,movement_item_id) VALUES (?,?,?,?,?,?)`,[randomUUID(),id,item.id,allocation.id,formatQuantity(amount),movement.items[0].movementItemId]);remaining-=amount;}
      if(remaining>0n)await connection.execute(`INSERT INTO ${this.p("pur_handover_items")} (id,handover_id,gr_item_id,gr_allocation_id,qty,movement_item_id) VALUES (?,?,?,NULL,?,?)`,[randomUUID(),id,item.id,formatQuantity(remaining),movement.items[0].movementItemId]);
    }
    return {id,status:"POSTED"};
  }
  private async returnGoods(connection:PoolConnection,actor:AuthUser,command:Command<"return.create">){
    assertUnique(command.items.map(i=>i.grItemId));const id=randomUUID(),poItemIds:string[]=[],locked=new Map<string,RowDataPacket>();
    for(const input of [...command.items].sort((a,b)=>a.grItemId.localeCompare(b.grItemId))){
      const item=await this.one(connection,`SELECT g.*,(SELECT o.vendor_id FROM ${this.p("pur_gr_header")} h JOIN ${this.p("pur_po_header")} o ON o.id=h.po_id WHERE h.id=g.gr_id) vendor_id FROM ${this.p("pur_gr_items")} g WHERE g.id=? FOR UPDATE`,[input.grItemId],"GR_ITEM_NOT_FOUND");
      locked.set(input.grItemId,item);
    }
    if(new Set([...locked.values()].map(item=>item.vendor_id)).size!==1||[...locked.values()].some(item=>!item.vendor_id))throw new PurchaseError("RETURN_VENDOR_MISMATCH");
    await connection.execute(`INSERT INTO ${this.p("pur_return_header")} (id,reason,created_by,created_at,status) VALUES (?,?,?,UTC_TIMESTAMP(3),'POSTED')`,[id,command.reason,actor.employeeId]);
    for(const input of [...command.items].sort((a,b)=>a.grItemId.localeCompare(b.grItemId))){
      const item=locked.get(input.grItemId)!;
      poItemIds.push(String(item.po_item_id));
      const accepted=input.disposition==="ACCEPTED";
      assertQuantityWithin(input.qty,formatQuantity(q(accepted?item.accepted_qty:item.rejected_qty)-q(accepted?item.accepted_returned_qty:item.rejected_returned_qty)),"RETURN_QUANTITY_EXCEEDED");
      const lineage=await prepareReturnLineage(connection,this.env,item,input.sourceBalanceId,input.qty,accepted);
      const balance=await this.balance(connection,input.sourceBalanceId);if(balance.item_id!==item.item_id)throw new PurchaseError("RETURN_ITEM_MISMATCH");
      const movement=await this.post(connection,actor,command,"PURCHASE_RETURN",[{itemId:String(item.item_id),quantity:input.qty,sourceBalanceId:balance.id,presenceMove:receiptPresenceMove(balance,input.qty)}],String(item.id));
      const fromHandover=lineage.fromHandover;
      if(fromHandover&&q(input.qty)>q(item.handed_qty))throw new PurchaseError("RETURN_HANDED_QUANTITY_EXCEEDED");
      if(fromHandover)await connection.execute(`UPDATE ${this.p("pur_gr_items")} SET handed_qty=handed_qty-? WHERE id=? AND handed_qty>=?`,[input.qty,item.id,input.qty]);
      await connection.execute(`UPDATE ${this.p("pur_gr_items")} SET ${accepted?"accepted_returned_qty":"rejected_returned_qty"}=${accepted?"accepted_returned_qty":"rejected_returned_qty"}+? WHERE id=?`,[input.qty,item.id]);
      for(const segment of lineage.segments){
        await connection.execute(`INSERT INTO ${this.p("pur_return_items")} (id,return_id,gr_item_id,qty,disposition,resolution,source_balance_id,movement_item_id,gr_allocation_id) VALUES (?,?,?,?,?,?,?,?,?)`,[randomUUID(),id,item.id,segment.quantity,input.disposition,input.resolution,input.sourceBalanceId,movement.items[0].movementItemId,segment.allocation?.id??null]);
        if(segment.allocation){
          await connection.execute(`UPDATE ${this.p("pur_gr_allocations")} SET returned_qty=returned_qty+?,handed_qty=handed_qty-? WHERE id=?`,[segment.quantity,fromHandover?segment.quantity:"0",segment.allocation.id]);
          if(input.resolution!=="REPLACE")await connection.execute(`UPDATE ${this.p("pur_pr_po_allocations")} SET cancelled_qty=cancelled_qty+? WHERE id=?`,[segment.quantity,segment.allocation.pr_po_allocation_id]);
        }
      }
    }
    await this.refreshPrStatus(connection,[...new Set(poItemIds)]);
    return {id,status:"POSTED"};
  }
  private async assignWov(connection:PoolConnection,actor:AuthUser,command:Command<"wov.assign">){
    await this.vendor(connection,command.vendorId);assertUnique(command.items.map(i=>i.wovItemId));
    await assertPurchaseReceived(connection,this.env,{subjectType:"WOV",subjectId:command.wovId});
    const id=randomUUID(),details=[];
    for(const input of [...command.items].sort((a,b)=>a.wovItemId.localeCompare(b.wovItemId))){
      const item=await this.one(connection,`SELECT * FROM ${this.p("vnd_wo_vendor_items")} WHERE id=? AND wov_id=? FOR UPDATE`,[input.wovItemId,command.wovId],"WOV_ITEM_NOT_FOUND");
      const [previous]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(i.qty),0) AS qty FROM ${this.p("vnd_wo_vendor_assignment_items")} i JOIN ${this.p("vnd_wo_vendor_assignments")} a ON a.id=i.assignment_id WHERE i.wov_item_id=? AND a.status<>'CANCELLED'`,[input.wovItemId]);
      assertQuantityWithin(input.qty,formatQuantity(q(item.qty)-q(previous[0].qty)),"WOV_ASSIGNMENT_QUANTITY_EXCEEDED");details.push({id:randomUUID(),wov_item_id:input.wovItemId,qty:formatQuantity(q(input.qty))});
    }
    const targetAt=command.targetAt?sqlDate(command.targetAt):null;
    const agreedAmount=command.agreedAmount==null?null:formatDecimal(parseDecimal(command.agreedAmount,4),4),executionLocation=command.executionLocation??"ON_SITE";
    const document={type:"WOV_ASSIGNMENT",id,wovId:command.wovId,vendorId:command.vendorId,targetAt,version:1,items:[...details].sort((a,b)=>a.id.localeCompare(b.id)),...wovCommercialTerms({executionLocation,scopeDescription:command.scopeDescription,agreedAmount,currencyCode:command.currencyCode})};
    await connection.execute(`INSERT INTO ${this.p("vnd_wo_vendor_assignments")} (id,wov_id,vendor_id,document_version,document_hash,status,target_at,maker_id,created_at,updated_at,execution_location,scope_description,agreed_amount,currency_code) VALUES (?,?,?,1,?,'DRAFT',?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),?,?,?,?)`,[id,command.wovId,command.vendorId,documentHash(document),targetAt,actor.employeeId,executionLocation,command.scopeDescription??null,agreedAmount,command.currencyCode??null]);
    for(const item of details)await connection.execute(`INSERT INTO ${this.p("vnd_wo_vendor_assignment_items")} (id,assignment_id,wov_item_id,qty) VALUES (?,?,?,?)`,[item.id,id,item.wov_item_id,item.qty]);
    return {id,status:"DRAFT",version:1};
  }
  private async wovCycle(connection:PoolConnection,actor:AuthUser,command:Command<"wov.cycle">){
    const assignment=await this.one(connection,`SELECT * FROM ${this.p("vnd_wo_vendor_assignments")} WHERE id=? FOR UPDATE`,[command.assignmentId],"WOV_ASSIGNMENT_NOT_FOUND");
    if(!["RELEASED","IN_PROGRESS"].includes(assignment.status))throw new PurchaseError("WOV_ASSIGNMENT_NOT_RELEASED");
    assertUnique(command.items.map(i=>i.assignmentItemId));const id=randomUUID();
    const [counts]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(MAX(cycle_number),0)+1 AS next FROM ${this.p("vnd_wo_vendor_cycles")} WHERE assignment_id=?`,[assignment.id]);
    if(command.startedAt&&new Date(command.startedAt).getTime()>Date.now()+1000||command.completedAt&&new Date(command.completedAt).getTime()>Date.now()+1000)throw new PurchaseError("WOV_EXECUTION_TIME_INVALID");
    await connection.execute(`INSERT INTO ${this.p("vnd_wo_vendor_cycles")} (id,assignment_id,cycle_type,cycle_number,created_by,created_at,execution_result,started_at,completed_at) VALUES (?,?,?,?,?,UTC_TIMESTAMP(3),?,?,?)`,[id,assignment.id,command.cycleType,counts[0].next,actor.employeeId,command.executionResult??null,command.startedAt?sqlDate(command.startedAt):null,command.completedAt?sqlDate(command.completedAt):null]);
    for(const input of [...command.items].sort((a,b)=>a.assignmentItemId.localeCompare(b.assignmentItemId))){
      const item=await this.one(connection,`SELECT * FROM ${this.p("vnd_wo_vendor_assignment_items")} WHERE id=? AND assignment_id=? FOR UPDATE`,[input.assignmentItemId,assignment.id],"WOV_ASSIGNMENT_ITEM_NOT_FOUND");
      if(assignment.execution_location==="OFF_SITE"){
        const [master]=await connection.query<RowDataPacket[]>(`SELECT item_id FROM ${this.p("vnd_wo_vendor_items")} WHERE id=?`,[item.wov_item_id]);
        if(master[0]?.item_id){
          const [dispatched]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(qty),0) qty FROM ${this.p("vnd_wo_vendor_inventory_links")} WHERE assignment_item_id=? AND link_type='DISPATCH'`,[item.id]);
          const [executed]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(qty),0) qty FROM ${this.p("vnd_wo_vendor_cycle_items")} WHERE assignment_item_id=?`,[item.id]);
          if(q(input.qty)>q(dispatched[0].qty)-q(executed[0].qty))throw new PurchaseError("WOV_EXECUTION_BEFORE_DISPATCH");
        }
      }
      let rejected:RowDataPacket|null=null;
      if(command.cycleType==="REWORK"){
        if(!input.rejectedCycleItemId)throw new PurchaseError("REWORK_REFERENCE_REQUIRED");
        rejected=await this.one(connection,`SELECT * FROM ${this.p("vnd_wo_vendor_cycle_items")} WHERE id=? AND assignment_item_id=? FOR UPDATE`,[input.rejectedCycleItemId,item.id],"REWORK_REJECTION_NOT_FOUND");
        assertQuantityWithin(input.qty,formatQuantity(q(rejected.rejected_qty)-q(rejected.reworked_qty)),"REWORK_QUANTITY_EXCEEDED");
      }else{
        if(input.rejectedCycleItemId)throw new PurchaseError("INITIAL_CYCLE_REWORK_REFERENCE_FORBIDDEN");
        const [previous]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(i.qty),0) AS qty FROM ${this.p("vnd_wo_vendor_cycle_items")} i JOIN ${this.p("vnd_wo_vendor_cycles")} c ON c.id=i.cycle_id WHERE i.assignment_item_id=? AND c.cycle_type='INITIAL'`,[item.id]);
        assertQuantityWithin(input.qty,formatQuantity(q(item.qty)-q(previous[0].qty)),"WOV_EXECUTION_QUANTITY_EXCEEDED");
      }
      const cycleItemId=randomUUID();await connection.execute(`INSERT INTO ${this.p("vnd_wo_vendor_cycle_items")} (id,cycle_id,assignment_item_id,qty) VALUES (?,?,?,?)`,[cycleItemId,id,item.id,input.qty]);
      if(rejected){await connection.execute(`UPDATE ${this.p("vnd_wo_vendor_cycle_items")} SET reworked_qty=reworked_qty+? WHERE id=?`,[input.qty,rejected.id]);await connection.execute(`INSERT INTO ${this.p("vnd_wo_vendor_rework_refs")} (id,rejected_cycle_item_id,resolving_cycle_item_id,qty) VALUES (?,?,?,?)`,[randomUUID(),rejected.id,cycleItemId,input.qty]);}
    }
    await connection.execute(`UPDATE ${this.p("vnd_wo_vendor_assignments")} SET status='IN_PROGRESS',updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[assignment.id]);
    await connection.execute(`UPDATE ${this.p("vnd_wo_vendor")} SET status='PROSES_VENDOR' WHERE id=?`,[assignment.wov_id]);
    return {id,status:"IN_PROGRESS"};
  }
  private async inspectWov(connection:PoolConnection,actor:AuthUser,command:Command<"wov.inspect">){
    actor=await currentPurchaseQcActor(connection,actor.employeeId,"QC_SUBMIT");
    const identity=await this.one(connection,`SELECT c.assignment_id,i.assignment_item_id FROM ${this.p("vnd_wo_vendor_cycle_items")} i JOIN ${this.p("vnd_wo_vendor_cycles")} c ON c.id=i.cycle_id WHERE i.id=?`,[command.cycleItemId],"WOV_CYCLE_ITEM_NOT_FOUND");
    const assignment=await this.one(connection,`SELECT * FROM ${this.p("vnd_wo_vendor_assignments")} WHERE id=? FOR UPDATE`,[identity.assignment_id],"WOV_ASSIGNMENT_NOT_FOUND");
    if(assignment.status!=="IN_PROGRESS")throw new PurchaseError("WOV_ASSIGNMENT_NOT_IN_PROGRESS");
    await lockPurchaseApprovalDocument(connection,this.env,{subjectType:"WOV",subjectId:String(assignment.wov_id)},actor);
    const assigned=await this.one(connection,`SELECT * FROM ${this.p("vnd_wo_vendor_assignment_items")} WHERE id=? FOR UPDATE`,[identity.assignment_item_id],"WOV_ASSIGNMENT_ITEM_NOT_FOUND");
    const item=await this.one(connection,`SELECT * FROM ${this.p("vnd_wo_vendor_cycle_items")} WHERE id=? FOR UPDATE`,[command.cycleItemId],"WOV_CYCLE_ITEM_NOT_FOUND");
    inspectionQuantities(command.acceptedQty,command.rejectedQty,formatQuantity(q(item.qty)-q(item.accepted_qty)-q(item.rejected_qty)));
    if(assignment.execution_location==="OFF_SITE"){
      const [physical]=await connection.query<RowDataPacket[]>(`SELECT item_id FROM ${this.p("vnd_wo_vendor_items")} WHERE id=?`,[assigned.wov_item_id]);
      const [returns]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.p("vnd_wo_vendor_inventory_links")} WHERE cycle_item_id=? LIMIT 1`,[item.id]);
      if(physical[0]?.item_id&&!returns.length)throw new PurchaseError("WOV_QC_BEFORE_PHYSICAL_RETURN");
    }
    const postings=await inspectWovReturns(connection,this.env,actor.employeeId,String(item.id),command.acceptedQty,command.rejectedQty,command.businessEventKey);
    if(q(assigned.accepted_qty)+q(command.acceptedQty)>q(assigned.qty))throw new PurchaseError("WOV_ACCEPTED_QUANTITY_EXCEEDED");
    await recordPurchaseInspection(connection,this.env,actor.employeeId,{cycleItemId:String(item.id)},command.acceptedQty,command.rejectedQty,command.notes,postings);
    await connection.execute(`UPDATE ${this.p("vnd_wo_vendor_cycle_items")} SET accepted_qty=accepted_qty+?,rejected_qty=rejected_qty+?,qc_version=qc_version+1 WHERE id=?`,[command.acceptedQty,command.rejectedQty,item.id]);
    await connection.execute(`UPDATE ${this.p("vnd_wo_vendor_assignment_items")} SET accepted_qty=accepted_qty+? WHERE id=?`,[command.acceptedQty,assigned.id]);
    const [pending]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.p("vnd_wo_vendor_assignment_items")} WHERE assignment_id=? AND accepted_qty<qty LIMIT 1`,[assignment.id]);
    if(!pending.length)await connection.execute(`UPDATE ${this.p("vnd_wo_vendor_assignments")} SET status='COMPLETED',updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[assignment.id]);
    const [allPending]=await connection.query<RowDataPacket[]>(`SELECT i.id FROM ${this.p("vnd_wo_vendor_items")} i WHERE i.wov_id=? AND i.qty>COALESCE((SELECT SUM(a.accepted_qty) FROM ${this.p("vnd_wo_vendor_assignment_items")} a JOIN ${this.p("vnd_wo_vendor_assignments")} h ON h.id=a.assignment_id WHERE a.wov_item_id=i.id AND h.status<>'CANCELLED'),0) LIMIT 1`,[assignment.wov_id]);
    await connection.execute(`UPDATE ${this.p("vnd_wo_vendor")} SET status=? WHERE id=?`,[!allPending.length?"RECEIVED":q(command.rejectedQty)>0n?"REWORK_VENDOR":"PROSES_VENDOR",assignment.wov_id]);
    if(!allPending.length)await connection.execute(`UPDATE ${this.p("vnd_wo_vendor_pic_assignments")} SET ended_at=UTC_TIMESTAMP(3) WHERE wov_id=? AND ended_at IS NULL`,[assignment.wov_id]);
    return {id:String(item.id),status:pending.length?"PARTIAL_QC":"COMPLETED"};
  }
  private async refreshPrStatus(connection:PoolConnection,poItemIds:string[]){
    if(!poItemIds.length)return;
    await connection.execute(`UPDATE ${this.p("pur_pr_items")} i SET i.status=CASE WHEN i.cancelled_qty=i.qty THEN 'CANCELLED' WHEN COALESCE((SELECT SUM(g.qty-g.returned_qty) FROM ${this.p("pur_gr_allocations")} g JOIN ${this.p("pur_pr_po_allocations")} a ON a.id=g.pr_po_allocation_id WHERE a.pr_item_id=i.id),0)>=i.qty-i.cancelled_qty THEN 'ARRIVED' ELSE 'ORDERED' END WHERE i.id IN (SELECT a.pr_item_id FROM ${this.p("pur_pr_po_allocations")} a WHERE a.po_item_id IN (${poItemIds.map(()=>"?").join(",")}))`,poItemIds);
  }
}
