import {createHash} from "node:crypto";
import type {Pool,PoolConnection,RowDataPacket} from "mysql2/promise";
import type {AuthUser} from "@smsystem/contracts/auth";
import type {CancelPrRequest} from "@smsystem/contracts/pr";
import type {ApiEnv} from "@/config/env";
import {qualifyTable} from "@/db/identifier";
import {MySqlAuthContextRepository} from "@/repositories/auth-context/auth-context.repo";
import {insertAuditLog} from "@/repositories/audit/audit.repo";
import {runBusinessTransaction,emitTransactionEvent} from "@/services/transactions/business-transaction";
import {lockPurchaseApprovalDocument} from "./purchase-approval";
import {PurchaseError} from "./purchase-policy";

export interface RequestCancellationContext {actor:AuthUser;input:CancelPrRequest}
export const requestCancellationMessages:Record<string,string>={
 REQUEST_CANCEL_FORBIDDEN:"Anda belum berwenang membatalkan pengajuan ini. Hubungi penanggung jawab divisi.",
 REQUEST_CANCEL_NOT_FOUND:"Pengajuan tidak ditemukan atau sudah tidak dapat diakses. Muat ulang daftar permintaan.",
 REQUEST_CANCEL_DEPENDENCY:"Pengajuan masih terkait PO, penerimaan atau pekerjaan vendor. Selesaikan proses terkait melalui petugas yang berwenang sebelum membatalkan.",
 REQUEST_CANCEL_CLOSED:"Pengajuan sudah selesai atau dibatalkan. Muat ulang untuk melihat status terbaru.",
 REQUEST_CANCEL_DOCUMENT_CHANGED:"Dokumen telah berubah. Muat ulang, periksa isi terbaru, lalu ajukan pembatalan kembali.",
 REQUEST_CANCEL_RETRY_CHANGED:"Permintaan pembatalan ini sudah pernah dikirim dengan isi berbeda. Muat ulang untuk memeriksa hasil sebelumnya.",
};

export async function cancelProcurementRequest(pool:Pick<Pool,"getConnection">,env:ApiEnv,subjectType:"PR"|"WOV",id:string,reason:string,context?:RequestCancellationContext){
 if(!context?.actor?.employeeId)throw new PurchaseError("REQUEST_CANCEL_FORBIDDEN",403);
 const input=context.input,actorId=context.actor.employeeId,reference={subjectType,subjectId:id};
 const permission=subjectType==="PR"?"PR_ORDER":"VENDOR_UPDATE_STATUS";
 const p=(name:string)=>qualifyTable(env.PURCHASE_DB_NAME,name);
 const authorize=async(connection:PoolConnection)=>{
  const actor=await new MySqlAuthContextRepository(()=>connection).findByEmployeeId(actorId);
  if(!actor?.permissions.includes(permission))throw new PurchaseError("REQUEST_CANCEL_FORBIDDEN",403);
  try{await lockPurchaseApprovalDocument(connection,env,reference,actor);}
  catch(error){
   if(error instanceof PurchaseError&&error.code==="APPROVAL_SCOPE_FORBIDDEN")throw new PurchaseError("REQUEST_CANCEL_FORBIDDEN",403);
   if(error instanceof PurchaseError&&["PR_NOT_FOUND","WOV_NOT_FOUND"].includes(error.code))throw new PurchaseError("REQUEST_CANCEL_NOT_FOUND",404);
   throw error;
  }
  return actor;
 };
 const check=await pool.getConnection();
 try{await authorize(check);}finally{check.release();}
 const fingerprint=createHash("sha256").update(JSON.stringify({subjectType,id,actorId,reason})).digest("hex");
 const operationKey=input.operationKey??`cancel:${fingerprint}`;
 const businessEventKey=input.businessEventKey??`cancel:${subjectType}:${id}`;
 try{return await runBusinessTransaction(pool,env,{operationKey,businessEventKey,operationType:`${subjectType.toLowerCase()}.cancel`,actorId,request:{subjectType,id,reason,expectedVersion:input.expectedVersion??null}},async connection=>{
  const actor=await authorize(connection);
  const table=p(subjectType==="PR"?"pur_pr_header":"vnd_wo_vendor");
  const [headers]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${table} WHERE id=? FOR UPDATE`,[id]);
  const header=headers[0];
  if(["ARRIVED","RECEIVED","COMPLETED","CLOSED","CANCELLED"].includes(header.status))throw new PurchaseError("REQUEST_CANCEL_CLOSED");
  if(input.expectedVersion!==undefined&&input.expectedVersion!==Number(header.document_version))throw new PurchaseError("REQUEST_CANCEL_DOCUMENT_CHANGED");
  if(subjectType==="PR"){
   const [dependencies]=await connection.query<RowDataPacket[]>(`SELECT a.id FROM ${p("pur_pr_po_allocations")} a JOIN ${p("pur_pr_items")} i ON i.id=a.pr_item_id WHERE i.pr_id=? AND (a.qty>a.cancelled_qty OR EXISTS(SELECT 1 FROM ${p("pur_gr_allocations")} g WHERE g.pr_po_allocation_id=a.id)) LIMIT 1`,[id]);
   const [drafts]=await connection.query<RowDataPacket[]>(`SELECT h.id FROM ${p("pur_po_header")} h JOIN ${p("pur_po_revisions")} r ON r.id=h.pending_revision_id OR r.id=h.active_revision_id JOIN JSON_TABLE(r.snapshot_json,'$.items[*].allocations[*]' COLUMNS(pr_item_id VARCHAR(36) PATH '$.prItemId')) a ON TRUE JOIN ${p("pur_pr_items")} i ON i.id=a.pr_item_id COLLATE utf8mb4_0900_ai_ci WHERE i.pr_id=? AND h.document_status NOT IN ('CLOSED','CANCELLED') LIMIT 1`,[id]);
   const [vendorWork]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${p("vnd_wo_vendor")} WHERE pr_id=? AND status NOT IN ('CANCELLED','REJECTED') LIMIT 1`,[id]);
   if(dependencies.length||drafts.length||vendorWork.length)throw new PurchaseError("REQUEST_CANCEL_DEPENDENCY");
   await connection.execute(`UPDATE ${p("pur_pr_items")} SET status='CANCELLED' WHERE pr_id=? AND completed_at IS NULL AND status<>'ARRIVED'`,[id]);
   await connection.execute(`UPDATE ${p("pur_pr_assignments")} a JOIN ${p("pur_pr_items")} i ON i.id=a.pr_item_id SET a.ended_at=UTC_TIMESTAMP(3) WHERE i.pr_id=? AND a.ended_at IS NULL`,[id]);
  }else{
   const [commitments]=await connection.query<RowDataPacket[]>(`SELECT a.id FROM ${p("vnd_wo_vendor_assignments")} a WHERE a.wov_id=? AND (a.status<>'CANCELLED' OR EXISTS(SELECT 1 FROM ${p("vnd_wo_vendor_cycles")} c WHERE c.assignment_id=a.id) OR EXISTS(SELECT 1 FROM ${p("vnd_wo_vendor_assignment_items")} i JOIN ${p("vnd_wo_vendor_inventory_links")} l ON l.assignment_item_id=i.id WHERE i.assignment_id=a.id)) LIMIT 1`,[id]);
   if(commitments.length)throw new PurchaseError("REQUEST_CANCEL_DEPENDENCY");
   await connection.execute(`UPDATE ${p("vnd_wo_vendor_pic_assignments")} SET ended_at=UTC_TIMESTAMP(3) WHERE wov_id=? AND ended_at IS NULL`,[id]);
  }
  const version=Number(header.document_version)+1;
  await connection.execute(`UPDATE ${table} SET status='CANCELLED',document_version=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[version,id]);
  await insertAuditLog(connection,env.PURCHASE_DB_NAME,env.AUDIT_DB_NAME,{actorId,actorName:actor.fullName,action:`${subjectType.toLowerCase()}.cancel`,module:subjectType,recordId:id,oldValue:{status:header.status,version:Number(header.document_version)},newValue:{status:"CANCELLED",version,reason}});
  await emitTransactionEvent(connection,env,{eventType:"procurement.cancelled",aggregateReference:`${subjectType}:${id}`,aggregateVersion:version,payload:{subjectType,subjectId:id,actorId,reason,version}});
  await emitTransactionEvent(connection,env,{eventType:"notification.requested",aggregateReference:`${subjectType}:${id}`,payload:{employeeIds:[...new Set([header.requested_by,header.submitted_by,header.purchase_received_by].filter(Boolean))],title:`${subjectType} dibatalkan`,body:reason,data:{subjectType,subjectId:id,status:"CANCELLED"}}});
  return{id,status:"CANCELLED" as const,accTracking:String(header.acc_tracking),version};
 });}catch(error){if(error instanceof Error&&error.message==="OPERATION_CONFLICT")throw new PurchaseError("REQUEST_CANCEL_RETRY_CHANGED");throw error;}
}
