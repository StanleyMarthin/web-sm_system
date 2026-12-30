import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { InventoryCommand, InventoryCommandResult } from "@smsystem/contracts/inventory";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { documentHash, emitTransactionEvent } from "@/services/transactions/business-transaction";
import { parseQuantity, formatQuantity } from "@/services/transactions/decimal";
import { InventoryError } from "./inventory-engine";

export interface SubstitutionRequest {
  header: RowDataPacket; item: RowDataPacket; version:number; makerId:string; document:unknown;
}
type SubstitutionCommand = Extract<InventoryCommand,{action:"PROPOSE_SUBSTITUTION"|"DECIDE_SUBSTITUTION"}>;
const frozen = (row:RowDataPacket, request:SubstitutionRequest) => {
  if(Number(row.document_version)!==Number(request.item.document_version)||Number(row.header_version)!==request.version||row.document_hash!==documentHash(request.document))throw new InventoryError("INVENTORY_SUBSTITUTION_DOCUMENT_CHANGED");
};

export async function applySubstitution(connection:PoolConnection,env:ApiEnv,command:SubstitutionCommand,actor:AuthUser,load:(id:string)=>Promise<SubstitutionRequest>):Promise<InventoryCommandResult>{
  const wh=(name:string)=>qualifyTable(env.WAREHOUSE_DB_NAME,name);
  if(command.action==="PROPOSE_SUBSTITUTION"){
    const request=await load(command.requestItemId);
    if(request.header.document_status!=="APPROVED")throw new InventoryError("FINAL_APPROVAL_REQUIRED");
    if(Number(request.item.document_version)!==command.expectedVersion)throw new InventoryError("INVENTORY_DOCUMENT_CHANGED");
    const quantity=parseQuantity(command.quantity),remaining=parseQuantity(request.item.revised_qty)-parseQuantity(request.item.fulfilled_qty)-parseQuantity(request.item.baseline_fulfilled_qty);
    if(quantity<=0n||quantity>remaining)throw new InventoryError("INVENTORY_SUBSTITUTION_QUANTITY_EXCEEDED");
    if(command.alternativeItemId===request.item.item_id)throw new InventoryError("INVENTORY_SUBSTITUTION_DIFFERENT_ITEM_REQUIRED");
    const [items]=await connection.query<RowDataPacket[]>(`SELECT id,uom,is_active FROM ${wh("wh_item_master")} WHERE id IN (?,?) AND canonical_item_id IS NULL ORDER BY id FOR SHARE`,[request.item.item_id,command.alternativeItemId]);
    const original=items.find(item=>item.id===request.item.item_id),alternative=items.find(item=>item.id===command.alternativeItemId);
    if(!alternative?.is_active||!original)throw new InventoryError("INVENTORY_ITEM_NOT_FOUND",404);
    if(!original.uom||original.uom!==alternative.uom)throw new InventoryError("INVENTORY_SUBSTITUTION_UNIT_MISMATCH");
    const id=randomUUID();
    await connection.execute(`INSERT INTO ${wh("wh_substitution_approvals")} (id,transaction_item_id,alternative_item_id,approved_qty,requested_by,document_version,header_version,document_hash,notes) VALUES (?,?,?,?,?,?,?,?,?)`,[id,request.item.id,command.alternativeItemId,formatQuantity(quantity),actor.employeeId,request.item.document_version,request.version,documentHash(request.document),command.notes]);
    await emitTransactionEvent(connection,env,{eventType:"notification.requested",aggregateReference:id,payload:{employeeIds:[request.makerId],title:"Persetujuan barang pengganti",body:"Gudang menawarkan barang pengganti. Periksa barang dan jumlah sebelum menyetujui.",data:{requestId:String(request.header.id),substitutionId:id}}});
    return{id,status:"PENDING",version:Number(request.item.document_version)};
  }
  const [refs]=await connection.query<RowDataPacket[]>(`SELECT transaction_item_id FROM ${wh("wh_substitution_approvals")} WHERE id=?`,[command.substitutionApprovalId]);
  if(!refs[0])throw new InventoryError("INVENTORY_SUBSTITUTION_NOT_FOUND",404);
  const request=await load(String(refs[0].transaction_item_id));
  if(request.makerId!==actor.employeeId)throw new InventoryError("INVENTORY_SUBSTITUTION_REQUESTER_REQUIRED",403);
  const [rows]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${wh("wh_substitution_approvals")} WHERE id=? FOR UPDATE`,[command.substitutionApprovalId]);
  const row=rows[0]!;frozen(row,request);
  if(Number(row.document_version)!==command.expectedVersion)throw new InventoryError("INVENTORY_DOCUMENT_CHANGED");
  if(row.decision!=="PENDING")throw new InventoryError("INVENTORY_SUBSTITUTION_ALREADY_DECIDED");
  await connection.execute(`UPDATE ${wh("wh_substitution_approvals")} SET decision=?,decision_by=?,decided_at=UTC_TIMESTAMP(3),decision_notes=? WHERE id=?`,[command.decision,actor.employeeId,command.notes??null,row.id]);
  return{id:String(row.id),status:command.decision,version:Number(row.document_version)};
}

export async function assertSubstitution(connection:PoolConnection,env:ApiEnv,request:SubstitutionRequest,input:{substitutionApprovalId?:string;quantity:string},actualItemId:string):Promise<void>{
  if(!input.substitutionApprovalId){if(actualItemId!==request.item.item_id)throw new InventoryError("INVENTORY_SUBSTITUTION_APPROVAL_REQUIRED");return;}
  const wh=(name:string)=>qualifyTable(env.WAREHOUSE_DB_NAME,name);
  const [rows]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${wh("wh_substitution_approvals")} WHERE id=? AND transaction_item_id=? FOR UPDATE`,[input.substitutionApprovalId,request.item.id]);
  const row=rows[0];if(!row||row.decision!=="APPROVED"||row.alternative_item_id!==actualItemId||row.decision_by!==request.makerId)throw new InventoryError("INVENTORY_SUBSTITUTION_APPROVAL_REQUIRED");
  frozen(row,request);
  const [used]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(CASE WHEN m.reverses_movement_id IS NULL THEN i.base_qty ELSE -i.base_qty END),0) quantity FROM ${wh("wh_inventory_movement_items")} i JOIN ${wh("wh_inventory_movements")} m ON m.id=i.movement_id WHERE i.substitution_approval_id=?`,[row.id]);
  if(parseQuantity(input.quantity)>parseQuantity(row.approved_qty)-parseQuantity(String(used[0]!.quantity)))throw new InventoryError("INVENTORY_SUBSTITUTION_QUANTITY_EXCEEDED");
}
