import { randomUUID } from "node:crypto";
import type { PoolConnection,RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { PurchaseCommand,PurchaseCommandResult } from "@smsystem/contracts/purchase";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { currentBusinessActor } from "@/services/rbac/business-role";
import { assertPurchaseReceived,lockPurchaseApprovalDocument } from "./purchase-approval";
import { PurchaseError } from "./purchase-policy";
import {MySqlAuthContextRepository} from "@/repositories/auth-context/auth-context.repo";
import {parseQuantity,formatQuantity} from "@/services/transactions/decimal";
import {insertAuditLog} from "@/repositories/audit/audit.repo";
import {emitTransactionEvent} from "@/services/transactions/business-transaction";

export async function assertPurchasingAssignee(connection:PoolConnection,env:ApiEnv,employeeId:string,role?:"HUNTER"|"ADMIN"|"WOV"){
 const [employees]=await connection.query<RowDataPacket[]>(`SELECT employee_id FROM ${qualifyTable(env.CORE_DB_NAME,"sm_employee")} WHERE employee_id=? AND is_active=1 FOR SHARE`,[employeeId]);
 if(!employees.length)throw new PurchaseError("EMPLOYEE_NOT_FOUND",404);
 const current=await currentBusinessActor(connection,env,employeeId);
 const capabilities=role==="WOV"?["PURCHASE_WOV_MANAGE"]:role==="HUNTER"?["PURCHASE_SOURCE"]:role==="ADMIN"?["PURCHASE_ORDER","PURCHASE_RECEIVE","PURCHASE_HANDOVER","PURCHASE_RETURN"]:["PURCHASE_SOURCE","PURCHASE_ORDER","PURCHASE_RECEIVE","PURCHASE_HANDOVER","PURCHASE_RETURN","PURCHASE_WOV_MANAGE"];
 if(current.divisionCode!=="PRC"||!current.permissions.includes("PURCHASE_VIEW")||!capabilities.some(code=>current.permissions.includes(code)))throw new PurchaseError("PURCHASE_ASSIGNEE_NOT_ELIGIBLE",409);
}

type ProcessingCommand=Extract<PurchaseCommand,{type:"quotation.record"|"request.complete-price-check"|"request.complete-information"|"request.cancel-remainder"}>;

async function committedRequestQuantity(connection:PoolConnection,env:ApiEnv,prItemId:string):Promise<bigint>{
 const p=(table:string)=>qualifyTable(env.PURCHASE_DB_NAME,table);
 const [rows]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(committed.qty),0) qty FROM (
  SELECT po_id,MAX(qty) qty FROM (
   SELECT h.id po_id,SUM(a.qty) qty FROM ${p("pur_po_header")} h
   JOIN ${p("pur_po_revisions")} r ON r.id=h.pending_revision_id
   JOIN JSON_TABLE(r.snapshot_json,'$.items[*].allocations[*]' COLUMNS(pr_item_id VARCHAR(36) PATH '$.prItemId',qty DECIMAL(18,6) PATH '$.qty')) a ON TRUE
   WHERE a.pr_item_id COLLATE utf8mb4_0900_ai_ci=? AND h.document_status NOT IN ('CLOSED','CANCELLED') GROUP BY h.id,r.id
   UNION ALL
   SELECT i.po_id,SUM(a.qty-a.cancelled_qty) qty FROM ${p("pur_pr_po_allocations")} a JOIN ${p("pur_po_items")} i ON i.id=a.po_item_id
   WHERE a.pr_item_id=? GROUP BY i.po_id
   UNION ALL
   SELECT i.po_id,SUM(g.qty-g.returned_qty) qty FROM ${p("pur_gr_allocations")} g JOIN ${p("pur_pr_po_allocations")} a ON a.id=g.pr_po_allocation_id
   JOIN ${p("pur_po_items")} i ON i.id=a.po_item_id WHERE a.pr_item_id=? GROUP BY i.po_id
  ) obligations GROUP BY po_id
 ) committed`,[prItemId,prItemId,prItemId]);
 return parseQuantity(String(rows[0]!.qty));
}

export async function processPurchase(connection:PoolConnection,env:ApiEnv,actor:AuthUser,command:ProcessingCommand):Promise<PurchaseCommandResult>{
 const p=(table:string)=>qualifyTable(env.PURCHASE_DB_NAME,table);
 if(command.type==="quotation.record"){
  const validDate=(value:string)=>{const date=new Date(`${value}T00:00:00Z`);return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===value;};
  if(!validDate(command.quotedDate)||command.validUntil&&(!validDate(command.validUntil)||command.validUntil<command.quotedDate))throw new PurchaseError("QUOTATION_DATE_INVALID",400);
  const [vendors]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${p("pur_vendors")} WHERE id=? AND is_active=1 FOR SHARE`,[command.vendorId]);
  if(!vendors.length)throw new PurchaseError("VENDOR_NOT_FOUND",404);
  const id=randomUUID();
  await connection.execute(`INSERT INTO ${p("pur_vendor_quotations")} (id,vendor_id,quotation_number,quoted_date,valid_until,currency,document_url,created_by) VALUES (?,?,?,?,?,?,?,?)`,[id,command.vendorId,command.quotationNumber,command.quotedDate,command.validUntil,command.currency,command.documentUrl,actor.employeeId]);
  return{id,status:"RECORDED"};
 }
 const [refs]=await connection.query<RowDataPacket[]>(`SELECT pr_id FROM ${p("pur_pr_items")} WHERE id=?`,[command.prItemId]);
 if(!refs.length)throw new PurchaseError("PR_ITEM_NOT_FOUND",404);
 const current=await new MySqlAuthContextRepository(()=>connection).findByEmployeeId(actor.employeeId);
 if(!current?.permissions.includes(command.type==="request.cancel-remainder"?"PR_ORDER":"PURCHASE_SOURCE"))throw new PurchaseError("FORBIDDEN",403);
 const document=await lockPurchaseApprovalDocument(connection,env,{subjectType:"PR",subjectId:String(refs[0].pr_id)},current);
 if(document.version!==command.expectedVersion)throw new PurchaseError("DOCUMENT_VERSION_CONFLICT");
 await assertPurchaseReceived(connection,env,{subjectType:"PR",subjectId:String(refs[0].pr_id)});
 const [items]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("pur_pr_items")} WHERE id=? FOR UPDATE`,[command.prItemId]);
 const item=items[0];
 if(command.type==="request.cancel-remainder"){
  if(Number(item.processing_version)!==command.expectedProcessingVersion)throw new PurchaseError("PR_PROCESSING_VERSION_CONFLICT");
  if(item.completed_at||item.status==='CANCELLED')throw new PurchaseError("PR_CLOSED");
  const cancelled=parseQuantity(String(item.cancelled_qty)),quantity=parseQuantity(command.quantity),remaining=parseQuantity(String(item.qty))-cancelled;
  const [vendors]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${p("vnd_wo_vendor")} WHERE pr_id=? AND status NOT IN ('CANCELLED','REJECTED') LIMIT 1`,[item.pr_id]);
  if(vendors.length)throw new PurchaseError("PR_CANCEL_VENDOR_DEPENDENCY");
  const committed=await committedRequestQuantity(connection,env,command.prItemId);
  if(quantity>remaining||remaining-quantity<committed)throw new PurchaseError("PR_CANCEL_COMMITTED_QUANTITY");
  const version=Number(item.processing_version)+1,next=formatQuantity(cancelled+quantity);
  await connection.execute(`UPDATE ${p("pur_pr_items")} SET cancelled_qty=?,processing_version=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[next,version,item.id]);
  await connection.execute(`UPDATE ${p("pur_pr_items")} i SET status=CASE WHEN i.cancelled_qty=i.qty THEN 'CANCELLED' WHEN COALESCE((SELECT SUM(g.qty-g.returned_qty) FROM ${p("pur_gr_allocations")} g JOIN ${p("pur_pr_po_allocations")} a ON a.id=g.pr_po_allocation_id WHERE a.pr_item_id=i.id),0)>=i.qty-i.cancelled_qty THEN 'ARRIVED' ELSE i.status END WHERE i.id=?`,[item.id]);
  await connection.execute(`UPDATE ${p("pur_pr_assignments")} a JOIN ${p("pur_pr_items")} i ON i.id=a.pr_item_id SET a.ended_at=UTC_TIMESTAMP(3),a.completion_result=COALESCE(a.completion_result,?) WHERE i.id=? AND i.status IN ('CANCELLED','ARRIVED') AND a.ended_at IS NULL`,[command.reason,item.id]);
  await insertAuditLog(connection,env.PURCHASE_DB_NAME,env.AUDIT_DB_NAME,{actorId:current.employeeId,actorName:current.fullName,action:"pr.cancel-remainder",module:"pur_pr_items",recordId:String(item.id),oldValue:{cancelledQuantity:formatQuantity(cancelled),processingVersion:Number(item.processing_version)},newValue:{originalQuantity:formatQuantity(parseQuantity(String(item.qty))),cancelledQuantity:next,processingVersion:version,reason:command.reason}});
  const [header]=await connection.query<RowDataPacket[]>(`SELECT requested_by,submitted_by,purchase_received_by FROM ${p("pur_pr_header")} WHERE id=?`,[item.pr_id]);
  await emitTransactionEvent(connection,env,{eventType:"notification.requested",aggregateReference:`PR:${item.pr_id}`,payload:{employeeIds:[...new Set([header[0].requested_by,header[0].submitted_by,header[0].purchase_received_by].filter(Boolean))],title:"Sisa kebutuhan PR dibatalkan",body:command.reason,data:{subjectType:"PR",subjectId:String(item.pr_id),prItemId:String(item.id),processingVersion:version}}});
  return{id:String(item.id),status:"REMAINDER_CANCELLED",version};
 }
 if(command.type==="request.complete-price-check"?item.intent!=="PRICE_CHECK":!['PRICE_CHECK','HUNTING'].includes(item.intent))throw new PurchaseError("PR_PRICE_CHECK_REQUIRED");
 if(item.completed_at)throw new PurchaseError("PR_PROCESSING_ALREADY_COMPLETED");
 if(item.status==='CANCELLED')throw new PurchaseError("PR_CLOSED");
 const [offers]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${p("pur_pr_sourcing")} WHERE pr_item_id=? LIMIT 1`,[command.prItemId]);
 if(!offers.length)throw new PurchaseError("PR_PRICE_CHECK_RESULT_REQUIRED");
 if(await committedRequestQuantity(connection,env,command.prItemId)>0n)throw new PurchaseError("PR_PRICE_CHECK_HAS_ORDER");
 await connection.execute(`UPDATE ${p("pur_pr_items")} SET processing_result=?,completed_at=UTC_TIMESTAMP(3),completed_by=?,processing_version=processing_version+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[command.notes,actor.employeeId,command.prItemId]);
 await connection.execute(`UPDATE ${p("pur_pr_assignments")} SET ended_at=UTC_TIMESTAMP(3),completion_result=COALESCE(completion_result,?) WHERE pr_item_id=? AND ended_at IS NULL`,[command.notes,command.prItemId]);
 return{id:command.prItemId,status:"COMPLETED"};
}
