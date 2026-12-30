import {randomUUID} from "node:crypto";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import { warehouseItemLifecycleSchema, type WarehouseItemLifecycle } from "@smsystem/contracts/warehouse";
import { permissionCodes } from "@smsystem/permissions";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { getMySqlPool } from "@/db/mysql";
import { qualifyTable } from "@/db/identifier";
import { runBusinessTransaction,emitTransactionEvent } from "@/services/transactions/business-transaction";
import {insertAuditLog} from "@/repositories/audit/audit.repo";
import {lockActiveBaseUom} from "./inventory-catalog.service";
import {currentBusinessActor} from "@/services/rbac/business-role";

export async function registerAdditionalPartMaster(connection:PoolConnection,env:ApiEnv,input:{actorId:string;unitId:string;name:string;partNumber:string|null;masterPanelId?:number;additionalItemId?:number}){
  const wh=(name:string)=>qualifyTable(env.WAREHOUSE_DB_NAME,name);
  const actor=await currentBusinessActor(connection,env,input.actorId);
  const permissions=input.additionalItemId?[permissionCodes.unitCatalogManage]:[permissionCodes.unitPanelManage,permissionCodes.countdownCreate,permissionCodes.unitCatalogSurvey,permissionCodes.unitCatalogManage];
  if(!permissions.some(permission=>actor.permissions.includes(permission)))throw new Error("FORBIDDEN");
  const itemId=randomUUID();
  await connection.execute(`INSERT INTO ${wh("wh_item_master")} (id,item_name,item_category,part_number,verification_status,created_by,updated_at) VALUES (?,?,'SPARE_PART',?,'PROVISIONAL',?,UTC_TIMESTAMP(3))`,[itemId,input.name,input.partNumber,input.actorId]);
  if(input.masterPanelId)await connection.execute(`INSERT INTO ${wh("wh_item_panel_mapping")} (id,item_id,master_panel_id,compatibility_type,verification_status) VALUES (?,?,?,'CONDITIONAL','UNVERIFIED')`,[randomUUID(),itemId,input.masterPanelId]);
  if(input.additionalItemId)await connection.execute(`UPDATE ${qualifyTable(env.CORE_DB_NAME,"unit_additional_items")} SET item_master_id=? WHERE id=? AND car_id=?`,[itemId,input.additionalItemId,input.unitId]);
  await insertAuditLog(connection,env.WAREHOUSE_DB_NAME,env.AUDIT_DB_NAME,{actorId:input.actorId,actorName:input.actorId,action:"item.additional.create",module:"wh_item_master",recordId:itemId,newValue:{...input,itemId,verificationStatus:"PROVISIONAL"}});
  await emitTransactionEvent(connection,env,{eventType:"warehouse.item.provisional",aggregateReference:itemId,payload:{...input,itemId}});
  return itemId;
}

export class ItemLifecycleError extends Error {
  constructor(code:string,readonly status=409){super(code);}
}

interface ItemIdentity extends RowDataPacket {
  id:string;item_code:string|null;item_name:string;part_number:string|null;item_category:string;
  uom:string|null;tracking_policy:string;verification_status:string;canonical_item_id:string|null;
  document_version:number;is_active:number;
}

export async function applyItemLifecycle(connection:PoolConnection,env:ApiEnv,command:WarehouseItemLifecycle,actorId:string){
  const wh=(table:string)=>qualifyTable(env.WAREHOUSE_DB_NAME,table);
  const purchase=(table:string)=>qualifyTable(env.PURCHASE_DB_NAME,table);
  const ids=[...new Set([command.itemId,...(command.action==="REDIRECT"?[command.canonicalItemId]:[])])].sort();
  const [rows]=await connection.query<ItemIdentity[]>(`SELECT * FROM ${wh("wh_item_master")} WHERE id IN (${ids.map(()=>"?").join(",")}) ORDER BY id FOR UPDATE`,ids);
  const source=rows.find(row=>row.id===command.itemId);
  if(!source)throw new ItemLifecycleError("ITEM_NOT_FOUND",404);
  if(Number(source.document_version)!==command.expectedVersion)throw new ItemLifecycleError("ITEM_DOCUMENT_CHANGED");
  if(!source.is_active||source.canonical_item_id||source.verification_status!=="PROVISIONAL")throw new ItemLifecycleError("ITEM_NOT_PROVISIONAL");
  if(!source.uom?.trim())throw new ItemLifecycleError("ITEM_UOM_REQUIRED",400);
  await lockActiveBaseUom(connection,env.WAREHOUSE_DB_NAME,source.uom);
  const version=Number(source.document_version)+1;
  if(command.action==="VERIFY"){
    await connection.execute(`UPDATE ${wh("wh_item_master")} SET verification_status='VERIFIED',verified_by=?,verified_at=UTC_TIMESTAMP(3),document_version=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[actorId,version,source.id]);
    return{itemId:source.id,status:"VERIFIED" as const,version,canonicalItemId:null};
  }
  if(command.canonicalItemId===source.id)throw new ItemLifecycleError("ITEM_REDIRECT_CYCLE");
  const target=rows.find(row=>row.id===command.canonicalItemId);
  if(!target)throw new ItemLifecycleError("ITEM_CANONICAL_NOT_FOUND",404);
  if(!target.is_active||target.canonical_item_id||target.verification_status!=="VERIFIED")throw new ItemLifecycleError("ITEM_CANONICAL_NOT_VERIFIED");
  if(source.uom.trim().toUpperCase()!==target.uom?.trim().toUpperCase()||source.tracking_policy!==target.tracking_policy||source.item_category!==target.item_category||(source.brand_name??null)!==(target.brand_name??null)||(source.specification??null)!==(target.specification??null))throw new ItemLifecycleError("ITEM_REDIRECT_INCOMPATIBLE");
  const [dependents]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${wh("wh_item_master")} WHERE canonical_item_id=? ORDER BY id LIMIT 1`,[source.id]);
  if(dependents.length)throw new ItemLifecycleError("ITEM_REDIRECT_HAS_DEPENDENTS");
  const [references]=await connection.query<RowDataPacket[]>(`SELECT
    EXISTS(SELECT 1 FROM ${wh("wh_inventory_balances")} WHERE item_id=? AND (qty<>0 OR presence_active=1)) AS has_stock,
    EXISTS(SELECT 1 FROM ${wh("wh_reservations")} r JOIN ${wh("wh_transaction_items")} i ON i.id=r.transaction_item_id WHERE i.item_id=? AND r.status IN ('ACTIVE','PARTIAL') AND r.reserved_qty>r.fulfilled_qty+r.released_qty) AS has_reservations,
    EXISTS(SELECT 1 FROM ${wh("wh_loans")} l JOIN ${wh("wh_transaction_items")} i ON i.id=l.transaction_item_id WHERE i.item_id=? AND l.issued_qty+l.baseline_qty>l.returned_qty) AS has_loans,
    EXISTS(SELECT 1 FROM ${wh("wh_transaction_items")} i JOIN ${wh("wh_transactions")} h ON h.id=i.transaction_id WHERE i.item_id=? AND i.revised_qty>i.fulfilled_qty+i.baseline_fulfilled_qty AND h.document_status NOT IN ('REJECTED','CANCELLED')) AS has_requests,
    EXISTS(SELECT 1 FROM ${purchase("pur_pr_items")} i JOIN ${purchase("pur_pr_header")} h ON h.id=i.pr_id WHERE i.item_id=? AND h.status NOT IN ('CANCELLED','REJECTED','CLOSED') AND i.status NOT IN ('ARRIVED','CANCELLED','REJECTED')) AS has_purchase_requests,
    EXISTS(SELECT 1 FROM ${purchase("pur_po_items")} i JOIN ${purchase("pur_po_header")} h ON h.id=i.po_id WHERE i.item_id=? AND i.is_active=1 AND h.document_status NOT IN ('CLOSED','CANCELLED')) AS has_orders,
    EXISTS(SELECT 1 FROM ${purchase("vnd_wo_vendor_items")} i JOIN ${purchase("vnd_wo_vendor")} h ON h.id=i.wov_id WHERE i.item_id=? AND h.status NOT IN ('RECEIVED','CANCELLED','REJECTED')) AS has_vendor_work`,Array(7).fill(source.id));
  const refs=references[0];
  if(Number(refs.has_stock))throw new ItemLifecycleError("ITEM_REDIRECT_STOCK_REQUIRES_RECONCILIATION");
  if(Object.entries(refs).some(([key,value])=>key!=="has_stock"&&Number(value)>0))throw new ItemLifecycleError("ITEM_REDIRECT_OUTSTANDING_DEMAND");
  const aliases=[source.item_name,source.item_code,source.part_number].filter((value):value is string=>Boolean(value?.trim()));
  const [existingAliases]=await connection.query<RowDataPacket[]>(`SELECT alias FROM ${wh("wh_item_aliases")} WHERE item_id=? ORDER BY id`,[source.id]);
  for(const alias of new Set([...aliases,...existingAliases.map(row=>String(row.alias))])){
    await connection.execute(`INSERT INTO ${wh("wh_item_aliases")} (item_id,alias,source) SELECT ?,?,'MANUAL' WHERE NOT EXISTS(SELECT 1 FROM ${wh("wh_item_aliases")} WHERE item_id=? AND normalized_alias=LOWER(TRIM(?)))`,[target.id,alias,target.id,alias]);
  }
  await connection.execute(`UPDATE ${wh("wh_item_master")} SET verification_status='REDIRECTED',canonical_item_id=?,is_active=0,verified_by=?,verified_at=UTC_TIMESTAMP(3),document_version=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`,[target.id,actorId,version,source.id]);
  return{itemId:source.id,status:"REDIRECTED" as const,version,canonicalItemId:target.id};
}

export class InventoryItemLifecycleService {
  constructor(private readonly pool:Pick<Pool,"getConnection">=getMySqlPool(),private readonly env:ApiEnv=getApiEnv()){}
  async execute(input:unknown,actor:AuthUser){
    if(!actor.permissions.includes(permissionCodes.warehouseStockCardManage))throw new ItemLifecycleError("ITEM_LIFECYCLE_FORBIDDEN",403);
    const command=warehouseItemLifecycleSchema.parse(input);
    return runBusinessTransaction(this.pool,this.env,{operationKey:command.operationKey,businessEventKey:command.businessEventKey,operationType:`warehouse.item.${command.action.toLowerCase()}`,actorId:actor.employeeId,request:command},connection=>applyItemLifecycle(connection,this.env,command,actor.employeeId));
  }
}
