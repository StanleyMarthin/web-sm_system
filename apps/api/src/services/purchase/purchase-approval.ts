import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import type { ApprovalReference, ApprovalSubjectAdapter, LockedApprovalDocument } from "@/services/approval/approval.service";
import { assertFinalApproval } from "@/services/approval/approval.service";
import { documentHash } from "@/services/transactions/business-transaction";
import { PurchaseError } from "./purchase-policy";
import { businessRole, currentBusinessActor } from "@/services/rbac/business-role";
import { insertAuditLog } from "@/repositories/audit/audit.repo";
import { emitTransactionEvent } from "@/services/transactions/business-transaction";
import {wovCommercialTerms} from "./wov-document";
import type { ApprovalPolicy, ApprovalStage } from "@/services/approval/approval.service";

type Env = Pick<ApiEnv,"PURCHASE_DB_NAME"|"CORE_DB_NAME"> & Partial<Pick<ApiEnv,"AUDIT_DB_NAME">>;
const scalar = (value: unknown): string | null => value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value);
const fields = (row: RowDataPacket, names: string[]) => Object.fromEntries(names.map(name => [name,scalar(row[name])]));

async function assertDocumentScope(connection: PoolConnection, env: Env, row: RowDataPacket, actor: AuthUser): Promise<void> {
  if (actor.permissions.includes("PURCHASE_VIEW") || actor.scope.canViewAllUnits || row.requested_by === actor.employeeId || actor.scope.unitIds.includes(String(row.car_id))) return;
  const [employees] = await connection.query<RowDataPacket[]>(`SELECT division_id FROM ${qualifyTable(env.CORE_DB_NAME,"sm_employee")} WHERE employee_id=?`,[row.requested_by]);
  if (employees[0] && actor.scope.divisionIds.includes(Number(employees[0].division_id))) return;
  if (actor.scope.canViewAssignedUnits) {
    const [assignments] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(env.CORE_DB_NAME,"car_project_assignment")} WHERE car_id=? AND ended_at IS NULL AND (kp_id=? OR advisor_id=? OR kd_id=?) LIMIT 1`,[row.car_id,actor.employeeId,actor.employeeId,actor.employeeId]);
    if (assignments.length) return;
  }
  throw new PurchaseError("APPROVAL_SCOPE_FORBIDDEN",403);
}

export async function lockPurchaseApprovalDocument(connection: PoolConnection, env: Env, reference: ApprovalReference, actor?: AuthUser): Promise<LockedApprovalDocument> {
  const p=(name:string)=>qualifyTable(env.PURCHASE_DB_NAME,name);
  if (reference.subjectType === "PR" || reference.subjectType === "WOV") {
    const pr=reference.subjectType === "PR";
    const [headers]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${p(pr?"pur_pr_header":"vnd_wo_vendor")} WHERE id=? FOR UPDATE`,[reference.subjectId]);
    const header=headers[0];
    if (!header) throw new PurchaseError(pr?"PR_NOT_FOUND":"WOV_NOT_FOUND",404);
    if (actor) await assertDocumentScope(connection,env,header,actor);
    const [items]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${p(pr?"pur_pr_items":"vnd_wo_vendor_items")} WHERE ${pr?"pr_id":"wov_id"}=? ORDER BY id FOR UPDATE`,[reference.subjectId]);
    if (!items.length) throw new PurchaseError("APPROVAL_DOCUMENT_HAS_NO_ITEMS");
    const identityFields=["submitted_by","submitted_at","request_division_id"];
    const headerFields=pr?["id","car_id","master_panel_id","requested_by","division_name","target_date","priority","notes",...identityFields]:["id","car_id","master_panel_id","core_id","pr_id","requested_by","division_name","vendor_id","vendor_name","pic_vendor","target_date_return","remarks",...identityFields];
    const itemFields=pr?["id","item_id","item_name","description","origin_type","qty","uom","estimated_price","photo_url"]:["id","item_id","item_name","qty","uom"];
    return {version:Number(header.document_version),makerId:String(header.submitted_by??header.requested_by),document:{type:reference.subjectType,header:fields(header,headerFields),items:items.map(row=>({...fields(row,itemFields),...(row.master_panel_id!=null?{master_panel_id:String(row.master_panel_id)}:{}),...(row.countdown_id!=null?{countdown_id:String(row.countdown_id)}:{}),...(!pr&&row.goods_condition_out!=null?{goods_condition_out:String(row.goods_condition_out)}:{}),...(!pr&&row.estimated_cost!=null?{estimated_cost:String(row.estimated_cost)}:{}),...(pr&&row.source_transaction_item_id!=null?{source_transaction_item_id:String(row.source_transaction_item_id)}:{}),...(pr&&row.intent&&row.intent!=="PURCHASE"?{intent:String(row.intent)}:{})}))}};
  }
  if (reference.subjectType === "PO_REVISION") {
    const [revisions]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("pur_po_revisions")} WHERE id=? FOR UPDATE`,[reference.subjectId]);
    const revision=revisions[0]; if (!revision) throw new PurchaseError("PO_REVISION_NOT_FOUND",404);
    const [orders]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("pur_po_header")} WHERE id=? FOR UPDATE`,[revision.po_id]);
    if (!orders[0]) throw new PurchaseError("PO_NOT_FOUND",404);
    if (actor && !actor.permissions.includes("PURCHASE_VIEW") && !actor.permissions.includes("PURCHASE_ORDER") && !actor.permissions.includes("PURCHASE_APPROVE")) throw new PurchaseError("APPROVAL_SCOPE_FORBIDDEN",403);
    const document=typeof revision.snapshot_json==="string"?JSON.parse(revision.snapshot_json):revision.snapshot_json;
    if (!document || documentHash(document)!==revision.document_hash) throw new PurchaseError("PO_REVISION_HASH_MISMATCH");
    return {version:Number(orders[0].document_version),makerId:String(revision.created_by),document,currency:String(orders[0].currency)};
  }
  if (reference.subjectType === "WOV_ASSIGNMENT") {
    const [assignments]=await connection.query<RowDataPacket[]>(`SELECT *,LEFT(DATE_FORMAT(target_at,'%Y-%m-%d %H:%i:%s.%f'),23) AS target_text FROM ${p("vnd_wo_vendor_assignments")} WHERE id=? FOR UPDATE`,[reference.subjectId]);
    const assignment=assignments[0]; if (!assignment) throw new PurchaseError("WOV_ASSIGNMENT_NOT_FOUND",404);
    const [headers]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("vnd_wo_vendor")} WHERE id=? FOR UPDATE`,[assignment.wov_id]);
    if (!headers[0]) throw new PurchaseError("WOV_NOT_FOUND",404);
    if (actor) await assertDocumentScope(connection,env,headers[0],actor);
    const [items]=await connection.query<RowDataPacket[]>(`SELECT id,wov_item_id,qty FROM ${p("vnd_wo_vendor_assignment_items")} WHERE assignment_id=? ORDER BY id FOR UPDATE`,[assignment.id]);
    const document={type:"WOV_ASSIGNMENT",id:String(assignment.id),wovId:String(assignment.wov_id),vendorId:String(assignment.vendor_id),targetAt:scalar(assignment.target_text),version:Number(assignment.document_version),items:items.map(row=>fields(row,["id","wov_item_id","qty"])),...wovCommercialTerms({executionLocation:assignment.execution_location,scopeDescription:assignment.scope_description,agreedAmount:scalar(assignment.agreed_amount),currencyCode:assignment.currency_code})};
    if (documentHash(document)!==assignment.document_hash) throw new PurchaseError("WOV_ASSIGNMENT_HASH_MISMATCH");
    return {version:Number(assignment.document_version),makerId:String(assignment.maker_id),document,...(assignment.currency_code?{currency:String(assignment.currency_code)}:{})};
  }
  throw new PurchaseError("APPROVAL_SUBJECT_UNAVAILABLE");
}

export async function assertPurchaseDocumentApproved(connection: PoolConnection,env: Env,reference: ApprovalReference): Promise<{id:string}> {
  if(reference.subjectType==="PR"||reference.subjectType==="WOV"){
    const table=qualifyTable(env.PURCHASE_DB_NAME,reference.subjectType==="PR"?"pur_pr_header":"vnd_wo_vendor");
    const [rows]=await connection.query<RowDataPacket[]>(`SELECT status FROM ${table} WHERE id=? FOR UPDATE`,[reference.subjectId]);
    if(!rows[0]||["CANCELLED","REJECTED"].includes(rows[0].status))throw new PurchaseError("REQUEST_CLOSED");
  }
  const locked=await lockPurchaseApprovalDocument(connection,env,reference);
  return assertFinalApproval(connection,{...reference,documentVersion:locked.version,documentHash:documentHash(locked.document)},env);
}

export async function assertPurchaseReceived(connection: PoolConnection,env: Env,reference: ApprovalReference): Promise<void> {
  if(reference.subjectType!=="PR"&&reference.subjectType!=="WOV")throw new PurchaseError("INVALID_PURCHASE_REQUEST");
  const [rows]=await connection.query<RowDataPacket[]>(`SELECT document_version,purchase_received_by,purchase_received_version FROM ${qualifyTable(env.PURCHASE_DB_NAME,reference.subjectType==="PR"?"pur_pr_header":"vnd_wo_vendor")} WHERE id=? FOR UPDATE`,[reference.subjectId]);
  if(!rows[0]?.purchase_received_by||Number(rows[0].purchase_received_version)!==Number(rows[0].document_version))throw new PurchaseError("PURCHASE_ACCEPTANCE_REQUIRED");
  await assertPurchaseDocumentApproved(connection,env,reference);
}

async function operationalSubmit(connection: PoolConnection, env: Env, reference: ApprovalReference, actor: AuthUser): Promise<LockedApprovalDocument> {
  const current=await currentBusinessActor(connection,env,actor.employeeId);
  const createPermission=reference.subjectType==="PR"?"PR_CREATE":"VENDOR_CREATE";
  if(!["KD","KP"].includes(current.role??"") || !current.permissions.some(permission=>permission===createPermission||reference.subjectType==="WOV"&&permission==="WOV_CREATE")) throw new PurchaseError("APPROVAL_SUBMIT_FORBIDDEN",403);
  const table=qualifyTable(env.PURCHASE_DB_NAME,reference.subjectType==="PR"?"pur_pr_header":"vnd_wo_vendor");
  const [rows]=await connection.query<RowDataPacket[]>(`SELECT h.*,e.division_id AS creator_division_id FROM ${table} h JOIN ${qualifyTable(env.CORE_DB_NAME,"sm_employee")} e ON e.employee_id=h.requested_by WHERE h.id=? FOR UPDATE`,[reference.subjectId]);
  const row=rows[0];
  if(!row||["REJECTED","CANCELLED"].includes(row.status))throw new PurchaseError("APPROVAL_DOCUMENT_CLOSED");
  const divisionId=row.request_division_id??row.creator_division_id;
  if(!divisionId)throw new PurchaseError("APPROVAL_DIVISION_ALLOCATION_REQUIRED");
  if(current.role==="KP"&&!row.request_division_id)throw new PurchaseError("APPROVAL_DIVISION_ALLOCATION_REQUIRED");
  if(current.role==="KD" && current.divisionId!==Number(divisionId) && !actor.scope.managedDivisionIds.includes(Number(divisionId)))throw new PurchaseError("APPROVAL_SUBMIT_FORBIDDEN",403);
  if(current.role==="KP"&&!actor.scope.canViewAllUnits&&!actor.scope.unitIds.includes(String(row.car_id))&&!actor.scope.managedDivisionIds.includes(Number(divisionId)))throw new PurchaseError("APPROVAL_SUBMIT_FORBIDDEN",403);
  if(row.submitted_by&&row.submitted_by!==actor.employeeId)throw new PurchaseError("APPROVAL_ALREADY_SUBMITTED");
  if(!row.submitted_by){
    await connection.execute(`UPDATE ${table} SET submitted_by=?,submitted_at=UTC_TIMESTAMP(3),request_division_id=? WHERE id=?`,[actor.employeeId,divisionId,reference.subjectId]);
    await insertAuditLog(connection,env.PURCHASE_DB_NAME,env.AUDIT_DB_NAME??"sms_log",{actorId:actor.employeeId,actorName:actor.fullName,action:"procurement.submit",module:reference.subjectType,recordId:reference.subjectId,newValue:{recommenderId:row.requested_by,submitterId:actor.employeeId,divisionId}});
  }
  return lockPurchaseApprovalDocument(connection,env,reference,actor);
}

async function operationalPolicy(connection: PoolConnection, env: Env, reference: ApprovalReference, locked: LockedApprovalDocument): Promise<ApprovalPolicy> {
  const data=locked.document as {header:Record<string,string|null>};
  if(!data.header.submitted_by)throw new PurchaseError("APPROVAL_OFFICIAL_SUBMISSION_REQUIRED");
  const submitter=await currentBusinessActor(connection,env,data.header.submitted_by);
  if(!["KD","KP"].includes(submitter.role??""))throw new PurchaseError("APPROVAL_SUBMITTER_REVOKED");
  const core=(table:string)=>qualifyTable(env.CORE_DB_NAME,table);
  const permission=reference.subjectType==="PR"?"PR_APPROVE":"VENDOR_APPROVE";
  const [candidates]=await connection.query<RowDataPacket[]>(`SELECT DISTINCT e.employee_id,e.role_id,r.role_name,
    EXISTS(SELECT 1 FROM ${core("employee_managed_divisions")} d WHERE d.employee_id=e.employee_id AND d.division_id=?) manages_division,
    EXISTS(SELECT 1 FROM ${core("car_project_assignment")} a WHERE a.car_id=? AND a.ended_at IS NULL AND a.kp_id=e.employee_id) unit_kp,
    EXISTS(SELECT 1 FROM ${core("car_project_assignment")} a WHERE a.car_id=? AND a.ended_at IS NULL AND a.advisor_id=e.employee_id) unit_qa,
    EXISTS(SELECT 1 FROM ${core("sys_role_permissions")} gr JOIN ${core("sys_permissions")} gp ON gp.id=gr.permission_id WHERE gr.role_id=e.role_id AND gp.permission_code='view_all_units') global_units
    FROM ${core("sm_employee")} e JOIN ${core("sm_role")} r ON r.id=e.role_id
    JOIN ${core("sys_role_permissions")} rp ON rp.role_id=e.role_id JOIN ${core("sys_permissions")} p ON p.id=rp.permission_id
    WHERE e.is_active=1 AND p.permission_code=? ORDER BY e.employee_id`,[data.header.request_division_id,data.header.car_id,data.header.car_id,permission]);
  let qaMode:"IF_ASSIGNED"|"REQUIRED"|"SKIP"="IF_ASSIGNED",version="operational-20261128";
  const [versions]=await connection.query<RowDataPacket[]>(`SELECT CAST(v.id AS CHAR) id FROM ${core("sm_approval_workflow_versions")} v JOIN ${core("sm_approval_workflows")} w ON w.id=v.workflow_id WHERE w.is_active=1 AND v.is_published=1 AND v.transaction_type=? AND v.effective_from<=UTC_TIMESTAMP(3) AND (v.effective_until IS NULL OR v.effective_until>UTC_TIMESTAMP(3))`,[reference.subjectType]);
  if(versions.length>1)throw new PurchaseError("APPROVAL_POLICY_AMBIGUOUS");
  if(versions[0]){
    const [steps]=await connection.query<RowDataPacket[]>(`SELECT condition_code FROM ${core("sm_approval_workflow_steps")} WHERE workflow_version_id=? AND step_code IN ('QA','PENDING_ADV')`,[versions[0].id]);
    if(steps.length!==1||!["QA_REQUIRED","QA_IF_ASSIGNED","QA_SKIP"].includes(String(steps[0].condition_code)))throw new PurchaseError("APPROVAL_QA_CONFIGURATION_REQUIRED");
    qaMode=String(steps[0].condition_code).replace("QA_","") as "IF_ASSIGNED"|"REQUIRED"|"SKIP";version=`operational:${versions[0].id}`;
  }
  const stage=(role:"KP"|"QA"|"PM",code:string):ApprovalStage=>({code,permission,roleIds:[],requiredCount:1,employeeIds:candidates.filter(row=>businessRole(row.role_name)===role&&(role==="PM"||role==="KP"&&(Number(row.unit_kp)===1||Number(row.global_units)===1)||role==="QA"&&(Number(row.unit_qa)===1||Number(row.manages_division)===1||Number(row.global_units)===1))).map(row=>String(row.employee_id)).filter(id=>id!==locked.makerId)});
  const stages:ApprovalStage[]=[];
  if(submitter.role!=="KP")stages.push(stage("KP","PENDING_KP"));
  const qa=stage("QA","PENDING_ADV");
  const qaAssigned=candidates.some(row=>businessRole(row.role_name)==="QA"&&(Number(row.unit_qa)===1||Number(row.manages_division)===1));
  if(qaMode==="REQUIRED"||qaMode==="IF_ASSIGNED"&&qaAssigned)stages.push(qa);
  stages.push(stage("PM",reference.subjectType==="PR"?"PENDING_MP":"PENDING_PM"));
  if(stages.some(stage=>!stage.employeeIds.length))throw new PurchaseError("APPROVAL_POLICY_NOT_CONFIGURED");
  const policy={version:`${version}:${qaMode}:${submitter.role}`,makerChecker:true,stages};
  return {...policy,hash:documentHash(policy)};
}

export function createPurchaseApprovalAdapters(env: Env): Partial<Record<ApprovalReference["subjectType"],ApprovalSubjectAdapter>> {
  const adapters: Partial<Record<ApprovalReference["subjectType"],ApprovalSubjectAdapter>>={};
  for(const subjectType of ["PR","WOV","PO_REVISION","WOV_ASSIGNMENT"] as const) adapters[subjectType]={
    lock:(connection,reference,actor)=>lockPurchaseApprovalDocument(connection,env,reference,actor),
    ...(["PR","WOV"].includes(subjectType)?{
      submit:(connection:PoolConnection,reference:ApprovalReference,actor:AuthUser)=>operationalSubmit(connection,env,reference,actor),
      policy:(connection:PoolConnection,reference:ApprovalReference,document:LockedApprovalDocument)=>operationalPolicy(connection,env,reference,document),
    }:{}),
    authorizeDecision:async(connection,reference,actor,stage)=>{
      const current=await currentBusinessActor(connection,env,actor.employeeId);
      if(!current.permissions.includes(stage.permission)||!stage.employeeIds.includes(actor.employeeId)&&!stage.roleIds.includes(current.roleId))throw new PurchaseError("APPROVAL_ACTOR_REVOKED",403);
      if(["PR","WOV"].includes(subjectType)){
        const expected=stage.code==="PENDING_KP"?"KP":stage.code==="PENDING_ADV"?"QA":"PM";
        if(current.role!==expected)throw new PurchaseError("APPROVAL_STAGE_FORBIDDEN",403);
      }
    },
    onFinal:async(connection,reference,decision)=>{
      if(subjectType==="PR"||subjectType==="WOV") {
        await connection.execute(`UPDATE ${qualifyTable(env.PURCHASE_DB_NAME,subjectType==="PR"?"pur_pr_header":"vnd_wo_vendor")} SET acc_tracking=?,status=IF(?='REJECTED','REJECTED',status) WHERE id=?`,[decision==="APPROVED"?"APPROVED":"PENDING_ADV",decision,reference.subjectId]);
      }
      if(decision==="APPROVED"&&(subjectType==="PR"||subjectType==="WOV")){
        const [recipients]=await connection.query<RowDataPacket[]>(`SELECT e.employee_id,r.role_name FROM ${qualifyTable(env.CORE_DB_NAME,"sm_employee")} e JOIN ${qualifyTable(env.CORE_DB_NAME,"sm_role")} r ON r.id=e.role_id JOIN ${qualifyTable(env.CORE_DB_NAME,"sm_divisi")} d ON d.id=e.division_id JOIN ${qualifyTable(env.CORE_DB_NAME,"sys_role_permissions")} rp ON rp.role_id=e.role_id JOIN ${qualifyTable(env.CORE_DB_NAME,"sys_permissions")} p ON p.id=rp.permission_id WHERE e.is_active=1 AND d.code='PRC' AND p.permission_code='PURCHASE_ACCEPT'`);
        const employeeIds=recipients.filter(row=>businessRole(row.role_name)==="KD").map(row=>String(row.employee_id));
        await emitTransactionEvent(connection,{...env,AUDIT_DB_NAME:env.AUDIT_DB_NAME??"sms_log"},{eventType:"notification.requested",aggregateReference:`${subjectType}:${reference.subjectId}`,payload:{employeeIds,title:`${subjectType} siap diterima Purchasing`,body:"Pengajuan selesai disetujui dan menunggu penerimaan untuk diproses.",data:{subjectType,subjectId:reference.subjectId}}});
      }
      return {subjectId:reference.subjectId,decision};
    },
  };
  return adapters;
}
