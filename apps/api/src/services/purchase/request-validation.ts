import type { PoolConnection,RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import type { AuthScope } from "@smsystem/contracts/auth";
import { qualifyTable } from "@/db/identifier";
import { parseQuantity,formatQuantity } from "@/services/transactions/decimal";
import { currentBusinessActor } from "@/services/rbac/business-role";

export async function resolveRequestDivision(connection:PoolConnection,env:Pick<ApiEnv,"CORE_DB_NAME">,actorId:string,targetDivisionId?:number,scope?:AuthScope):Promise<number>{
  const actor=await currentBusinessActor(connection,env,actorId);
  if(actor.role==="KP"&&!targetDivisionId)throw new Error("APPROVAL_DIVISION_ALLOCATION_REQUIRED");
  const divisionId=targetDivisionId??actor.divisionId;
  if(!divisionId)throw new Error("MISSING_DIVISION");
  const [rows]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(env.CORE_DB_NAME,"sm_divisi")} WHERE id=?`,[divisionId]);
  if(!rows.length)throw new Error("DIVISION_NOT_FOUND");
  if(divisionId!==actor.divisionId&&!scope?.canViewAllUnits&&!scope?.managedDivisionIds.includes(divisionId)&&!scope?.divisionIds.includes(divisionId))throw new Error("REQUEST_DIVISION_FORBIDDEN");
  return divisionId;
}

export async function nextRequestNumber(connection:PoolConnection,env:Pick<ApiEnv,"CORE_DB_NAME"|"PURCHASE_DB_NAME">,kind:"PR"|"WOV",prefix:string):Promise<string>{
  const now=new Date(),month=String(now.getUTCMonth()+1).padStart(2,"0"),year=String(now.getUTCFullYear());
  const key=`${kind}:${prefix}:${year}-${month}`;
  const sequences=qualifyTable(env.CORE_DB_NAME,"sm_document_sequences");
  const table=qualifyTable(env.PURCHASE_DB_NAME,kind==="PR"?"pur_pr_header":"vnd_wo_vendor"),column=kind==="PR"?"pr_number":"wov_number";
  await connection.execute(`INSERT INTO ${sequences}(sequence_key,next_value) SELECT ?,COALESCE(MAX(CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(${column},'/',2),'/',-1) AS UNSIGNED)),0)+1 FROM ${table} WHERE ${column} LIKE ? ON DUPLICATE KEY UPDATE sequence_key=sequence_key`,[key,`${prefix}/%/${month}/${year}`]);
  const [rows]=await connection.query<RowDataPacket[]>(`SELECT CAST(next_value AS CHAR) AS next_value FROM ${sequences} WHERE sequence_key=? FOR UPDATE`,[key]);
  const sequence=BigInt(rows[0].next_value);
  await connection.execute(`UPDATE ${sequences} SET next_value=next_value+1 WHERE sequence_key=?`,[key]);
  return `${prefix}/${sequence.toString().padStart(3,"0")}/${month}/${year}`;
}

export function compatibilityDecimal(value:number):string {
  if(!Number.isFinite(value))throw new Error("INVALID_DECIMAL");
  const literal=String(value);if(/[eE]/u.test(literal))throw new Error("DECIMAL_PRECISION_UNSUPPORTED");
  return formatQuantity(parseQuantity(literal));
}
export async function validateRequestParents(connection:PoolConnection,env:Pick<ApiEnv,"CORE_DB_NAME"|"PURCHASE_DB_NAME">,input:{carId:string;masterPanelId?:number|null;coreId?:string|null;prId?:string|null}):Promise<void>{
  const c=(name:string)=>qualifyTable(env.CORE_DB_NAME,name);
  const [cars]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${c("cars")} WHERE id=?`,[input.carId]);if(!cars.length)throw new Error("UNIT_NOT_FOUND");
  if(input.masterPanelId){const [panels]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${c("master_panels")} WHERE id=? AND car_id=?`,[input.masterPanelId,input.carId]);if(!panels.length)throw new Error("UNIT_PANEL_NOT_FOUND");}
  if(input.coreId){const [cores]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${c("sm_jobdesc_countdown")} WHERE id=? AND car_id=?`,[input.coreId,input.carId]);if(!cores.length)throw new Error("WOV_COUNTDOWN_PARENT_MISMATCH");}
  if(input.prId){const [requests]=await connection.query<RowDataPacket[]>(`SELECT car_id,master_panel_id,status FROM ${qualifyTable(env.PURCHASE_DB_NAME,"pur_pr_header")} WHERE id=?`,[input.prId]);const pr=requests[0];if(!pr||pr.car_id!==input.carId||["CANCELLED","REJECTED"].includes(pr.status)||(input.masterPanelId&&pr.master_panel_id&&Number(pr.master_panel_id)!==input.masterPanelId))throw new Error("WOV_PR_PARENT_MISMATCH");}
}
export async function validateMasterItem(connection:PoolConnection,warehouseDb:string,id:string|null|undefined,uom:string|null|undefined):Promise<void>{
  if(!id)return;const [items]=await connection.query<RowDataPacket[]>(`SELECT uom FROM ${qualifyTable(warehouseDb,"wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`,[id]);if(!items[0]||items[0].uom!==uom)throw new Error("REQUEST_MASTER_ITEM_MISMATCH");
}

export async function validateRequestScope(connection:PoolConnection,env:Pick<ApiEnv,"CORE_DB_NAME">,context:{actorId:string;scope?:AuthScope},carId:string):Promise<void>{
  const scope=context.scope;
  if(!scope)throw new Error("REQUEST_SCOPE_FORBIDDEN");
  if(scope.canViewAllUnits||scope.unitIds.includes(carId))return;
  const divisions=[...new Set([...scope.divisionIds,...scope.managedDivisionIds])];
  const clauses:string[]=[],parameters:unknown[]=[carId];
  if(scope.canViewAssignedUnits){clauses.push(`EXISTS(SELECT 1 FROM ${qualifyTable(env.CORE_DB_NAME,"car_project_assignment")} a WHERE a.car_id=c.id AND a.ended_at IS NULL AND (a.kp_id=? OR a.advisor_id=? OR a.kd_id=?))`);parameters.push(context.actorId,context.actorId,context.actorId);}
  if(divisions.length){clauses.push(`EXISTS(SELECT 1 FROM ${qualifyTable(env.CORE_DB_NAME,"sm_jobdesc_countdown")} d WHERE d.car_id=c.id AND d.division_id IN (${divisions.map(()=>"?").join(",")}))`);parameters.push(...divisions);}
  const [rows]=await connection.query<RowDataPacket[]>(`SELECT c.id FROM ${qualifyTable(env.CORE_DB_NAME,"cars")} c WHERE c.id=? AND (${clauses.join(" OR ")||"FALSE"})`,parameters);
  if(!rows.length)throw new Error("REQUEST_SCOPE_FORBIDDEN");
}
