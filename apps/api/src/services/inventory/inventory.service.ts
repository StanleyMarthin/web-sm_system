import { randomUUID } from "node:crypto";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import { inventoryListSortFields, inventoryCommandSchema, warehouseRequestPolicySchema, type InventoryCommand, type InventoryCommandResult, type InventoryWorkspace, type InventoryReadOptions } from "@smsystem/contracts/inventory";
import { permissionCodes } from "@smsystem/permissions";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { getMySqlPool } from "@/db/mysql";
import { qualifyTable } from "@/db/identifier";
import { assertFinalApproval, loadApprovalPolicy, type ApprovalSubjectAdapter, type ApprovalSubjectType, type ApprovalStage } from "@/services/approval/approval.service";
import { businessRole, currentBusinessActor } from "@/services/rbac/business-role";
import { documentHash, emitTransactionEvent, runBusinessTransaction } from "@/services/transactions/business-transaction";
import { parseDecimal,formatDecimal,parseQuantity, formatQuantity } from "@/services/transactions/decimal";
import { InventoryError, getAvailability, lockAssemblyGroup, postInventory, positionFromBalance, preservePhysicalPosition, reverseInventory, type InventoryBalance } from "./inventory-engine";
import { assemblyLoanReference, configureAssemblyComponent, postAssembly } from "./assembly.service";
import { recordMaterialIssue, settleMaterialIssue } from "./material.service";
import { applySubstitution, assertSubstitution } from "./inventory-substitution";
import { DefaultInventoryReportsService } from "./inventory-reports.service";
import type { InventoryReportResult } from "@smsystem/contracts/inventory-reports";
import {applyInventoryCatalog,catalogCommandPermission} from "./inventory-catalog.service";
import { applyPartAllocation, partAllocationContext } from "./inventory-part-allocations.service";
import {insertAuditLog} from "@/repositories/audit/audit.repo";
import {expireLockedReservations} from "./reservation-expiry.service";
import { validateUploadTicketForPublicUrl } from "@/security/upload-ticket";

export interface InventoryService {
  report?(input:unknown,actor:AuthUser):Promise<InventoryReportResult>;
  read(section: string, actor: AuthUser, own?: boolean, options?: InventoryReadOptions): Promise<InventoryWorkspace>;
  execute(input: unknown, actor: AuthUser): Promise<InventoryCommandResult>;
}

const has = (actor: AuthUser, ...permissions: string[]) => permissions.some(permission => actor.permissions.includes(permission));
const requireAny = (actor: AuthUser, ...permissions: string[]) => { if (!has(actor, ...permissions)) throw new InventoryError("INVENTORY_FORBIDDEN", 403); };
const qty = (value: unknown) => formatQuantity(parseQuantity(String(value)));
const positive = (value: string) => { const result = parseQuantity(value); if (result <= 0n) throw new InventoryError("INVENTORY_POSITIVE_QUANTITY_REQUIRED", 400); return result; };
const sqlDate = (value: string) => new Date(value).toISOString().slice(0, 23).replace("T", " ");

export class DefaultInventoryService implements InventoryService {
  constructor(private readonly pool: Pick<Pool, "getConnection"> = getMySqlPool(), private readonly env: ApiEnv = getApiEnv()) {}
  private wh(table: string) { return qualifyTable(this.env.WAREHOUSE_DB_NAME, table); }
  private core(table: string) { return qualifyTable(this.env.CORE_DB_NAME, table); }
  report(input:unknown,actor:AuthUser){return new DefaultInventoryReportsService(this.pool,this.env).read(input,actor);}

  private async unit(connection: PoolConnection, id: string, actor: AuthUser) {
    const params: unknown[] = [id];
    const clauses: string[] = [];
    if (actor.scope.unitIds.length) { clauses.push(`c.id IN (${actor.scope.unitIds.map(() => "?").join(",")})`); params.push(...actor.scope.unitIds); }
    if (actor.scope.canViewAssignedUnits) {
      clauses.push(`EXISTS(SELECT 1 FROM ${this.core("car_project_assignment")} a WHERE a.car_id=c.id AND a.ended_at IS NULL AND (a.kp_id=? OR a.advisor_id=? OR a.kd_id=?))`);
      params.push(actor.employeeId, actor.employeeId, actor.employeeId);
    }
    const divisionIds = [...new Set([...actor.scope.divisionIds, ...actor.scope.managedDivisionIds])];
    if (divisionIds.length) { clauses.push(`EXISTS(SELECT 1 FROM ${this.core("sm_jobdesc_countdown")} d WHERE d.car_id=c.id AND d.division_id IN (${divisionIds.map(() => "?").join(",")}))`); params.push(...divisionIds); }
    const [rows] = await connection.query<RowDataPacket[]>(`SELECT c.id,c.unit_name FROM ${this.core("cars")} c WHERE c.id=? ${actor.scope.canViewAllUnits ? "" : `AND (${clauses.join(" OR ") || "FALSE"})`} FOR SHARE`, params);
    if (!rows[0]) throw new InventoryError("INVENTORY_UNIT_SCOPE_DENIED", 403);
    return rows[0];
  }

  private async balance(connection: PoolConnection, id: string, actor: AuthUser, lock = true): Promise<InventoryBalance> {
    const [rows] = await connection.query<InventoryBalance[]>(`SELECT *,CAST(row_version AS CHAR) row_version FROM ${this.wh("wh_inventory_balances")} WHERE id=? ${lock ? "FOR UPDATE" : ""}`, [id]);
    if (!rows[0]) throw new InventoryError("INVENTORY_BALANCE_NOT_FOUND", 404);
    const currentUnit = await this.balanceUnit(connection, rows[0]);
    if (currentUnit) await this.unit(connection, currentUnit, actor);
    return rows[0];
  }

  private async balanceUnit(connection: PoolConnection, balance: InventoryBalance): Promise<string | null> {
    if (!balance.stock_card_item_id && !balance.inventory_item_id) return null;
    const [rows] = await connection.query<RowDataPacket[]>(`SELECT COALESCE(p.current_car_id,c.car_id) car_id
      FROM ${this.wh("wh_inventory_balances")} b
      LEFT JOIN ${this.wh("wh_stock_card_items")} ci ON ci.id=b.stock_card_item_id
      LEFT JOIN ${this.wh("wh_stock_card")} c ON c.id=ci.stock_card_id
      LEFT JOIN ${this.wh("wh_inventory_items")} p ON p.id=b.inventory_item_id WHERE b.id=?`, [balance.id]);
    if (!rows[0] || balance.stock_card_item_id && !rows[0].car_id) throw new InventoryError("INVENTORY_CARD_ITEM_MISMATCH");
    return rows[0].car_id ? String(rows[0].car_id) : null;
  }

  private async assertRequestBalance(connection: PoolConnection, balance: InventoryBalance, carId: string, unitTransfer = false): Promise<void> {
    const currentUnit = await this.balanceUnit(connection, balance);
    if (currentUnit && currentUnit !== carId && !unitTransfer) throw new InventoryError("INVENTORY_REQUEST_UNIT_MISMATCH");
    const [parties] = await connection.query<RowDataPacket[]>(`SELECT party_type,customer_account_id FROM ${this.wh("wh_inventory_parties")} WHERE id=?`, [balance.owner_party_id]);
    if (!parties[0]) throw new InventoryError("INVENTORY_PARTY_NOT_FOUND", 404);
    if (parties[0].party_type === "CUSTOMER") {
      const [owners] = await connection.query<RowDataPacket[]>(`SELECT ac.account_id FROM ${qualifyTable(this.env.CLIENT_DB_NAME,"sm_portal_account_cars")} ac
        JOIN ${qualifyTable(this.env.CLIENT_DB_NAME,"sm_portal_accounts")} a ON a.id=ac.account_id
        WHERE ac.car_id=? AND ac.account_id=? AND a.is_active=1`, [carId,parties[0].customer_account_id]);
      if (owners.length !== 1) throw new InventoryError("INVENTORY_CUSTOMER_OWNER_MISMATCH");
    }
  }

  private async requestDocument(connection: PoolConnection, id: string, actor: AuthUser) {
    const [headers] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_transactions")} WHERE id=? FOR UPDATE`, [id]);
    const header = headers[0];
    if (!header) throw new InventoryError("INVENTORY_REQUEST_NOT_FOUND", 404);
    if (header.requester_id !== actor.employeeId && header.employee_id !== actor.employeeId) await this.unit(connection, header.car_id, actor);
    const [items] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_transaction_items")} WHERE transaction_id=? ORDER BY id FOR UPDATE`, [id]);
    if (!items.length) throw new InventoryError("INVENTORY_LEGACY_REQUEST_REQUIRES_CANONICAL_DETAILS");
    return { header, items, version: Number(header.document_version), makerId: String(header.requester_id ?? header.employee_id), document: {
      id: header.id, carId: header.car_id, requesterId: header.requester_id ?? header.employee_id, divisionId: header.division_id, notes: header.notes ?? null,
      ...(header.item_condition ? { itemCondition: header.item_condition } : {}),
      ...(header.photo_urls && JSON.stringify(typeof header.photo_urls === "string" ? JSON.parse(header.photo_urls) : header.photo_urls) !== "[]" ? { photoUrls: typeof header.photo_urls === "string" ? JSON.parse(header.photo_urls) : header.photo_urls } : {}),
      items: items.map(item => ({ id:item.id,itemId:item.item_id,purpose:item.purpose,quantity:qty(item.revised_qty),countdownId:item.countdown_id ?? null,masterPanelId:item.master_panel_id ?? null,returnDeadlineAt:item.return_deadline_at ? new Date(item.return_deadline_at).toISOString() : null })),
    } };
  }

  private async requestItem(connection: PoolConnection, id: string, actor: AuthUser) {
    const [refs] = await connection.query<RowDataPacket[]>(`SELECT transaction_id FROM ${this.wh("wh_transaction_items")} WHERE id=?`, [id]);
    if (!refs[0]) throw new InventoryError("INVENTORY_REQUEST_ITEM_NOT_FOUND", 404);
    const request = await this.requestDocument(connection, refs[0].transaction_id, actor);
    return { ...request, item: request.items.find(item => item.id === id)! };
  }

  private async approvedRequest(connection: PoolConnection, request: Awaited<ReturnType<DefaultInventoryService["requestDocument"]>>) {
    if (request.header.document_status !== "APPROVED") throw new InventoryError("FINAL_APPROVAL_REQUIRED");
    await assertFinalApproval(connection, { subjectType:"WAREHOUSE_REQUEST",subjectId:String(request.header.id),documentVersion:request.version,documentHash:documentHash(request.document) }, this.env);
  }

  private async warehousePolicy(connection:PoolConnection,reference:{subjectType:ApprovalSubjectType;subjectId:string},request:Awaited<ReturnType<DefaultInventoryService["requestDocument"]>>) {
    const requester=await currentBusinessActor(connection,this.env,request.makerId);
    let needsKd=false;
    for(const item of request.items){
      const [masters]=await connection.query<RowDataPacket[]>(`SELECT item_category,request_approval_policy FROM ${this.wh("wh_item_master")} WHERE id=?`,[item.item_id]);
      const master=masters[0];if(!master)throw new InventoryError("INVENTORY_ITEM_NOT_FOUND",404);
      let routine=false;
      if(master.request_approval_policy){
        const policy=warehouseRequestPolicySchema.parse(typeof master.request_approval_policy==="string"?JSON.parse(master.request_approval_policy):master.request_approval_policy);
        if(policy.category!==master.item_category)throw new InventoryError("WAREHOUSE_REQUEST_POLICY_CATEGORY_MISMATCH");
        routine=policy.purposes.includes(item.purpose)&&policy.requesterRoles.includes(requester.role??"MEMBER")&&["ROUTINE","ROUTINE_TOOLS"].includes(policy.needType);
      }
      if(!routine&&!["MATERIAL","LOAN"].includes(item.purpose))return loadApprovalPolicy(connection,this.env,reference,request);
      if(!routine&&requester.role!=="KD")needsKd=true;
    }
    const permission=needsKd?permissionCodes.warehouseApprove:permissionCodes.warehouseIssue;
    const [actors]=await connection.query<RowDataPacket[]>(`SELECT DISTINCT e.employee_id,r.role_name,e.division_id,
      EXISTS(SELECT 1 FROM ${this.core("employee_managed_divisions")} d WHERE d.employee_id=e.employee_id AND d.division_id=?) manages_division
      FROM ${this.core("sm_employee")} e JOIN ${this.core("sm_role")} r ON r.id=e.role_id
      JOIN ${this.core("sys_role_permissions")} rp ON rp.role_id=e.role_id JOIN ${this.core("sys_permissions")} p ON p.id=rp.permission_id
      WHERE e.is_active=1 AND p.permission_code=? ORDER BY e.employee_id`,[request.header.division_id,permission]);
    const employees=actors.filter(row=>row.employee_id!==request.makerId&&(!needsKd||businessRole(row.role_name)==="KD"&&(Number(row.division_id)===Number(request.header.division_id)||Number(row.manages_division)===1))).map(row=>String(row.employee_id));
    if(!employees.length)throw new InventoryError("APPROVAL_POLICY_NOT_CONFIGURED");
    const policy={version:`warehouse-operational-20261128:${needsKd?"KD":"STAFF_VERIFY"}`,makerChecker:true,stages:[{code:needsKd?"PENDING_KD":"PENDING_WAREHOUSE_VERIFICATION",permission,employeeIds:employees,roleIds:[],requiredCount:1}]};
    return {...policy,hash:documentHash(policy)};
  }

  private async replacementDocument(connection:PoolConnection,id:string,actor:AuthUser){
    const [rows]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_part_replacements")} WHERE id=? FOR UPDATE`,[id]);
    const row=rows[0];if(!row)throw new InventoryError("INVENTORY_REPLACEMENT_NOT_FOUND",404);
    const [panels]=await connection.query<RowDataPacket[]>(`SELECT car_id FROM ${this.core("master_panels")} WHERE id=?`,[row.master_panel_id]);
    await this.unit(connection,String(panels[0].car_id),actor);
    return{row,version:Number(row.document_version),makerId:String(row.disposition_requested_by),document:{id:String(row.id),masterPanelId:Number(row.master_panel_id),oldBalanceId:String(row.old_balance_id),newBalanceId:String(row.new_balance_id),currentBalanceId:String(row.current_balance_id),oldReceiptItemId:String(row.old_receipt_item_id),newInstallationItemId:String(row.new_installation_item_id),oldQuantity:qty(row.old_qty),newQuantity:qty(row.new_qty),disposition:String(row.disposition),reason:String(row.reason),requestedBy:String(row.disposition_requested_by),occurredAt:new Date(row.occurred_at).toISOString(),createdBy:String(row.created_by)}};
  }

  private async replacementDisposition(connection:PoolConnection,id:string,disposition:"RETURN_CUSTOMER"|"SCRAP",actor:AuthUser){
    const {row}=await this.replacementDocument(connection,id,actor);
    const balance=await this.balance(connection,String(row.current_balance_id),actor,false);
    if(disposition==="RETURN_CUSTOMER"){
      requireAny(actor,permissionCodes.warehouseReturn);
      const [owners]=await connection.query<RowDataPacket[]>(`SELECT party_type FROM ${this.wh("wh_inventory_parties")} WHERE id=? AND is_active=1`,[balance.owner_party_id]);
      if(owners[0]?.party_type!=="CUSTOMER")throw new InventoryError("INVENTORY_CUSTOMER_OWNER_MISMATCH");
    }
    if(disposition==="SCRAP"&&balance.availability_state==="HOLD"){
      await connection.execute(`UPDATE ${this.wh("wh_part_replacements")} SET document_status='SUBMITTED' WHERE id=?`,[id]);
      return{id,status:"SUBMITTED",version:Number(row.document_version)};
    }
    const posting=await postInventory(connection,{businessEventKey:`replacement:${id}:v${row.document_version}:${disposition}`,movementType:disposition==="SCRAP"?"QC_DISPOSITION":"CUSTOMER_RETURN",items:[{itemId:balance.item_id,sourceBalanceId:balance.id,quantity:qty(row.old_qty),presenceMove:Boolean(balance.inventory_item_id),...(disposition==="SCRAP"?{destination:{...positionFromBalance(balance),availabilityState:"HOLD" as const}}:{})}]},actor.employeeId,this.env.WAREHOUSE_DB_NAME);
    const status=disposition==="SCRAP"?"SUBMITTED":"RETURNED";
    await connection.execute(`UPDATE ${this.wh("wh_part_replacements")} SET current_balance_id=?,disposition_movement_id=?,document_status=? WHERE id=?`,[posting.items[0].destinationBalanceId??balance.id,posting.movementId,status,id]);
    return{id,status,version:Number(row.document_version),movementId:posting.movementId};
  }

  approvalAdapters(): Partial<Record<ApprovalSubjectType, ApprovalSubjectAdapter>> {
    return {
      PART_REPLACEMENT:{
        lock:async(connection,reference,actor)=>{
          requireAny(actor,permissionCodes.inventoryPost,permissionCodes.warehouseIssue,permissionCodes.warehouseApprove);
          const locked=await this.replacementDocument(connection,reference.subjectId,actor);
          if(locked.row.disposition!=="SCRAP"||!["SUBMITTED","SCRAPPED","REJECTED"].includes(locked.row.document_status))throw new InventoryError("INVENTORY_APPROVAL_STATE_INVALID");
          return locked;
        },
        policy:async(connection,reference,locked)=>{
          const [configured]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.core("sm_approval_workflow_versions")} WHERE transaction_type=? AND is_published=1`,[reference.subjectType]);
          if(configured.length){const policy=await loadApprovalPolicy(connection,this.env,reference,locked);if(!policy.makerChecker||policy.stages.at(-1)?.code!=="PENDING_PM")throw new Error("APPROVAL_PM_REQUIRED");return policy;}
          const [eligible]=await connection.query<RowDataPacket[]>(`SELECT DISTINCT e.employee_id,r.role_name FROM ${this.core("sm_employee")} e JOIN ${this.core("sm_role")} r ON r.id=e.role_id JOIN ${this.core("sys_role_permissions")} rp ON rp.role_id=r.id JOIN ${this.core("sys_permissions")} p ON p.id=rp.permission_id WHERE e.is_active=1 AND p.permission_code=? ORDER BY e.employee_id`,[permissionCodes.warehouseApprove]);
          const employeeIds=eligible.filter(row=>businessRole(row.role_name)==="PM"&&row.employee_id!==locked.makerId).map(row=>String(row.employee_id));
          if(!employeeIds.length)throw new Error("APPROVAL_POLICY_NOT_CONFIGURED");
          const policy={version:"part-disposition-pm-required-20261201",makerChecker:true,stages:[{code:"PENDING_PM",permission:permissionCodes.warehouseApprove,employeeIds,roleIds:[],requiredCount:1}]};
          return{...policy,hash:documentHash(policy)};
        },
        authorizeDecision:async(connection,_reference,actor,stage)=>{
          const current=await currentBusinessActor(connection,this.env,actor.employeeId);
          if(!current.permissions.includes(stage.permission)||!stage.employeeIds.includes(actor.employeeId)&&!stage.roleIds.includes(current.roleId)||!(stage.code==="PENDING_PM"?current.role==="PM":["KP","PM","WAREHOUSE_HEAD"].includes(current.role??"")))throw new Error("APPROVAL_ACTOR_REVOKED");
        },
        onFinal:async(connection,reference,decision,actor)=>{
          const {row,document}=await this.replacementDocument(connection,reference.subjectId,actor);
          const current=await this.balance(connection,String(row.current_balance_id),actor,false),original=await this.balance(connection,String(row.old_balance_id),actor,false);
          const posting=decision==="REJECTED"&&current.id===original.id?null:await postInventory(connection,{businessEventKey:`replacement:${row.id}:v${row.document_version}:${decision}`,movementType:decision==="APPROVED"?"SCRAP":"QC_DISPOSITION",items:[{itemId:current.item_id,sourceBalanceId:current.id,quantity:qty(row.old_qty),presenceMove:Boolean(current.inventory_item_id),...(decision==="REJECTED"?{destination:positionFromBalance(original)}:{})}]},actor.employeeId,this.env.WAREHOUSE_DB_NAME);
          const [result]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.core("sm_approval_results")} WHERE part_replacement_id=? AND document_version=?`,[row.id,row.document_version]);
          await connection.execute(`UPDATE ${this.wh("wh_part_replacements")} SET disposition_authorization_ref=?,disposition_movement_id=?,current_balance_id=?,document_status=? WHERE id=?`,[result[0].id,posting?.movementId??row.disposition_movement_id,posting?.items[0].destinationBalanceId??current.id,decision==="APPROVED"?"SCRAPPED":"REJECTED",row.id]);
          await insertAuditLog(connection,this.env.WAREHOUSE_DB_NAME,this.env.AUDIT_DB_NAME,{actorId:actor.employeeId,actorName:actor.fullName,action:"replacement.finalize",module:"wh_part_replacements",recordId:String(row.id),oldValue:document,newValue:{...document,status:decision==="APPROVED"?"SCRAPPED":"REJECTED",authorizationReference:result[0].id,movementId:posting?.movementId??null}});
        },
      },
      WAREHOUSE_REQUEST: {
        lock: async (connection, reference, actor) => {
          requireAny(actor, permissionCodes.warehouseRequest, permissionCodes.warehouseApprove,permissionCodes.warehouseIssue);
          const request = await this.requestDocument(connection, reference.subjectId, actor);
          if (!["SUBMITTED","APPROVED","REJECTED"].includes(request.header.document_status)) throw new InventoryError("INVENTORY_APPROVAL_STATE_INVALID");
          return request;
        },
        policy:async(connection,reference,locked)=>this.warehousePolicy(connection,reference,locked as Awaited<ReturnType<DefaultInventoryService["requestDocument"]>>),
        authorizeDecision:async(connection,reference,actor,stage:ApprovalStage)=>{
          const current=await currentBusinessActor(connection,this.env,actor.employeeId);
          if(!current.permissions.includes(stage.permission)||!stage.employeeIds.includes(actor.employeeId))throw new InventoryError("APPROVAL_ACTOR_REVOKED",403);
          if(stage.code==="PENDING_KD"){
            const request=await this.requestDocument(connection,reference.subjectId,actor);
            const [managed]=await connection.query<RowDataPacket[]>(`SELECT 1 FROM ${this.core("employee_managed_divisions")} WHERE employee_id=? AND division_id=?`,[actor.employeeId,request.header.division_id]);
            if(current.role!=="KD"||current.divisionId!==Number(request.header.division_id)&&!managed.length)throw new InventoryError("APPROVAL_ACTOR_REVOKED",403);
          }
        },
        onFinal: async (connection, reference, decision) => {
          await connection.execute(`UPDATE ${this.wh("wh_transactions")} SET document_status=?,approval_status=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [decision,decision,reference.subjectId]);
        },
      },
      STOCK_ADJUSTMENT: {
        authorizeDecision:async(connection,_reference,actor,stage)=>{
          const current=await currentBusinessActor(connection,this.env,actor.employeeId);
          if(!current.permissions.includes(stage.permission)||!stage.employeeIds.includes(actor.employeeId)&&!stage.roleIds.includes(current.roleId))throw new InventoryError("APPROVAL_ACTOR_REVOKED",403);
        },
        lock: async (connection, reference, actor) => {
          requireAny(actor, permissionCodes.inventoryAdjust, permissionCodes.warehouseApprove);
          const [rows] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_stock_adjustments")} WHERE id=? FOR UPDATE`, [reference.subjectId]);
          const row = rows[0];
          if (!row?.count_id || !row.balance_id) throw new InventoryError("INVENTORY_COUNT_NOT_FOUND", 404);
          await this.balance(connection,row.balance_id,actor,false);
          const [counts]=await connection.query<RowDataPacket[]>(`SELECT cutoff_version,reference_presence,physical_presence,counted_at FROM ${this.wh("wh_stock_opname_items")} WHERE id=? FOR UPDATE`,[row.count_id]);
          if(!counts[0])throw new InventoryError("INVENTORY_COUNT_NOT_FOUND",404);
          return {version:Number(row.document_version),makerId:String(row.created_by),document:{id:row.id,countId:row.count_id,balanceId:row.balance_id,referenceQuantity:qty(row.reference_qty),physicalQuantity:qty(row.physical_qty),varianceQuantity:qty(row.variance_qty),cutoffVersion:String(counts[0].cutoff_version),referencePresence:Boolean(counts[0].reference_presence),physicalPresence:Boolean(counts[0].physical_presence),countedAt:new Date(counts[0].counted_at).toISOString()}};
        },
        onFinal: async (connection, reference, decision) => { await connection.execute(`UPDATE ${this.wh("wh_stock_adjustments")} SET document_status=? WHERE id=?`, [decision,reference.subjectId]); },
      },
    };
  }

  async execute(input: unknown, actor: AuthUser): Promise<InventoryCommandResult> {
    const command = inventoryCommandSchema.parse(input);
    if(command.action in catalogCommandPermission)requireAny(actor,catalogCommandPermission[command.action as keyof typeof catalogCommandPermission]);
    else if(command.action==="ALLOCATE_PART"||command.action==="RELEASE_PART_ALLOCATION")requireAny(actor,permissionCodes.warehouseStockCardManage);
    else if(command.action==="SET_ASSEMBLY_COMPONENT")requireAny(actor,permissionCodes.warehouseStockCardManage);
    else if(command.action==="FULFILL_ASSEMBLY")requireAny(actor,permissionCodes.inventoryPost,permissionCodes.warehouseIssue);
    else if(command.action==="RETURN_ASSEMBLY")requireAny(actor,permissionCodes.warehouseReturn);
    else if(command.action==="CONSUME_MATERIAL")requireAny(actor,permissionCodes.warehouseRequest,permissionCodes.inventoryPost);
    else if(command.action==="RETURN_MATERIAL")requireAny(actor,permissionCodes.warehouseReturn);
    else if(command.action==="DECIDE_SUBSTITUTION")requireAny(actor,permissionCodes.warehouseRequest);
    else if(command.action==="PROPOSE_SUBSTITUTION")requireAny(actor,permissionCodes.inventoryPost,permissionCodes.warehouseIssue);
    else if(command.action==="REQUEST_POLICY")requireAny(actor,permissionCodes.warehousePolicyManage);
    else if (command.action === "REQUEST" || command.action === "REVISE_REQUEST") requireAny(actor,permissionCodes.warehouseRequest);
    else if (command.action === "COUNT") requireAny(actor,permissionCodes.warehouseStockOpnameCreate);
    else if (["ADJUST_COUNT","REVERSE"].includes(command.action)) requireAny(actor,permissionCodes.inventoryAdjust);
    else if (command.action === "STOCK_CARD") requireAny(actor,permissionCodes.warehouseStockCardManage);
    else if (command.action === "RETURN_LOAN") requireAny(actor,permissionCodes.warehouseReturn);
    else if(command.action==="FULFILL")requireAny(actor,permissionCodes.inventoryPost,permissionCodes.warehouseIssue);
    else requireAny(actor,permissionCodes.inventoryPost);
    const { operationKey, ...request } = command;
    return runBusinessTransaction(this.pool,this.env,{operationKey,businessEventKey:command.businessEventKey,operationType:`inventory.${command.action.toLowerCase()}`,actorId:actor.employeeId,request}, async connection => {
      const result = await this.apply(connection,command,actor);
      await emitTransactionEvent(connection,this.env,{eventType:`inventory.${command.action.toLowerCase()}`,aggregateReference:result.id,payload:{...result,actorId:actor.employeeId}});
      return result;
    });
  }

  private async apply(connection: PoolConnection, command: InventoryCommand, actor: AuthUser): Promise<InventoryCommandResult> {
    if(command.action==="RECORD_REPLACEMENT"){
      const [references]=await connection.query<RowDataPacket[]>(`SELECT i.id,i.movement_id FROM ${this.wh("wh_inventory_movement_items")} i WHERE i.id IN (?,?)`,[command.oldReceiptItemId,command.newInstallationItemId]);
      if(references.length!==2)throw new InventoryError("INVENTORY_REPLACEMENT_MOVEMENT_NOT_FOUND",404);
      const movementIds=[...new Set(references.map(row=>String(row.movement_id)))].sort();
      await connection.query(`SELECT id FROM ${this.wh("wh_inventory_movements")} WHERE id IN (${movementIds.map(()=>"?").join(",")}) ORDER BY id FOR UPDATE`,movementIds);
      const [items]=await connection.query<RowDataPacket[]>(`SELECT i.*,h.movement_type,h.occurred_at FROM ${this.wh("wh_inventory_movement_items")} i JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id WHERE i.id IN (?,?) ORDER BY i.id`,[command.oldReceiptItemId,command.newInstallationItemId]);
      const old=items.find(item=>item.id===command.oldReceiptItemId)!,replacement=items.find(item=>item.id===command.newInstallationItemId)!;
      if(!["CUSTOMER_RECEIPT","OPENING_BALANCE","PURCHASE_RECEIPT"].includes(old.movement_type)||!old.destination_balance_id||replacement.movement_type!=="INSTALLATION"||!replacement.source_balance_id||!replacement.transaction_item_id)throw new InventoryError("INVENTORY_REPLACEMENT_CONTEXT_MISMATCH");
      const [reversed]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.wh("wh_inventory_movements")} WHERE reverses_movement_id IN (${movementIds.map(()=>"?").join(",")}) LIMIT 1`,movementIds);
      if(reversed.length)throw new InventoryError("INVENTORY_REPLACEMENT_REVERSED_MOVEMENT");
      const request=await this.requestItem(connection,String(replacement.transaction_item_id),actor);
      const [panels]=await connection.query<RowDataPacket[]>(`SELECT car_id FROM ${this.core("master_panels")} WHERE id=? FOR SHARE`,[command.masterPanelId]);
      if(panels[0]?.car_id!==request.header.car_id||request.item.master_panel_id&&Number(request.item.master_panel_id)!==command.masterPanelId)throw new InventoryError("INVENTORY_PANEL_UNIT_MISMATCH");
      const balance=await this.balance(connection,String(old.destination_balance_id),actor,false);
      await this.assertRequestBalance(connection,balance,String(request.header.car_id));
      if(await this.balanceUnit(connection,balance)!==request.header.car_id||balance.id===replacement.source_balance_id)throw new InventoryError("INVENTORY_REPLACEMENT_CONTEXT_MISMATCH");
      if(balance.stock_card_item_id){
        const [cards]=await connection.query<RowDataPacket[]>(`SELECT master_panel_id FROM ${this.wh("wh_stock_card_items")} WHERE id=?`,[balance.stock_card_item_id]);
        if(cards[0]?.master_panel_id&&Number(cards[0].master_panel_id)!==command.masterPanelId)throw new InventoryError("INVENTORY_PANEL_UNIT_MISMATCH");
      }
      const [physicalTypes]=await connection.query<RowDataPacket[]>(`SELECT b.id,p.item_type FROM ${this.wh("wh_inventory_balances")} b JOIN ${this.wh("wh_inventory_items")} p ON p.id=b.inventory_item_id WHERE b.id IN (?,?)`,[balance.id,replacement.source_balance_id]);
      if(physicalTypes.some(row=>row.item_type==="INDIVIDUAL"&&positive(row.id===balance.id?command.oldQuantity:command.newQuantity)!==1000000n))throw new InventoryError("INVENTORY_INDIVIDUAL_QUANTITY");
      if(balance.inventory_item_id&&!balance.presence_active)throw new InventoryError("INVENTORY_PRESENCE_NOT_ACTIVE");
      if(command.disposition==="STORE"){
        if(balance.inventory_item_id)await connection.query(`SELECT id FROM ${this.wh("wh_inventory_items")} WHERE id=? FOR UPDATE`,[balance.inventory_item_id]);
        const locked=await this.balance(connection,balance.id,actor);balance.qty=locked.qty;
      }
      const [totals]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(IF(old_receipt_item_id=?,old_qty,0)),0) old_qty,COALESCE(SUM(IF(new_installation_item_id=?,new_qty,0)),0) new_qty FROM ${this.wh("wh_part_replacements")} WHERE old_receipt_item_id=? OR new_installation_item_id=?`,[old.id,replacement.id,old.id,replacement.id]);
      if(positive(command.oldQuantity)>parseQuantity(String(old.base_qty))-parseQuantity(String(totals[0].old_qty))||positive(command.newQuantity)>parseQuantity(String(replacement.base_qty))-parseQuantity(String(totals[0].new_qty)))throw new InventoryError("INVENTORY_REPLACEMENT_QUANTITY_EXCEEDED");
      if(positive(command.oldQuantity)>parseQuantity(String(balance.qty)))throw new InventoryError("INVENTORY_INSUFFICIENT_AVAILABLE");
      const id=randomUUID();
      await connection.execute(`INSERT INTO ${this.wh("wh_part_replacements")} (id,master_panel_id,old_balance_id,new_balance_id,old_receipt_item_id,new_installation_item_id,current_balance_id,old_qty,new_qty,disposition,reason,document_status,occurred_at,created_by,disposition_requested_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,'STORED',?,?,?)`,[id,command.masterPanelId,balance.id,replacement.source_balance_id,old.id,replacement.id,balance.id,qty(command.oldQuantity),qty(command.newQuantity),command.disposition,command.reason,sqlDate(new Date(replacement.occurred_at).toISOString()),actor.employeeId,actor.employeeId]);
      const result=command.disposition==="STORE"?{id,status:"STORED",version:1}:await this.replacementDisposition(connection,id,command.disposition,actor);
      const {document}=await this.replacementDocument(connection,id,actor);
      await insertAuditLog(connection,this.env.WAREHOUSE_DB_NAME,this.env.AUDIT_DB_NAME,{actorId:actor.employeeId,actorName:actor.fullName,action:"replacement.create",module:"wh_part_replacements",recordId:id,newValue:{...document,status:result.status}});
      return result;
    }
    if(command.action==="REPLACEMENT_DISPOSITION"){
      const {row,document}=await this.replacementDocument(connection,command.replacementId,actor);
      if(Number(row.document_version)!==command.expectedVersion)throw new InventoryError("INVENTORY_DOCUMENT_CHANGED");
      if(!["STORED","REJECTED"].includes(row.document_status))throw new InventoryError("INVENTORY_REPLACEMENT_CLOSED");
      await connection.execute(`UPDATE ${this.wh("wh_part_replacements")} SET disposition=?,reason=?,disposition_requested_by=?,disposition_authorization_ref=NULL,document_version=document_version+1 WHERE id=?`,[command.disposition,command.reason,actor.employeeId,row.id]);
      const result=await this.replacementDisposition(connection,String(row.id),command.disposition,actor);
      const changed=await this.replacementDocument(connection,String(row.id),actor);
      await insertAuditLog(connection,this.env.WAREHOUSE_DB_NAME,this.env.AUDIT_DB_NAME,{actorId:actor.employeeId,actorName:actor.fullName,action:"replacement.disposition",module:"wh_part_replacements",recordId:String(row.id),oldValue:document,newValue:{...changed.document,status:result.status}});
      return result;
    }
    if(command.action==="ALLOCATE_PART"||command.action==="RELEASE_PART_ALLOCATION"){
      const context=await partAllocationContext(connection,this.env.WAREHOUSE_DB_NAME,this.env.CORE_DB_NAME,command);
      await this.unit(connection,context.carId,actor);
      const balance=await this.balance(connection,context.balanceId,actor);
      await this.assertRequestBalance(connection,balance,context.carId);
      return applyPartAllocation(connection,this.env.WAREHOUSE_DB_NAME,this.env.CORE_DB_NAME,command,actor.employeeId);
    }
    if(command.action==="MAP_ITEM_PANEL"){
      const [panels]=await connection.query<RowDataPacket[]>(`SELECT car_id FROM ${this.core("master_panels")} WHERE id=?`,[command.masterPanelId]);
      if(!panels[0])throw new InventoryError("INVENTORY_REFERENCE_NOT_FOUND",404);await this.unit(connection,String(panels[0].car_id),actor);
    }
    if(command.action in catalogCommandPermission)return applyInventoryCatalog(connection,this.env.WAREHOUSE_DB_NAME,command as import("@smsystem/contracts/inventory").InventoryCatalogCommand,actor.employeeId,this.env.CORE_DB_NAME,this.env.PURCHASE_DB_NAME,this.env.CLIENT_DB_NAME);
    if(command.action==="SETTLE_REPLACEMENT"){
      const [links]=await connection.query<RowDataPacket[]>(`SELECT original.movement_id original_movement,replacement.movement_id replacement_movement FROM ${this.wh("wh_inventory_movement_items")} original JOIN ${this.wh("wh_inventory_movement_items")} replacement ON replacement.id=? WHERE original.id=?`,[command.replacementMovementItemId,command.originalMovementItemId]);
      if(!links.length)throw new InventoryError("INVENTORY_REPLACEMENT_MOVEMENT_NOT_FOUND",404);
      const movements=[String(links[0].original_movement),String(links[0].replacement_movement)].sort();
      if(movements[0]===movements[1])throw new InventoryError("INVENTORY_REPLACEMENT_CONTEXT_MISMATCH");
      await connection.query(`SELECT id FROM ${this.wh("wh_inventory_movements")} WHERE id IN (?,?) ORDER BY id FOR UPDATE`,movements);
      const [transfers]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_part_transfers")} WHERE movement_id IN (?,?) ORDER BY id FOR UPDATE`,movements);
      const original=transfers.find(row=>row.id===command.transferId&&row.movement_id===links[0].original_movement),replacement=transfers.find(row=>row.movement_id===links[0].replacement_movement);
      if(!original||!replacement||!original.replacement_required||replacement.destination_car_id!==original.source_car_id)throw new InventoryError("INVENTORY_REPLACEMENT_CONTEXT_MISMATCH");
      for(const unitId of [...new Set([original.source_car_id,original.destination_car_id,replacement.source_car_id,replacement.destination_car_id])].sort())await this.unit(connection,String(unitId),actor);
      const [reversed]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.wh("wh_inventory_movements")} WHERE reverses_movement_id IN (?,?) LIMIT 1`,movements);
      if(reversed.length)throw new InventoryError("INVENTORY_REPLACEMENT_REVERSED_MOVEMENT");
      const [items]=await connection.query<RowDataPacket[]>(`SELECT i.id,i.item_id,i.base_qty,source.owner_party_id source_owner,destination.owner_party_id destination_owner FROM ${this.wh("wh_inventory_movement_items")} i LEFT JOIN ${this.wh("wh_inventory_balances")} source ON source.id=i.source_balance_id LEFT JOIN ${this.wh("wh_inventory_balances")} destination ON destination.id=i.destination_balance_id WHERE i.id IN (?,?) ORDER BY i.id FOR UPDATE`,[command.originalMovementItemId,command.replacementMovementItemId]);
      const issued=items.find(row=>row.id===command.originalMovementItemId)!,returned=items.find(row=>row.id===command.replacementMovementItemId)!;
      if(issued.item_id!==returned.item_id||issued.source_owner!==returned.destination_owner)throw new InventoryError("INVENTORY_REPLACEMENT_IDENTITY_MISMATCH");
      const [totals]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(IF(original_movement_item_id=?,qty,0)),0) original_qty,COALESCE(SUM(IF(replacement_movement_item_id=?,qty,0)),0) replacement_qty FROM ${this.wh("wh_replacement_resolutions")} WHERE original_movement_item_id=? OR replacement_movement_item_id=?`,[issued.id,returned.id,issued.id,returned.id]);
      const quantity=positive(command.quantity);
      if(quantity>parseQuantity(String(issued.base_qty))-parseQuantity(String(totals[0].original_qty))||quantity>parseQuantity(String(returned.base_qty))-parseQuantity(String(totals[0].replacement_qty)))throw new InventoryError("INVENTORY_REPLACEMENT_QUANTITY_EXCEEDED");
      const id=randomUUID();await connection.execute(`INSERT INTO ${this.wh("wh_replacement_resolutions")} (id,transfer_id,original_movement_item_id,replacement_movement_item_id,qty,notes,actor_id) VALUES (?,?,?,?,?,?,?)`,[id,original.id,issued.id,returned.id,qty(command.quantity),command.notes,actor.employeeId]);
      const [outstanding]=await connection.query<RowDataPacket[]>(`SELECT COUNT(*) n FROM ${this.wh("wh_inventory_movement_items")} i WHERE i.movement_id=? AND i.base_qty>COALESCE((SELECT SUM(r.qty) FROM ${this.wh("wh_replacement_resolutions")} r WHERE r.original_movement_item_id=i.id),0)`,[original.movement_id]);
      const status=Number(outstanding[0].n)?"OUTSTANDING":"SATISFIED";await connection.execute(`UPDATE ${this.wh("wh_part_transfers")} SET replacement_status=? WHERE id=?`,[status,original.id]);
      return{id:String(original.id),status};
    }
    if(command.action==="UPDATE_REQUEST_SEARCH"){
      const request=await this.requestItem(connection,command.requestItemId,actor);
      if(Number(request.item.search_version)!==command.expectedVersion)throw new InventoryError("INVENTORY_DOCUMENT_CHANGED");
      if(["REJECTED","CANCELLED"].includes(request.header.document_status)||parseQuantity(String(request.item.revised_qty))<=parseQuantity(String(request.item.fulfilled_qty))+parseQuantity(String(request.item.baseline_fulfilled_qty)))throw new InventoryError("INVENTORY_REQUEST_CLOSED");
      if(command.status==="READY"){
        const [reserved]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.wh("wh_reservations")} WHERE transaction_item_id=? AND status IN ('ACTIVE','PARTIAL') AND reserved_qty>fulfilled_qty+released_qty AND (expires_at IS NULL OR expires_at>UTC_TIMESTAMP(3)) LIMIT 1`,[request.item.id]);
        if(!reserved.length)throw new InventoryError("INVENTORY_READY_RESERVATION_REQUIRED");
      }
      const version=command.expectedVersion+1,deadline=command.deadlineAt===undefined?request.item.search_deadline_at:command.deadlineAt?sqlDate(command.deadlineAt):null;
      await connection.execute(`UPDATE ${this.wh("wh_transaction_items")} SET search_version=?,search_status=?,search_deadline_at=? WHERE id=?`,[version,command.status,deadline,request.item.id]);
      await connection.execute(`INSERT INTO ${this.wh("wh_request_search_events")} (id,transaction_item_id,version,status,deadline_at,notes,actor_id) VALUES (?,?,?,?,?,?,?)`,[randomUUID(),request.item.id,version,command.status,deadline,command.notes,actor.employeeId]);
      return{id:request.item.id,status:command.status,version};
    }
    if(command.action==="REALLOCATE_RESERVATION"){
      const current=await currentBusinessActor(connection,this.env,actor.employeeId);
      if(!current.permissions.includes(permissionCodes.warehouseApprove))throw new InventoryError("INVENTORY_FORBIDDEN",403);
      const [references]=await connection.query<RowDataPacket[]>(`SELECT transaction_item_id,balance_id FROM ${this.wh("wh_reservations")} WHERE id=?`,[command.reservationId]);
      if(!references.length)throw new InventoryError("INVENTORY_RESERVATION_NOT_FOUND",404);
      const sourceItemId=String(references[0].transaction_item_id);
      if(sourceItemId===command.targetRequestItemId)throw new InventoryError("INVENTORY_REALLOCATION_SAME_REQUEST");
      const [order]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.wh("wh_transaction_items")} WHERE id IN (?,?) ORDER BY transaction_id,id`,[sourceItemId,command.targetRequestItemId]);
      const requests=new Map<string,Awaited<ReturnType<DefaultInventoryService["requestItem"]>>>();
      for(const row of order){const request=await this.requestItem(connection,String(row.id),actor);await this.approvedRequest(connection,request);requests.set(String(row.id),request);}
      const target=requests.get(command.targetRequestItemId);if(!target||!requests.has(sourceItemId))throw new InventoryError("INVENTORY_REQUEST_ITEM_NOT_FOUND",404);
      const balance=await this.balance(connection,String(references[0].balance_id),actor);
      await this.assertRequestBalance(connection,balance,String(target.header.car_id));
      if(balance.item_id!==target.item.item_id)throw new InventoryError("INVENTORY_RESERVATION_MISMATCH");
      const [reservations]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_reservations")} WHERE id=? FOR UPDATE`,[command.reservationId]);
      const source=reservations[0],quantity=positive(command.quantity),remaining=parseQuantity(String(source.reserved_qty))-parseQuantity(String(source.fulfilled_qty))-parseQuantity(String(source.released_qty));
      if(source.created_by===actor.employeeId)throw new InventoryError("INVENTORY_REALLOCATION_CHECKER_REQUIRED",403);
      if(!["ACTIVE","PARTIAL"].includes(source.status)||source.expires_at&&new Date(source.expires_at).getTime()<=Date.now()||quantity>remaining)throw new InventoryError("INVENTORY_RESERVATION_EXCEEDED");
      const [allocated]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(reserved_qty-fulfilled_qty-released_qty),0) quantity FROM ${this.wh("wh_reservations")} WHERE transaction_item_id=? AND status IN ('ACTIVE','PARTIAL') AND (expires_at IS NULL OR expires_at>UTC_TIMESTAMP(3))`,[target.item.id]);
      const needed=parseQuantity(String(target.item.revised_qty))-parseQuantity(String(target.item.fulfilled_qty))-parseQuantity(String(target.item.baseline_fulfilled_qty))-parseQuantity(String(allocated[0].quantity));
      if(quantity>needed)throw new InventoryError("INVENTORY_RESERVATION_EXCEEDED");
      const id=randomUUID();
      await connection.execute(`UPDATE ${this.wh("wh_reservations")} SET released_qty=released_qty+?,status=? WHERE id=?`,[qty(command.quantity),quantity===remaining?"RELEASED":"PARTIAL",source.id]);
      await connection.execute(`INSERT INTO ${this.wh("wh_reservations")} (id,balance_id,transaction_item_id,reserved_qty,fulfilled_qty,released_qty,status,expires_at,created_by) VALUES (?,?,?,?,0,0,'ACTIVE',?,?)`,[id,balance.id,target.item.id,qty(command.quantity),source.expires_at,actor.employeeId]);
      await connection.execute(`INSERT INTO ${this.wh("wh_reservation_reallocations")} (id,source_reservation_id,target_reservation_id,qty,notes,approved_by) VALUES (?,?,?,?,?,?)`,[randomUUID(),source.id,id,qty(command.quantity),command.notes,actor.employeeId]);
      return{id,status:"REALLOCATED"};
    }
    if(command.action==="INVESTIGATE_INCIDENT"){
      const [references]=await connection.query<RowDataPacket[]>(`SELECT balance_id FROM ${this.wh("wh_inventory_incidents")} WHERE id=?`,[command.incidentId]);
      if(!references.length)throw new InventoryError("INVENTORY_INCIDENT_NOT_FOUND",404);
      await this.balance(connection,String(references[0].balance_id),actor,false);
      const [incidents]=await connection.query<RowDataPacket[]>(`SELECT status,document_version FROM ${this.wh("wh_inventory_incidents")} WHERE id=? FOR UPDATE`,[command.incidentId]);
      const incident=incidents[0];if(Number(incident.document_version)!==command.expectedVersion)throw new InventoryError("INVENTORY_DOCUMENT_CHANGED");
      if(incident.status==="RESOLVED"||command.status==="RESOLVED"&&incident.status!=="INVESTIGATING")throw new InventoryError("INVENTORY_INCIDENT_INVESTIGATION_REQUIRED");
      const version=command.expectedVersion+1;
      await connection.execute(`UPDATE ${this.wh("wh_inventory_incidents")} SET status=?,document_version=? WHERE id=?`,[command.status,version,command.incidentId]);
      await connection.execute(`INSERT INTO ${this.wh("wh_incident_events")} (id,incident_id,version,status,notes,actor_id) VALUES (?,?,?,?,?,?)`,[randomUUID(),command.incidentId,version,command.status,command.notes,actor.employeeId]);
      return{id:command.incidentId,status:command.status,version};
    }
    if(command.action==="SET_ASSEMBLY_COMPONENT")return configureAssemblyComponent(connection,this.env,command);
    if(command.action==="MOVE_ASSEMBLY"||command.action==="FULFILL_ASSEMBLY"||command.action==="RETURN_ASSEMBLY"){
      let request:Awaited<ReturnType<DefaultInventoryService["requestItem"]>>|undefined;
      if(command.action==="FULFILL_ASSEMBLY"){
        request=await this.requestItem(connection,command.requestItemId,actor);
        await this.approvedRequest(connection,request);
      }else if(command.action==="RETURN_ASSEMBLY"){
        const loan=await assemblyLoanReference(connection,this.env,command.parentInventoryItemId);
        request=await this.requestItem(connection,loan.requestItemId,actor);
      }
      const group=await lockAssemblyGroup(connection,command.parentInventoryItemId,this.env.WAREHOUSE_DB_NAME,command.action!=="RETURN_ASSEMBLY");
      for(const position of group){
        await this.balance(connection,position.id,actor,false);
        if(request)await this.assertRequestBalance(connection,position,String(request.header.car_id));
      }
      const result=await postAssembly(connection,this.env,command,actor,group,request);
      if(request)await this.notifyWarehouseHead(connection,actor,String(request.header.id),command.action==="RETURN_ASSEMBLY"?"Pengembalian set diproses":"Peminjaman set diproses",{movementId:result.movementId!});
      return result;
    }
    if(command.action==="CONSUME_MATERIAL"||command.action==="RETURN_MATERIAL"){
      const [issues]=await connection.query<RowDataPacket[]>(`SELECT transaction_item_id FROM ${this.wh("wh_material_issues")} WHERE id=?`,[command.materialIssueId]);
      if(!issues[0])throw new InventoryError("INVENTORY_MATERIAL_ISSUE_NOT_FOUND",404);
      const request=await this.requestItem(connection,String(issues[0].transaction_item_id),actor);
      if(command.action==="CONSUME_MATERIAL"&&request.makerId!==actor.employeeId)requireAny(actor,permissionCodes.inventoryPost);
      const source=await this.balance(connection,command.sourceBalanceId,actor,false);
      return settleMaterialIssue(connection,this.env,command,actor,request,source);
    }
    if(command.action==="PROPOSE_SUBSTITUTION"||command.action==="DECIDE_SUBSTITUTION")return applySubstitution(connection,this.env,command,actor,id=>this.requestItem(connection,id,actor));
    if(command.action==="REQUEST_POLICY"){
      const [items]=await connection.query<RowDataPacket[]>(`SELECT item_category,request_approval_policy FROM ${this.wh("wh_item_master")} WHERE id=? FOR UPDATE`,[command.itemId]);
      if(!items[0])throw new InventoryError("INVENTORY_ITEM_NOT_FOUND",404);
      if(items[0].item_category!==command.policy.category)throw new InventoryError("WAREHOUSE_REQUEST_POLICY_CATEGORY_MISMATCH");
      if(command.policy.needType==="ROUTINE_TOOLS"&&command.policy.category!=="TOOLS")throw new InventoryError("WAREHOUSE_ROUTINE_TOOLS_CATEGORY_REQUIRED");
      const previous=items[0].request_approval_policy?(typeof items[0].request_approval_policy==="string"?JSON.parse(items[0].request_approval_policy):items[0].request_approval_policy):null;
      if(command.policy.version!==Number(previous?.version??0)+1)throw new InventoryError("WAREHOUSE_REQUEST_POLICY_VERSION_CONFLICT");
      await connection.execute(`UPDATE ${this.wh("wh_item_master")} SET request_approval_policy=?,document_version=document_version+1 WHERE id=?`,[JSON.stringify(command.policy),command.itemId]);
      return{id:command.itemId,status:"POLICY_CONFIGURED",version:command.policy.version};
    }
    if (command.action === "REQUEST") {
      if (!actor.divisionId) throw new InventoryError("INVENTORY_DIVISION_REQUIRED",400);
      const unit = await this.unit(connection,command.carId,actor);
      for (const publicUrl of command.photoUrls ?? []) {
        try { await validateUploadTicketForPublicUrl({ employeeId: actor.employeeId, publicUrl }); }
        catch { throw new InventoryError("INVALID_UPLOAD_TICKET", 400); }
      }
      const masters: RowDataPacket[] = [];
      for (const item of command.items) {
        positive(item.quantity);
        const [rows] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`,[item.itemId]);
        if (!rows[0]) throw new InventoryError("INVENTORY_ITEM_NOT_FOUND",404);
        if (item.purpose === "LOAN" && (!item.returnDeadlineAt || new Date(item.returnDeadlineAt).getTime() <= Date.now())) throw new InventoryError("INVENTORY_LOAN_DEADLINE_REQUIRED",400);
        if (item.masterPanelId) {
          const [panels] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.core("master_panels")} WHERE id=? AND car_id=? FOR SHARE`,[item.masterPanelId,command.carId]);
          if (!panels.length) throw new InventoryError("INVENTORY_PANEL_UNIT_MISMATCH");
        }
        if (item.countdownId) {
          const [jobs] = await connection.query<RowDataPacket[]>(`SELECT id,panel_id FROM ${this.core("sm_jobdesc_countdown")} WHERE id=? AND car_id=? AND division_id=? FOR SHARE`,[item.countdownId,command.carId,actor.divisionId]);
          if (!jobs.length || item.masterPanelId && jobs[0].panel_id !== item.masterPanelId) throw new InventoryError("INVENTORY_JOB_CONTEXT_MISMATCH");
        }
        masters.push(rows[0]);
      }
      const id = randomUUID(), number = `WH/${new Date().getUTCFullYear()}/${id}`;
      const first = command.items[0], master = masters[0];
      const type = first.purpose === "LOAN" ? "PEMINJAMAN" : first.purpose === "STORE" ? "PENYIMPANAN" : "PENGAMBILAN";
      await connection.execute(`INSERT INTO ${this.wh("wh_transactions")} (id,transaction_type,item_category,car_id,car_name,employee_id,employee_name,division_id,division_name,item_name,item_master_id,qty,uom,approval_status,item_status,notes,document_version,document_status,requester_id,request_number,requested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING_KD','OPEN',?,1,'SUBMITTED',?,?,UTC_TIMESTAMP(3))`,[id,type,master.item_category,command.carId,unit.unit_name,actor.employeeId,actor.fullName,actor.divisionId,actor.divisionName,master.item_name,master.id,qty(first.quantity),master.uom,command.notes ?? null,actor.employeeId,number]);
      if (command.photoUrls?.length || command.itemCondition) await connection.execute(`UPDATE ${this.wh("wh_transactions")} SET photo_urls=?,item_condition=? WHERE id=?`, [command.photoUrls?.length ? JSON.stringify(command.photoUrls) : null, command.itemCondition ?? null, id]);
      for (const item of command.items) await connection.execute(`INSERT INTO ${this.wh("wh_transaction_items")} (id,transaction_id,item_id,purpose,original_qty,revised_qty,fulfilled_qty,baseline_fulfilled_qty,countdown_id,master_panel_id,return_deadline_at,item_status,document_version) VALUES (?,?,?,?,?,?,0,0,?,?,?,'OPEN',1)`,[randomUUID(),id,item.itemId,item.purpose,qty(item.quantity),qty(item.quantity),item.countdownId ?? null,item.masterPanelId ?? null,item.returnDeadlineAt ? sqlDate(item.returnDeadlineAt) : null]);
      return {id,status:"SUBMITTED",version:1};
    }
    if (command.action === "REVISE_REQUEST") {
      const request = await this.requestItem(connection,command.requestItemId,actor);
      if (request.makerId !== actor.employeeId) throw new InventoryError("INVENTORY_REQUEST_MAKER_REQUIRED",403);
      if (Number(request.item.document_version) !== command.expectedVersion) throw new InventoryError("INVENTORY_DOCUMENT_CHANGED");
      const fulfilled = parseQuantity(request.item.fulfilled_qty) + parseQuantity(request.item.baseline_fulfilled_qty);
      if (parseQuantity(command.quantity) < fulfilled) throw new InventoryError("INVENTORY_REVISION_BELOW_FULFILLED");
      const [reservations] = await connection.query<RowDataPacket[]>(`SELECT balance_id FROM ${this.wh("wh_reservations")} WHERE transaction_item_id=? AND status IN ('ACTIVE','PARTIAL') ORDER BY balance_id`,[command.requestItemId]);
      for (const reservation of reservations) await this.balance(connection,reservation.balance_id,actor);
      await connection.execute(`UPDATE ${this.wh("wh_reservations")} SET released_qty=reserved_qty-fulfilled_qty,status='RELEASED' WHERE transaction_item_id=? AND status IN ('ACTIVE','PARTIAL') AND (expires_at IS NULL OR expires_at>UTC_TIMESTAMP(3))`,[command.requestItemId]);
      const version = Number(request.item.document_version)+1;
      await connection.execute(`INSERT INTO ${this.wh("wh_transaction_item_revisions")} (id,transaction_item_id,document_version,old_qty,new_qty,reason,actor_id,created_at) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,[randomUUID(),command.requestItemId,version,qty(request.item.revised_qty),qty(command.quantity),command.reason,actor.employeeId]);
      await connection.execute(`UPDATE ${this.wh("wh_transaction_items")} SET revised_qty=?,document_version=?,item_status=? WHERE id=?`,[qty(command.quantity),version,parseQuantity(command.quantity)===fulfilled ? "FULFILLED" : "OPEN",command.requestItemId]);
      await connection.execute(`UPDATE ${this.wh("wh_transactions")} SET document_version=document_version+1,document_status='SUBMITTED',approval_status='PENDING_KD' WHERE id=?`,[request.header.id]);
      return {id:request.header.id,status:"SUBMITTED",version:Number(request.header.document_version)+1};
    }
    if (command.action === "RESERVE") {
      const quantity = positive(command.quantity), request = await this.requestItem(connection,command.requestItemId,actor);
      await this.approvedRequest(connection,request);
      const balance = await this.balance(connection,command.balanceId,actor);
      await expireLockedReservations(connection,this.env,[balance.id]);
      await this.assertRequestBalance(connection,balance,String(request.header.car_id));
      if (balance.item_id !== request.item.item_id || balance.availability_state !== "AVAILABLE") throw new InventoryError("INVENTORY_RESERVATION_MISMATCH");
      if (command.expiresAt && new Date(command.expiresAt).getTime() <= Date.now()) throw new InventoryError("INVENTORY_RESERVATION_EXPIRY_INVALID",400);
      const [reserved] = await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(reserved_qty-fulfilled_qty-released_qty),0) qty FROM ${this.wh("wh_reservations")} WHERE transaction_item_id=? AND status IN ('ACTIVE','PARTIAL') AND (expires_at IS NULL OR expires_at>UTC_TIMESTAMP(3))`,[request.item.id]);
      const remaining = parseQuantity(request.item.revised_qty)-parseQuantity(request.item.fulfilled_qty)-parseQuantity(request.item.baseline_fulfilled_qty)-parseQuantity(String(reserved[0].qty));
      const [available] = await getAvailability(connection,[balance.id],this.env.WAREHOUSE_DB_NAME);
      if (quantity > remaining || quantity > parseQuantity(available.free_qty)) throw new InventoryError("INVENTORY_RESERVATION_EXCEEDED");
      const id=randomUUID();
      await connection.execute(`INSERT INTO ${this.wh("wh_reservations")} (id,balance_id,transaction_item_id,reserved_qty,fulfilled_qty,released_qty,status,expires_at,created_by,created_at) VALUES (?,?,?,?,0,0,'ACTIVE',?,?,UTC_TIMESTAMP(3))`,[id,balance.id,request.item.id,qty(command.quantity),command.expiresAt ? sqlDate(command.expiresAt) : null,actor.employeeId]);
      return {id,status:"ACTIVE"};
    }
    if (command.action === "RELEASE_RESERVATION") {
      const [refs] = await connection.query<RowDataPacket[]>(`SELECT balance_id,transaction_item_id FROM ${this.wh("wh_reservations")} WHERE id=?`,[command.reservationId]);
      if (!refs[0]) throw new InventoryError("INVENTORY_RESERVATION_NOT_FOUND",404);
      await this.requestItem(connection,refs[0].transaction_item_id,actor);
      await this.balance(connection,refs[0].balance_id,actor);
      await connection.execute(`UPDATE ${this.wh("wh_reservations")} SET released_qty=reserved_qty-fulfilled_qty,status='RELEASED' WHERE id=? AND status IN ('ACTIVE','PARTIAL')`,[command.reservationId]);
      return {id:command.reservationId,status:"RELEASED"};
    }
    if (command.action === "FULFILL") {
      const quantity = positive(command.quantity), request = await this.requestItem(connection,command.requestItemId,actor);
      await this.approvedRequest(connection,request);
      if (Number(request.item.document_version)!==command.expectedVersion) throw new InventoryError("INVENTORY_DOCUMENT_CHANGED");
      const remaining=parseQuantity(request.item.revised_qty)-parseQuantity(request.item.fulfilled_qty)-parseQuantity(request.item.baseline_fulfilled_qty);
      if(quantity>remaining) throw new InventoryError("INVENTORY_FULFILLMENT_EXCEEDED");
      const source=await this.balance(connection,command.sourceBalanceId,actor,false);
      await this.assertRequestBalance(connection,source,String(request.header.car_id));
      await assertSubstitution(connection,this.env,request,command,source.item_id);
      const isLoan=request.item.purpose==="LOAN", isMaterial=request.item.purpose==="MATERIAL", isInstall=request.item.purpose==="INSTALL";
      const destination=isInstall?command.destination:preservePhysicalPosition(source,command.destination);
      if(!isInstall&&destination.stockCardItemId){
        const [cards]=await connection.query<RowDataPacket[]>(`SELECT ci.item_id,COALESCE(p.current_car_id,c.car_id) car_id FROM ${this.wh("wh_stock_card_items")} ci JOIN ${this.wh("wh_stock_card")} c ON c.id=ci.stock_card_id LEFT JOIN ${this.wh("wh_inventory_items")} p ON p.id=? WHERE ci.id=? FOR SHARE`,[source.inventory_item_id,destination.stockCardItemId]);
        if(cards[0]?.item_id!==source.item_id||cards[0]?.car_id!==request.header.car_id)throw new InventoryError("INVENTORY_REQUEST_UNIT_MISMATCH");
      }
      const loanId=isLoan ? randomUUID():undefined;
      if(isLoan||isMaterial){
        const [parties]=await connection.query<RowDataPacket[]>(`SELECT employee_id FROM ${this.wh("wh_inventory_parties")} WHERE id=? AND is_active=1`,[command.destination.custodianPartyId]);
        if(parties[0]?.employee_id!==request.makerId) throw new InventoryError(isLoan?"INVENTORY_LOAN_CUSTODIAN_MISMATCH":"INVENTORY_MATERIAL_CUSTODIAN_MISMATCH");
      }
      if(command.partAllocationId){const [allocated]=await connection.query<RowDataPacket[]>(`SELECT a.master_panel_id,p.car_id FROM ${this.wh("wh_part_allocations")} a JOIN ${this.core("master_panels")} p ON p.id=a.master_panel_id WHERE a.id=? AND a.balance_id=? AND a.ended_at IS NULL`,[command.partAllocationId,source.id]);if(!allocated[0]||allocated[0].car_id!==request.header.car_id||request.item.master_panel_id&&allocated[0].master_panel_id!==request.item.master_panel_id)throw new InventoryError("INVENTORY_PART_ALLOCATION_REQUEST_MISMATCH");}
      const posting=await postInventory(connection,{businessEventKey:command.businessEventKey,movementType:isLoan?"LOAN_ISSUE":isMaterial?"TRANSFER":isInstall?"INSTALLATION":"STORE",items:[{itemId:source.item_id,quantity:command.quantity,sourceBalanceId:source.id,...(isInstall?{}:{destination}),presenceMove:command.presenceMove,transactionItemId:request.item.id,...(command.reservationId?{reservationId:command.reservationId}:{}),...(command.substitutionApprovalId?{substitutionApprovalId:command.substitutionApprovalId}:{}),...(command.partAllocationId?{partAllocationId:command.partAllocationId}:{})}]},actor.employeeId,this.env.WAREHOUSE_DB_NAME);
      if(loanId) {
        await connection.execute(`INSERT INTO ${this.wh("wh_loans")} (id,transaction_item_id,issue_movement_item_id,borrower_id,issued_qty,returned_qty,baseline_qty,return_deadline_at,status,created_at) VALUES (?,?,?,?,?,0,0,?,'OPEN',UTC_TIMESTAMP(3))`,[loanId,request.item.id,posting.items[0].movementItemId,request.makerId,qty(command.quantity),request.item.return_deadline_at]);
      }
      const materialIssueId=isMaterial?await recordMaterialIssue(connection,this.env,String(request.item.id),command.quantity,posting,actor.employeeId):undefined;
      await connection.execute(`UPDATE ${this.wh("wh_transaction_items")} SET fulfilled_qty=fulfilled_qty+?,item_status=? WHERE id=?`,[qty(command.quantity),quantity===remaining?"FULFILLED":"PARTIAL",request.item.id]);
      const [pending]=await connection.query<RowDataPacket[]>(`SELECT COUNT(*) total FROM ${this.wh("wh_transaction_items")} WHERE transaction_id=? AND fulfilled_qty+baseline_fulfilled_qty<revised_qty`,[request.header.id]);
      await connection.execute(`UPDATE ${this.wh("wh_transactions")} SET item_status='RELEASED',actual_release_date=UTC_TIMESTAMP(3) WHERE id=?`,[request.header.id]);
      await this.notifyWarehouseHead(connection,actor,String(request.header.id),"Penyerahan Warehouse diproses",{movementId:posting.movementId});
      return {id:loanId??materialIssueId??String(request.header.id),status:Number(pending[0].total)?"PARTIAL":"FULFILLED",movementId:posting.movementId};
    }
    if (command.action === "RETURN_LOAN" || command.action === "TRANSFER_LOAN_CUSTODY") {
      positive(command.quantity);
      const [refs]=await connection.query<RowDataPacket[]>(`SELECT transaction_item_id FROM ${this.wh("wh_loans")} WHERE id=?`,[command.loanId]);
      if(!refs[0]) throw new InventoryError("INVENTORY_LOAN_NOT_FOUND",404);
      const request=await this.requestItem(connection,refs[0].transaction_item_id,actor);
      const [loans]=await connection.query<RowDataPacket[]>(`SELECT l.*,COALESCE(i.item_id,b.item_id) actual_item_id FROM ${this.wh("wh_loans")} l LEFT JOIN ${this.wh("wh_inventory_movement_items")} i ON i.id=l.issue_movement_item_id LEFT JOIN ${this.wh("wh_inventory_balances")} b ON b.id=l.baseline_balance_id WHERE l.id=? FOR UPDATE`,[command.loanId]);
      const loan=loans[0],remaining=parseQuantity(loan.issued_qty)+parseQuantity(loan.baseline_qty)-parseQuantity(loan.returned_qty);
      if(parseQuantity(command.quantity)>remaining) throw new InventoryError("INVENTORY_RETURN_EXCEEDED");
      const source=await this.balance(connection,command.sourceBalanceId,actor,false);
      const [custodians]=await connection.query<RowDataPacket[]>(`SELECT employee_id FROM ${this.wh("wh_inventory_parties")} WHERE id=?`,[source.custodian_party_id]);
      if(custodians[0]?.employee_id!==loan.borrower_id || source.item_id!==(loan.actual_item_id??request.item.item_id)) throw new InventoryError("INVENTORY_LOAN_CUSTODY_MISMATCH");
      if(command.action==="TRANSFER_LOAN_CUSTODY") {
        if(parseQuantity(command.quantity)!==remaining || command.newBorrowerId===loan.borrower_id) throw new InventoryError("INVENTORY_CUSTODY_COMPLETE_OBLIGATION_REQUIRED");
        const [recipient]=await connection.query<RowDataPacket[]>(`SELECT employee_id FROM ${this.wh("wh_inventory_parties")} WHERE id=? AND is_active=1`,[command.destination.custodianPartyId]);
        if(recipient[0]?.employee_id!==command.newBorrowerId) throw new InventoryError("INVENTORY_CUSTODY_RECIPIENT_MISMATCH");
      }
      const posting=await postInventory(connection,{businessEventKey:command.businessEventKey,movementType:command.action==="RETURN_LOAN"?"LOAN_RETURN":"CUSTODY_TRANSFER",items:[{itemId:source.item_id,quantity:command.quantity,sourceBalanceId:source.id,destination:preservePhysicalPosition(source,command.destination),presenceMove:command.presenceMove,transactionItemId:request.item.id,loanId:loan.id}]},actor.employeeId,this.env.WAREHOUSE_DB_NAME);
      if(command.action==="TRANSFER_LOAN_CUSTODY") {
        await connection.execute(`UPDATE ${this.wh("wh_loans")} SET borrower_id=? WHERE id=?`,[command.newBorrowerId,loan.id]);
        return{id:loan.id,status:"CUSTODY_TRANSFERRED",movementId:posting.movementId};
      }
      const status=parseQuantity(command.quantity)===remaining?"RETURNED":"PARTIAL";
      await connection.execute(`UPDATE ${this.wh("wh_loans")} SET returned_qty=returned_qty+?,status=? WHERE id=?`,[qty(command.quantity),status,loan.id]);
      await this.notifyWarehouseHead(connection,actor,String(request.header.id),"Pengembalian pinjaman diproses",{loanId:String(loan.id),movementId:posting.movementId});
      return {id:loan.id,status,movementId:posting.movementId};
    }
    return this.applyControl(connection,command,actor);
  }

  private async notifyWarehouseHead(connection:PoolConnection,actor:AuthUser,requestId:string,title:string,data:Record<string,string>){
    const [employees]=await connection.query<RowDataPacket[]>(`SELECT e.employee_id,r.role_name FROM ${this.core("sm_employee")} e JOIN ${this.core("sm_role")} r ON r.id=e.role_id WHERE e.is_active=1`);
    const employeeIds=employees.filter(row=>businessRole(row.role_name)==="WAREHOUSE_HEAD").map(row=>String(row.employee_id));
    await emitTransactionEvent(connection,this.env,{eventType:"notification.requested",aggregateReference:requestId,payload:{employeeIds,title,body:`${title} oleh ${actor.employeeId}.`,data:{requestId,...data}}});
  }

  private async applyControl(connection: PoolConnection, command: InventoryCommand, actor: AuthUser): Promise<InventoryCommandResult> {
    if(command.action==="POST"){
      if(["VENDOR_DISPATCH","VENDOR_RETURN"].includes(command.movementType))throw new InventoryError("INVENTORY_WOV_COMMAND_REQUIRED");
      if(["CONSUMPTION","INSTALLATION"].includes(command.movementType)) throw new InventoryError("INVENTORY_APPROVED_REQUEST_FULFILLMENT_REQUIRED");
      for(const item of command.items){
        if(item.transactionItemId||item.loanId||item.materialUsageId||item.materialIssueId||item.reservationId||item.substitutionApprovalId) throw new InventoryError("INVENTORY_TYPED_SOURCE_COMMAND_REQUIRED");
        if(item.sourceBalanceId) await this.balance(connection,item.sourceBalanceId,actor,false);
        if(item.partAllocationId){const [allocated]=await connection.query<RowDataPacket[]>(`SELECT p.car_id FROM ${this.wh("wh_part_allocations")} a JOIN ${this.core("master_panels")} p ON p.id=a.master_panel_id WHERE a.id=? AND a.ended_at IS NULL`,[item.partAllocationId]);if(!allocated[0])throw new InventoryError("INVENTORY_PART_ALLOCATION_NOT_FOUND",404);await this.unit(connection,String(allocated[0].car_id),actor);}
        if(item.destinationMasterPanelId){const [panels]=await connection.query<RowDataPacket[]>(`SELECT car_id FROM ${this.core("master_panels")} WHERE id=?`,[item.destinationMasterPanelId]);if(!panels[0])throw new InventoryError("INVENTORY_MASTER_PANEL_NOT_FOUND",404);await this.unit(connection,String(panels[0].car_id),actor);}
        if(command.movementType==="CUSTOMER_RECEIPT"){
          if(!command.carId || !item.destination?.stockCardItemId) throw new InventoryError("INVENTORY_CUSTOMER_CONTEXT_REQUIRED",400);
          await this.unit(connection,command.carId,actor);
          const [owners]=await connection.query<RowDataPacket[]>(`SELECT p.id FROM ${this.wh("wh_inventory_parties")} p JOIN ${qualifyTable(this.env.CLIENT_DB_NAME,"sm_portal_account_cars")} ac ON ac.account_id=p.customer_account_id JOIN ${this.wh("wh_stock_card_items")} ci ON ci.id=? JOIN ${this.wh("wh_stock_card")} c ON c.id=ci.stock_card_id WHERE p.id=? AND p.party_type='CUSTOMER' AND ac.car_id=? AND c.car_id=ac.car_id`,[item.destination.stockCardItemId,item.destination.ownerPartyId,command.carId]);
          if(owners.length!==1) throw new InventoryError("INVENTORY_CUSTOMER_OWNER_MISMATCH");
        }
      }
      if(command.movementType==="UNIT_TRANSFER"){
        if(!command.carId||!command.destinationCarId||!command.transferType||command.carId===command.destinationCarId) throw new InventoryError("INVENTORY_TRANSFER_CONTEXT_REQUIRED",400);
        await this.unit(connection,command.carId,actor); await this.unit(connection,command.destinationCarId,actor);
        for(const item of command.items){
          if (!item.sourceBalanceId || !item.destination) throw new InventoryError("INVENTORY_TRANSFER_CONTEXT_REQUIRED",400);
          const source=await this.balance(connection,item.sourceBalanceId,actor,false);
          if(await this.balanceUnit(connection,source)!==command.carId) throw new InventoryError("INVENTORY_TRANSFER_SOURCE_UNIT_MISMATCH");
          await this.assertRequestBalance(connection,source,command.destinationCarId,true);
          if (!source.inventory_item_id) {
            const [targets]=await connection.query<RowDataPacket[]>(`SELECT c.car_id FROM ${this.wh("wh_stock_card_items")} ci JOIN ${this.wh("wh_stock_card")} c ON c.id=ci.stock_card_id WHERE ci.id=? AND ci.item_id=?`,[item.destination.stockCardItemId,item.itemId]);
            if(targets[0]?.car_id!==command.destinationCarId) throw new InventoryError("INVENTORY_TRANSFER_DESTINATION_UNIT_MISMATCH");
          }
        }
      }
      const posting=await postInventory(connection,{businessEventKey:command.businessEventKey,movementType:command.movementType,...(command.occurredAt?{occurredAt:command.occurredAt}:{}),items:command.items},actor.employeeId,this.env.WAREHOUSE_DB_NAME,{coreDb:this.env.CORE_DB_NAME,destinationCarId:command.destinationCarId});
      if(command.movementType==="UNIT_TRANSFER") {
        await connection.execute(`INSERT INTO ${this.wh("wh_part_transfers")} (id,movement_id,source_car_id,destination_car_id,transfer_type,replacement_required,replacement_status,authorized_by,created_at) VALUES (?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3))`,[randomUUID(),posting.movementId,command.carId!,command.destinationCarId!,command.transferType!,command.replacementRequired?1:0,command.replacementRequired?"OUTSTANDING":"NOT_REQUIRED",actor.employeeId]);
        for (const item of command.items) if (item.destination?.inventoryItemId) await connection.execute(`UPDATE ${this.wh("wh_inventory_items")} SET current_car_id=? WHERE id=?`,[command.destinationCarId!,item.destination.inventoryItemId]);
      }
      return {id:posting.movementId,status:"POSTED",movementId:posting.movementId};
    }
    if(command.action==="REVERSE"){
      const [headers]=await connection.query<RowDataPacket[]>(`SELECT movement_type FROM ${this.wh("wh_inventory_movements")} WHERE id=? FOR UPDATE`,[command.movementId]);
      if(!headers[0]) throw new InventoryError("INVENTORY_MOVEMENT_NOT_FOUND",404);
      if(["PURCHASE_RECEIPT","QC_DISPOSITION","HANDOVER","PURCHASE_RETURN","VENDOR_DISPATCH","VENDOR_RETURN","ADJUSTMENT"].includes(headers[0].movement_type)) throw new InventoryError("INVENTORY_SOURCE_REVERSAL_COORDINATION_REQUIRED");
      const [items]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_inventory_movement_items")} WHERE movement_id=? ORDER BY id`,[command.movementId]);
      if(!items.length) throw new InventoryError("INVENTORY_MOVEMENT_NOT_FOUND",404);
      const [replacementLinks]=await connection.query<RowDataPacket[]>(`SELECT r.id FROM ${this.wh("wh_replacement_resolutions")} r JOIN ${this.wh("wh_inventory_movement_items")} i ON i.id=r.original_movement_item_id OR i.id=r.replacement_movement_item_id WHERE i.movement_id=? LIMIT 1`,[command.movementId]);
      if(replacementLinks.length)throw new InventoryError("INVENTORY_REPLACEMENT_REVERSAL_COORDINATION_REQUIRED");
      if(items.some(item=>item.transaction_item_id||item.loan_id||item.material_usage_id)) throw new InventoryError("INVENTORY_SOURCE_REVERSAL_COORDINATION_REQUIRED");
      for(const id of [...new Set(items.flatMap(item=>[item.source_balance_id,item.destination_balance_id].filter(Boolean)))].sort()) await this.balance(connection,id,actor,false);
      const posting=await reverseInventory(connection,command.movementId,command.businessEventKey,actor.employeeId,this.env.WAREHOUSE_DB_NAME);
      if(headers[0].movement_type==="UNIT_TRANSFER"){
        const [transfers]=await connection.query<RowDataPacket[]>(`SELECT source_car_id FROM ${this.wh("wh_part_transfers")} WHERE movement_id=?`,[command.movementId]);
        if(transfers.length!==1)throw new InventoryError("INVENTORY_TRANSFER_REFERENCE_REQUIRED");
        for(const item of items){const [physical]=await connection.query<RowDataPacket[]>(`SELECT inventory_item_id FROM ${this.wh("wh_inventory_balances")} WHERE id=?`,[item.destination_balance_id]);if(physical[0]?.inventory_item_id)await connection.execute(`UPDATE ${this.wh("wh_inventory_items")} SET current_car_id=? WHERE id=?`,[transfers[0].source_car_id,physical[0].inventory_item_id]);}
      }
      return {id:posting.movementId,status:"REVERSED",movementId:posting.movementId};
    }
    if(command.action==="STOCK_CARD"){
      const unit=await this.unit(connection,command.carId,actor),id=randomUUID();
      await connection.query(`SELECT id FROM ${this.core("cars")} WHERE id=? FOR UPDATE`,[command.carId]);
      const [serial]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(MAX(entry_no),0)+1 next FROM ${this.wh("wh_stock_card")} WHERE car_id=?`,[command.carId]);
      await connection.execute(`INSERT INTO ${this.wh("wh_stock_card")} (id,entry_no,car_id,car_name,part_name,condition_type,qty,date_in,status,input_by,input_by_name,document_version,label) VALUES (?,?,?,?,?,'RESTORE',0,UTC_DATE(),'IN_STORAGE',?,?,1,?)`,[id,serial[0].next,command.carId,unit.unit_name,command.label,actor.employeeId,actor.fullName,command.label]);
      for(const item of command.items){
        const [masters]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.wh("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`,[item.itemId]);
        if(!masters.length) throw new InventoryError("INVENTORY_ITEM_NOT_FOUND",404);
        if(item.masterPanelId){const [panels]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.core("master_panels")} WHERE id=? AND car_id=?`,[item.masterPanelId,command.carId]);if(!panels.length) throw new InventoryError("INVENTORY_PANEL_UNIT_MISMATCH");}
        const detailId=randomUUID();
        await connection.execute(`INSERT INTO ${this.wh("wh_stock_card_items")} (id,stock_card_id,item_id,master_panel_id) VALUES (?,?,?,?)`,[detailId,id,item.itemId,item.masterPanelId??null]);
        if(item.physicalItemType) await connection.execute(`INSERT INTO ${this.wh("wh_inventory_items")} (id,item_id,stock_card_item_id,item_type,serial_number,current_car_id,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,[randomUUID(),item.itemId,detailId,item.physicalItemType,item.serialNumber??null,command.carId,actor.employeeId]);
      }
      return {id,status:"REGISTERED",version:1};
    }
    if(command.action==="COUNT"){
      const balance=await this.balance(connection,command.balanceId,actor);
      if(balance.row_version!==command.expectedVersion) throw new InventoryError("INVENTORY_COUNT_VERSION_CHANGED");
      const countedAt=new Date(command.countedAt);
      if(countedAt.getTime()>Date.now()+1000 || countedAt.getTime()<new Date(balance.updated_at??0).getTime()) throw new InventoryError("INVENTORY_COUNT_TIME_INVALID",400);
      if(!balance.inventory_item_id&&command.presence) throw new InventoryError("INVENTORY_PRESENCE_REQUIRES_IDENTITY");
      const id=randomUUID(),headerId=randomUUID(),adjustmentId=randomUUID(),variance=parseQuantity(command.quantity)-parseQuantity(balance.qty);
      const [masters]=await connection.query<RowDataPacket[]>(`SELECT item_name,uom FROM ${this.wh("wh_item_master")} WHERE id=?`,[balance.item_id]);
      await connection.execute(`INSERT INTO ${this.wh("wh_stock_opnames")} (id,opname_number,started_by,status,started_at) VALUES (?,?,?,'COUNTED',UTC_TIMESTAMP(3))`,[headerId,`COUNT/${headerId}`,actor.employeeId]);
      await connection.execute(`INSERT INTO ${this.wh("wh_stock_adjustments")} (id,adjustment_no,item_name,uom,qty_before,qty_after,adjustment_qty,adjustment_reason,created_by,created_by_name,division_id,division_name,document_version,document_status,balance_id,reference_qty,physical_qty,variance_qty,count_id,maker_id) VALUES (?,?,?,?,?,?,?,'OPNAME_CORRECTION',?,?,?,?,1,'SUBMITTED',?,?,?,?,?,?)`,[adjustmentId,`ADJ/${adjustmentId}`,masters[0].item_name,masters[0].uom??"pcs",qty(balance.qty),qty(command.quantity),formatQuantity(variance),actor.employeeId,actor.fullName,actor.divisionId,actor.divisionName,balance.id,qty(balance.qty),qty(command.quantity),formatQuantity(variance),null,actor.employeeId]);
      await connection.execute(`INSERT INTO ${this.wh("wh_stock_opname_items")} (id,opname_id,balance_id,cutoff_version,reference_qty,physical_qty,variance_qty,reference_presence,physical_presence,counted_at,counted_by,verification_status,adjustment_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,'COUNTED',?)`,[id,headerId,balance.id,balance.row_version,qty(balance.qty),qty(command.quantity),formatQuantity(variance),balance.presence_active,command.presence?1:0,sqlDate(command.countedAt),actor.employeeId,adjustmentId]);
      await connection.execute(`UPDATE ${this.wh("wh_stock_adjustments")} SET count_id=? WHERE id=?`,[id,adjustmentId]);
      return {id,status:"COUNTED",version:1};
    }
    if(command.action==="ADJUST_COUNT"){
      const [counts]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_stock_opname_items")} WHERE id=? FOR UPDATE`,[command.countId]);
      const count=counts[0];
      if(!count || count.verification_status!=="COUNTED" || count.adjustment_movement_id) throw new InventoryError("INVENTORY_COUNT_NOT_ADJUSTABLE");
      const adapter=this.approvalAdapters().STOCK_ADJUSTMENT!,reference={subjectType:"STOCK_ADJUSTMENT" as const,subjectId:String(count.adjustment_id)};
      const document=await adapter.lock(connection,reference,actor);
      await assertFinalApproval(connection,{...reference,documentVersion:document.version,documentHash:documentHash(document.document)},this.env);
      const balance=await this.balance(connection,count.balance_id,actor,false),variance=parseQuantity(String(count.variance_qty));
      const presenceChanged=Boolean(count.reference_presence)!==Boolean(count.physical_presence);
      if(variance===0n&&!presenceChanged){await connection.execute(`UPDATE ${this.wh("wh_stock_opname_items")} SET verification_status='RECONCILED' WHERE id=?`,[count.id]);await connection.execute(`UPDATE ${this.wh("wh_stock_adjustments")} SET document_status='POSTED' WHERE id=?`,[count.adjustment_id]);return{id:count.id,status:"RECONCILED"};}
      if(parseQuantity(balance.qty)+variance<0n) throw new InventoryError("INVENTORY_COUNT_NEGATIVE_PROJECTION");
      const posting=await postInventory(connection,{businessEventKey:command.businessEventKey,movementType:"ADJUSTMENT",items:[{itemId:balance.item_id,quantity:formatQuantity(variance<0n?-variance:variance),...(variance<0n||presenceChanged&&!count.physical_presence?{sourceBalanceId:balance.id}:{destination:positionFromBalance(balance)}),presenceMove:presenceChanged}]},actor.employeeId,this.env.WAREHOUSE_DB_NAME);
      await connection.execute(`UPDATE ${this.wh("wh_stock_opname_items")} SET adjustment_movement_id=?,verification_status='RECONCILED' WHERE id=?`,[posting.movementId,count.id]);
      await connection.execute(`UPDATE ${this.wh("wh_stock_adjustments")} SET document_status='POSTED' WHERE id=?`,[count.adjustment_id]);
      return{id:count.id,status:"RECONCILED",movementId:posting.movementId};
    }
    if(command.action==="INCIDENT"){
      if(command.occurredAt && new Date(command.occurredAt).getTime()>Date.now()+1000)throw new InventoryError("INVENTORY_FUTURE_POSTING");
      const occurredAt=command.occurredAt?new Date(command.occurredAt).toISOString().slice(0,23).replace("T"," "):null;
      const balance=await this.balance(connection,command.balanceId,actor);
      const quantity=parseQuantity(command.quantity),stock=parseQuantity(balance.qty);
      if(quantity===0n){
        const [physical]=balance.inventory_item_id?await connection.query<RowDataPacket[]>(`SELECT item_type FROM ${this.wh("wh_inventory_items")} WHERE id=? FOR SHARE`,[balance.inventory_item_id]):[[]];
        if(stock!==0n||!balance.presence_active||physical[0]?.item_type!=="CONTAINER")throw new InventoryError("INVENTORY_POSITIVE_QUANTITY_REQUIRED",400);
      }
      if(quantity>stock) throw new InventoryError("INVENTORY_INCIDENT_QUANTITY_EXCEEDED");
      const id=randomUUID();
      await connection.execute(`INSERT INTO ${this.wh("wh_inventory_incidents")} (id,balance_id,incident_type,qty,notes,reported_by,status,occurred_at,created_at) VALUES (?,?,?,?,?,?,'OPEN',COALESCE(?,UTC_TIMESTAMP(3)),UTC_TIMESTAMP(3))`,[id,balance.id,command.incidentType,qty(command.quantity),command.notes,actor.employeeId,occurredAt]);
      return{id,status:"OPEN"};
    }
    if(command.action==="REPLENISHMENT_POLICY"){
      if(parseQuantity(command.targetQuantity)<parseQuantity(command.minimumQuantity)) throw new InventoryError("INVENTORY_REPLENISHMENT_TARGET_INVALID",400);
      const [masters]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.wh("wh_item_master")} WHERE id=? AND is_active=1 AND canonical_item_id IS NULL FOR SHARE`,[command.itemId]);
      const [locations]=await connection.query<RowDataPacket[]>(`SELECT id,warehouse_id FROM ${this.wh("wh_storage_locations")} WHERE id=? AND is_active=1`,[command.locationId]);
      if(!masters.length||!locations.length) throw new InventoryError("INVENTORY_REFERENCE_NOT_FOUND",404);
      const warehouseId=locations[0].warehouse_id;
      if(!warehouseId) throw new InventoryError("INVENTORY_REPLENISHMENT_WAREHOUSE_REQUIRED");
      const [warehouses]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.wh("wh_warehouses")} WHERE id=? AND is_active=1 FOR UPDATE`,[warehouseId]);
      const [currentLocations]=await connection.query<RowDataPacket[]>(`SELECT warehouse_id FROM ${this.wh("wh_storage_locations")} WHERE id=? AND is_active=1 FOR SHARE`,[command.locationId]);
      if(!warehouses.length||Number(currentLocations[0]?.warehouse_id)!==Number(warehouseId)) throw new InventoryError("INVENTORY_REPLENISHMENT_WAREHOUSE_CHANGED");
      const [policies]=await connection.query<RowDataPacket[]>(`SELECT p.id FROM ${this.wh("wh_replenishment_policies")} p JOIN ${this.wh("wh_storage_locations")} l ON l.id=p.location_id WHERE p.item_id=? AND (p.warehouse_id=? OR p.warehouse_id IS NULL AND l.warehouse_id=?) ORDER BY p.id FOR UPDATE`,[command.itemId,warehouseId,warehouseId]);
      if(policies.length>1) throw new InventoryError("INVENTORY_REPLENISHMENT_POLICY_REVIEW_REQUIRED");
      const id=String(policies[0]?.id??randomUUID());
      if(policies.length) await connection.execute(`UPDATE ${this.wh("wh_replenishment_policies")} SET warehouse_id=?,minimum_qty=?,target_qty=?,is_active=1 WHERE id=?`,[warehouseId,qty(command.minimumQuantity),qty(command.targetQuantity),id]);
      else await connection.execute(`INSERT INTO ${this.wh("wh_replenishment_policies")} (id,item_id,location_id,warehouse_id,minimum_qty,target_qty,is_active) VALUES (?,?,?,?,?,?,1)`,[id,command.itemId,command.locationId,warehouseId,qty(command.minimumQuantity),qty(command.targetQuantity)]);
      return{id,status:"ACTIVE"};
    }
    if(command.action==="ASSEMBLE"){
      if(command.parentInventoryItemId===command.componentInventoryItemId) throw new InventoryError("INVENTORY_ASSEMBLY_CYCLE");
      const ids=[command.parentInventoryItemId,command.componentInventoryItemId].sort();
      const [physical]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${this.wh("wh_inventory_items")} WHERE id IN (?,?) ORDER BY id FOR UPDATE`,ids);
      if(physical.length!==2) throw new InventoryError("INVENTORY_IDENTITY_NOT_FOUND",404);
      const [positions]=await connection.query<InventoryBalance[]>(`SELECT * FROM ${this.wh("wh_inventory_balances")} WHERE inventory_item_id IN (?,?) AND presence_active=1 ORDER BY id FOR UPDATE`,ids);
      if(positions.length!==2) throw new InventoryError("INVENTORY_ASSEMBLY_PRESENCE_REQUIRED");
      for(const position of positions) await this.balance(connection,position.id,actor,false);
      const availability=await getAvailability(connection,positions.map(position=>position.id),this.env.WAREHOUSE_DB_NAME);
      if(availability.some(position=>parseQuantity(position.loan_qty)>0n||parseQuantity(position.material_qty)>0n||parseQuantity(position.reserved_qty)>0n))throw new InventoryError("INVENTORY_ASSEMBLY_IN_USE");
      if(positions[0].owner_party_id!==positions[1].owner_party_id||positions[0].custodian_party_id!==positions[1].custodian_party_id||positions[0].location_id!==positions[1].location_id) throw new InventoryError("INVENTORY_ASSEMBLY_CUSTODY_MISMATCH");
      const [members]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${this.wh("wh_assembly_members")} WHERE detached_at IS NULL ORDER BY id FOR UPDATE`);
      if(command.detach){
        const active=members.find(row=>row.parent_inventory_item_id===command.parentInventoryItemId&&row.component_inventory_item_id===command.componentInventoryItemId);
        if(!active) throw new InventoryError("INVENTORY_ASSEMBLY_MEMBERSHIP_NOT_FOUND",404);
        await connection.execute(`UPDATE ${this.wh("wh_assembly_members")} SET detached_at=UTC_TIMESTAMP(3),detached_by=? WHERE id=?`,[actor.employeeId,active.id]);return{id:active.id,status:"DETACHED"};
      }
      if(members.some(row=>row.component_inventory_item_id===command.componentInventoryItemId)) throw new InventoryError("INVENTORY_ASSEMBLY_COMPONENT_IN_USE");
      const pending=[command.componentInventoryItemId],seen=new Set<string>();
      while(pending.length){const node=pending.pop()!;if(node===command.parentInventoryItemId)throw new InventoryError("INVENTORY_ASSEMBLY_CYCLE");if(seen.has(node))continue;seen.add(node);pending.push(...members.filter(row=>row.parent_inventory_item_id===node).map(row=>String(row.component_inventory_item_id)));}
      const id=randomUUID();await connection.execute(`INSERT INTO ${this.wh("wh_assembly_members")} (id,parent_inventory_item_id,component_inventory_item_id,joined_at,attached_by) VALUES (?,?,?,UTC_TIMESTAMP(3),?)`,[id,command.parentInventoryItemId,command.componentInventoryItemId,actor.employeeId]);
      return{id,status:"ASSEMBLED"};
    }
    throw new InventoryError("INVENTORY_COMMAND_NOT_SUPPORTED",400);
  }

  async read(section: string, actor: AuthUser, own = false, options: InventoryReadOptions = {}): Promise<InventoryWorkspace> {
    const authorizedConsole = has(actor, permissionCodes.inventoryView, permissionCodes.warehouseView);
    const consoleAccess = authorizedConsole && !own;
    const sections = ["replacements","part-allocations","catalog", "references", "requests", "loans", "balances", "reports", "dashboard", "movements", "transfers", "reservations", "counts", "physical-items", "storage", "stock-cards", "incidents", "replenishment", "assembly", "substitutions", "material-issues"];
    if (!consoleAccess) {
      if (!["references", "requests", "loans"].includes(section)) throw new InventoryError("INVENTORY_FORBIDDEN", 403);
      if (!authorizedConsole) requireAny(actor, permissionCodes.warehouseRequestViewOwn, permissionCodes.warehouseRequest);
    }
    if (!sections.includes(section)) throw new InventoryError("INVENTORY_SECTION_NOT_FOUND", 404);
    const referenceKeys = ["replacementReceipts","replacementInstallations","replacements","partAllocations","uoms","lots","groups","categories","locationRules","items", "positions", "requestItems", "loans", "substitutions", "materialIssues", "units", "parties", "partySubjects", "locations", "reservations", "movements", "counts", "physicalItems", "conditions", "masterPanels", "countdownJobs", "partTransfers", "movementItems", "incidents"];
    if (options.reference !== undefined && (section !== "references" || !referenceKeys.includes(options.reference))) throw new InventoryError("INVENTORY_REFERENCE_INVALID", 400);
    if (options.search !== undefined && (typeof options.search !== "string" || options.search.length > 200)) throw new InventoryError("INVENTORY_SEARCH_INVALID", 400);
    if([options.requestId,options.parentId].some(value=>value!==undefined&&(typeof value!=="string"||!value.trim()||value.length>100))||options.panelId!==undefined&&(!Number.isSafeInteger(options.panelId)||options.panelId<1))throw new InventoryError("INVENTORY_FILTER_INVALID",400);
    if (!consoleAccess && options.reference && ["replacementReceipts","replacementInstallations","replacements","partAllocations","locationRules","groups","categories","positions", "parties", "partySubjects", "locations", "reservations", "movements", "counts", "physicalItems", "partTransfers", "movementItems", "incidents"].includes(options.reference)) throw new InventoryError("INVENTORY_FORBIDDEN", 403);
    const offset = options.offset ?? 0, limit = options.limit ?? (options.reference ? 25 : 300);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new InventoryError("INVENTORY_PAGE_INVALID", 400);
    const sortFields=inventoryListSortFields[section]??[];
    if(options.sortBy&&!sortFields.includes(options.sortBy)||options.sortDirection&&!["asc","desc"].includes(options.sortDirection)||options.status&&!/^[A-Z_]{1,40}$/u.test(options.status))throw new InventoryError("INVENTORY_FILTER_INVALID",400);
    const connection = await this.pool.getConnection();
    try {
      type ReadQuery = { sql: string; params: unknown[]; order: string };
      const query = (sql: string, params: unknown[] = [], order = "id"): ReadQuery => ({ sql, params, order });
      const positionIdentity = (balance: InventoryBalance) => ({ locationId: balance.location_id, ownerPartyId: balance.owner_party_id, custodianPartyId: balance.custodian_party_id, conditionCode: balance.condition_code, availabilityState: balance.availability_state, inventoryItemId: balance.inventory_item_id, stockCardItemId: balance.stock_card_item_id, lotId: balance.lot_id, presence: Boolean(balance.presence_active) });
      const readRows = async (source: ReadQuery, take: number, skip = 0) => (await connection.query<RowDataPacket[]>(`${source.sql} ORDER BY ${source.order} LIMIT ? OFFSET ?`, [...source.params, take, skip]))[0];
      const countRows = async (source: ReadQuery) => Number((await connection.query<RowDataPacket[]>(`SELECT COUNT(*) total FROM (${source.sql}) scoped_inventory`, source.params))[0][0]!.total);
      const referenceMeta: NonNullable<InventoryWorkspace["referenceMeta"]> = {};
      const reference = async (name: string, source: ReadQuery, cap = 1000) => {
        const found = await readRows(source, cap + 1);
        referenceMeta[name] = { limit: cap, returned: Math.min(found.length, cap), truncated: found.length > cap };
        return found.slice(0, cap);
      };
      const clauses: string[] = [], unitParams: unknown[] = [];
      if (actor.scope.unitIds.length) {
        clauses.push(`c.id IN (${actor.scope.unitIds.map(() => "?").join(",")})`);
        unitParams.push(...actor.scope.unitIds);
      }
      if (actor.scope.canViewAssignedUnits) {
        clauses.push(`EXISTS(SELECT 1 FROM ${this.core("car_project_assignment")} a WHERE a.car_id=c.id AND a.ended_at IS NULL AND (a.kp_id=? OR a.advisor_id=? OR a.kd_id=?))`);
        unitParams.push(actor.employeeId, actor.employeeId, actor.employeeId);
      }
      const divisionIds = [...new Set([...actor.scope.divisionIds, ...actor.scope.managedDivisionIds])];
      if (divisionIds.length) {
        clauses.push(`EXISTS(SELECT 1 FROM ${this.core("sm_jobdesc_countdown")} d WHERE d.car_id=c.id AND d.division_id IN (${divisionIds.map(() => "?").join(",")}))`);
        unitParams.push(...divisionIds);
      }
      const unitPredicate = actor.scope.canViewAllUnits ? "TRUE" : clauses.join(" OR ") || "FALSE";
      const scopeParams = actor.scope.canViewAllUnits ? [] : unitParams;
      const unitScope = (column: string) => actor.scope.canViewAllUnits?"TRUE":`EXISTS(SELECT 1 FROM ${this.core("cars")} c WHERE c.id=${column} AND (${unitPredicate}))`;
      const requestsWhere = consoleAccess ? `(${unitScope("t.car_id")} OR t.requester_id=? OR t.employee_id=?)` : `(t.requester_id=? OR t.employee_id=?)`;
      const requestParams = consoleAccess ? [...scopeParams, actor.employeeId, actor.employeeId] : [actor.employeeId, actor.employeeId];
      const requestFrom = `${this.wh("wh_transactions")} t WHERE ${requestsWhere}`;
      const detailFrom = `${this.wh("wh_transaction_items")} i JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id JOIN ${this.wh("wh_transactions")} t ON t.id=i.transaction_id WHERE ${requestsWhere}`;
      const loanWhere = consoleAccess ? `(${requestsWhere} OR l.borrower_id=?)` : "l.borrower_id=?";
      const loanFrom = `${this.wh("wh_loans")} l JOIN ${this.wh("wh_transaction_items")} i ON i.id=l.transaction_item_id LEFT JOIN ${this.wh("wh_inventory_movement_items")} issued ON issued.id=l.issue_movement_item_id LEFT JOIN ${this.wh("wh_inventory_balances")} opening ON opening.id=l.baseline_balance_id JOIN ${this.wh("wh_item_master")} m ON m.id=COALESCE(issued.item_id,opening.item_id,i.item_id) JOIN ${this.wh("wh_transactions")} t ON t.id=i.transaction_id LEFT JOIN ${this.core("sm_employee")} borrower_employee ON borrower_employee.employee_id=l.borrower_id WHERE ${loanWhere}`;
      const loanParams = consoleAccess ? [...requestParams, actor.employeeId] : [actor.employeeId];
      const overdueLoan = "l.status IN ('OPEN','PARTIAL') AND l.issued_qty+l.baseline_qty-l.returned_qty>0 AND l.return_deadline_at<UTC_TIMESTAMP(3)";
      const balanceFrom = `${this.wh("wh_inventory_balances")} b LEFT JOIN ${this.wh("wh_stock_card_items")} ci ON ci.id=b.stock_card_item_id LEFT JOIN ${this.wh("wh_stock_card")} card ON card.id=ci.stock_card_id LEFT JOIN ${this.wh("wh_inventory_items")} pi ON pi.id=b.inventory_item_id`;
      const balanceWhere = `((ci.id IS NULL AND pi.current_car_id IS NULL) OR ${unitScope("COALESCE(pi.current_car_id,card.car_id)")})`;
      const balanceScope = (column: string) => actor.scope.canViewAllUnits?`${column} IS NOT NULL`:`EXISTS(SELECT 1 FROM ${balanceFrom} WHERE b.id=${column} AND ${balanceWhere})`;
      const physicalFrom = `${this.wh("wh_inventory_items")} p JOIN ${this.wh("wh_item_master")} physical_sku ON physical_sku.id=p.item_id LEFT JOIN ${this.wh("wh_stock_card_items")} ci ON ci.id=p.stock_card_item_id LEFT JOIN ${this.wh("wh_stock_card")} card ON card.id=ci.stock_card_id LEFT JOIN ${this.core("cars")} physical_unit ON physical_unit.id=COALESCE(p.current_car_id,card.car_id) WHERE ${actor.scope.canViewAllUnits?"TRUE":unitScope("COALESCE(p.current_car_id,card.car_id)")}`;
      const sources = {
        partAllocations:query(`SELECT a.id,a.balance_id balanceId,a.master_panel_id masterPanelId,p.car_id carId,c.unit_name unit,m.item_name item,COALESCE(NULLIF(p.panel_name,''),p.name_part,CONCAT('Panel ',p.id)) panel,l.label location,CAST(a.qty AS CHAR) quantity,a.allocation_status status,a.started_at startedAt,a.ended_at endedAt,e.full_name actor FROM ${this.wh("wh_part_allocations")} a JOIN ${this.core("master_panels")} p ON p.id=a.master_panel_id JOIN ${this.core("cars")} c ON c.id=p.car_id JOIN ${this.wh("wh_inventory_balances")} b ON b.id=a.balance_id JOIN ${this.wh("wh_item_master")} m ON m.id=b.item_id JOIN ${this.wh("wh_storage_locations")} l ON l.id=b.location_id JOIN ${this.core("sm_employee")} e ON e.employee_id=a.allocated_by WHERE ${unitScope("p.car_id")}`,scopeParams,"a.started_at DESC,a.id"),
        uoms:query(`SELECT id,code,name,dimension,decimal_allowed decimalAllowed,is_active active FROM ${this.wh("wh_uom")}`,[],"code,id"),
        lots:query(`SELECT lot.id,CONCAT(item.item_name,' / ',lot.lot_number) name,lot.item_id itemId,lot.lot_number lotNumber,lot.manufactured_date manufacturedDate,lot.expiry_date expiryDate FROM ${this.wh("wh_inventory_lots")} lot JOIN ${this.wh("wh_item_master")} item ON item.id=lot.item_id`,[],"lot.lot_number,lot.id"),
        groups:query(`SELECT id,code,name,is_active active FROM ${this.wh("wh_item_groups")}`,[],"name,id"),
        categories:query(`SELECT id,code,name,is_active active FROM ${this.wh("wh_item_categories")}`,[],"name,id"),
        locationRules:query(`SELECT id,label name,parent_location_id parentLocationId,capacity_version version,capacity_method capacityMethod,capacity_item_id capacityItemId,CAST(capacity_quantity AS CHAR) capacityQuantity,manual_occupancy manualOccupancy,occupancy_reason notes FROM ${this.wh("wh_storage_locations")} WHERE is_active=1`,[],"label,id"),
        conversions:query(`SELECT conversion.id,item.item_name item,input.name alternativeUnit,CAST(conversion.factor AS CHAR) factor,item.uom baseUnit FROM ${this.wh("wh_item_uom_conversions")} conversion JOIN ${this.wh("wh_item_master")} item ON item.id=conversion.item_id JOIN ${this.wh("wh_uom")} input ON input.id=conversion.alternative_uom_id`,[],"item.item_name,conversion.id"),
        panelMappings:query(`SELECT mapping.id,item.item_name item,COALESCE(NULLIF(panel.panel_name,''),NULLIF(panel.name_part,''),CONCAT('Panel ',panel.id)) panel,mapping.compatibility_type compatibilityType,mapping.verification_status verificationStatus FROM ${this.wh("wh_item_panel_mapping")} mapping JOIN ${this.wh("wh_item_master")} item ON item.id=mapping.item_id JOIN ${this.core("master_panels")} panel ON panel.id=mapping.master_panel_id WHERE ${unitScope("panel.car_id")}`,scopeParams,"mapping.id"),
        alternatives:query(`SELECT mapping.id,item.item_name item,alternative.item_name alternative,mapping.is_active active,mapping.notes FROM ${this.wh("wh_item_alternatives")} mapping JOIN ${this.wh("wh_item_master")} item ON item.id=mapping.item_id JOIN ${this.wh("wh_item_master")} alternative ON alternative.id=mapping.alternative_item_id`,[],"mapping.id"),
        items: query(`SELECT id,item_name name,item_category category,uom unit,item_code itemCode,part_number partNumber,document_version version,item_group_id groupId,category_id categoryId,COALESCE(JSON_EXTRACT(request_approval_policy,'$.version'),0) requestPolicyVersion FROM ${this.wh("wh_item_master")} WHERE is_active=1 AND canonical_item_id IS NULL`, [], "item_name,id"),
        locations: query(`SELECT id,label name FROM ${this.wh("wh_storage_locations")} WHERE is_active=1`, [], "label,id"),
        parties: query(`SELECT id,name,party_type type,employee_id employeeId FROM ${this.wh("wh_inventory_parties")} WHERE is_active=1`, [], "name,id"),
        partySubjects: query(`SELECT CONCAT('EMPLOYEE:',employee_id) id,CONCAT('Karyawan · ',full_name) name FROM ${this.core("sm_employee")} WHERE is_active=1 UNION ALL SELECT CONCAT('CUSTOMER:',id),CONCAT('Customer · ',owner_name) FROM ${qualifyTable(this.env.CLIENT_DB_NAME,"sm_portal_accounts")} WHERE is_active=1 UNION ALL SELECT CONCAT('DIVISION:',id),CONCAT('Divisi · ',name) FROM ${this.core("sm_divisi")} UNION ALL SELECT CONCAT('VENDOR:',id),CONCAT('Vendor · ',vendor_name) FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_vendors")} WHERE is_active=1`, [], "name,id"),
        conditions: query(`SELECT code id,code,name,is_usable usable,is_active active FROM ${this.wh("wh_item_conditions")} WHERE is_active=1`, [], "name,code"),
        units: query(`SELECT c.id,c.unit_name name FROM ${this.core("cars")} c WHERE ${unitPredicate}`, scopeParams, "c.unit_name,c.id"),
        masterPanels: query(`SELECT CAST(panel.id AS CHAR) id,COALESCE(NULLIF(panel.panel_name,''),NULLIF(panel.name_part,''),CONCAT('Panel ',panel.id)) label,panel.car_id carId FROM ${this.core("master_panels")} panel WHERE ${unitScope("panel.car_id")}`, scopeParams, "panel.panel_name,panel.id"),
        countdownJobs: query(`SELECT job.id,COALESCE(NULLIF(job.work_description,''),'Pekerjaan Countdown') label,job.car_id carId,job.panel_id panelId FROM ${this.core("sm_jobdesc_countdown")} job WHERE ${unitScope("job.car_id")} AND job.division_id=?`, [...scopeParams, actor.divisionId], "job.work_description,job.id"),
        requests: query(`SELECT t.id,t.request_number requestNumber,t.car_name unit,t.employee_name requester,t.document_status status,t.document_version version,t.created_at createdAt FROM ${requestFrom}`, requestParams, "t.created_at DESC,t.id"),
        requestItems: query(`SELECT i.id,i.transaction_id requestId,t.car_id carId,t.division_id divisionId,t.request_number requestNumber,t.document_status requestStatus,i.item_id itemId,m.item_name itemName,m.item_name name,m.uom,i.master_panel_id masterPanelId,i.countdown_id countdownId,CAST(i.revised_qty AS CHAR) quantity,CAST(i.fulfilled_qty+i.baseline_fulfilled_qty AS CHAR) fulfilledQuantity,i.purpose,i.document_version version,i.search_version searchVersion,i.search_status searchStatus,i.search_deadline_at searchDeadlineAt FROM ${detailFrom}`, requestParams, "i.id"),
        loans: query(`SELECT l.id,i.transaction_id requestId,l.transaction_item_id requestItemId,l.borrower_id borrowerId,COALESCE(borrower_employee.full_name,l.borrower_id) borrower,m.id itemId,i.item_id requestedItemId,m.item_name item,CAST(l.issued_qty+l.baseline_qty AS CHAR) issuedQuantity,CAST(l.returned_qty AS CHAR) returnedQuantity,CAST(l.issued_qty+l.baseline_qty-l.returned_qty AS CHAR) outstandingQuantity,(${overdueLoan}) isOverdue,l.return_deadline_at deadline,l.status FROM ${loanFrom}`, loanParams, "l.created_at DESC,l.id"),
        substitutions: query(`SELECT s.id,i.transaction_id requestId,s.transaction_item_id requestItemId,s.alternative_item_id alternativeItemId,m.item_name requestedItem,alternative.item_name alternativeItem,CAST(s.approved_qty AS CHAR) quantity,s.decision,s.document_version version,s.notes,s.created_at createdAt FROM ${this.wh("wh_substitution_approvals")} s JOIN ${this.wh("wh_transaction_items")} i ON i.id=s.transaction_item_id JOIN ${this.wh("wh_transactions")} t ON t.id=i.transaction_id JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id JOIN ${this.wh("wh_item_master")} alternative ON alternative.id=s.alternative_item_id WHERE ${requestsWhere}`, requestParams, "s.created_at DESC,s.id"),
        materialIssues: query(`SELECT x.id,i.transaction_id requestId,x.transaction_item_id requestItemId,x.balance_id balanceId,b.item_id itemId,m.item_name item,CAST(x.issued_qty AS CHAR) quantity,CAST(x.consumed_qty AS CHAR) consumedQuantity,CAST(x.returned_qty AS CHAR) returnedQuantity,CAST(x.issued_qty-x.consumed_qty-x.returned_qty AS CHAR) remainingQuantity,x.created_at createdAt FROM ${this.wh("wh_material_issues")} x JOIN ${this.wh("wh_transaction_items")} i ON i.id=x.transaction_item_id JOIN ${this.wh("wh_transactions")} t ON t.id=i.transaction_id JOIN ${this.wh("wh_inventory_balances")} b ON b.id=x.balance_id JOIN ${this.wh("wh_item_master")} m ON m.id=b.item_id WHERE ${requestsWhere}`, requestParams, "x.created_at DESC,x.id"),
        positions: query(`SELECT b.id,m.item_name item,l.label location,o.name owner,c.name custodian,b.qty quantity,b.condition_code \`condition\`,b.availability_state state FROM ${balanceFrom} JOIN ${this.wh("wh_item_master")} m ON m.id=b.item_id JOIN ${this.wh("wh_storage_locations")} l ON l.id=b.location_id JOIN ${this.wh("wh_inventory_parties")} o ON o.id=b.owner_party_id LEFT JOIN ${this.wh("wh_inventory_parties")} c ON c.id=b.custodian_party_id WHERE ${balanceWhere}`, scopeParams, "b.id"),
        movements: query(`SELECT m.id,m.movement_type type,m.actor_id actor,m.occurred_at occurredAt,m.posted_at postedAt,m.reverses_movement_id reversesId FROM ${this.wh("wh_inventory_movements")} m WHERE EXISTS(SELECT 1 FROM ${this.wh("wh_inventory_movement_items")} i WHERE i.movement_id=m.id AND (${balanceScope("i.source_balance_id")} OR ${balanceScope("i.destination_balance_id")}))`, [...scopeParams, ...scopeParams], "m.posted_at DESC,m.id"),
        reservations: query(`SELECT r.id,r.balance_id balanceId,r.transaction_item_id requestItemId,CAST(r.reserved_qty-r.fulfilled_qty-r.released_qty AS CHAR) quantity,r.status,r.expires_at expiresAt FROM ${this.wh("wh_reservations")} r WHERE ${balanceScope("r.balance_id")} AND r.status IN ('ACTIVE','PARTIAL')`, scopeParams, "r.id"),
        counts: query(`SELECT i.id,i.adjustment_id adjustmentId,i.balance_id balanceId,CAST(i.reference_qty AS CHAR) referenceQuantity,CAST(i.physical_qty AS CHAR) physicalQuantity,CAST(i.variance_qty AS CHAR) varianceQuantity,i.counted_at countedAt,i.verification_status status FROM ${this.wh("wh_stock_opname_items")} i WHERE ${balanceScope("i.balance_id")}`, scopeParams, "i.counted_at DESC,i.id"),
        physicalItems: query(`SELECT p.id,p.item_id itemId,physical_sku.item_name item,physical_unit.unit_name unit,p.item_type type,p.serial_number serialNumber,p.stock_card_item_id stockCardItemId,card.car_id originCarId,COALESCE(p.current_car_id,card.car_id) currentCarId FROM ${physicalFrom}`, scopeParams, "p.id"),
        stockCards: query(`SELECT card.id,card.label,card.car_id carId,card.car_name unit,card.document_version version,i.id stockCardItemId,i.item_id itemId,m.item_name item FROM ${this.wh("wh_stock_card")} card JOIN ${this.wh("wh_stock_card_items")} i ON i.stock_card_id=card.id JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id WHERE ${unitScope("card.car_id")}`, scopeParams, "card.created_at DESC,card.id,i.id"),
        incidents: query(`SELECT x.id,x.balance_id balanceId,x.incident_type type,CAST(x.qty AS CHAR) quantity,x.notes,x.status,x.document_version version,x.occurred_at occurredAt,x.created_at createdAt FROM ${this.wh("wh_inventory_incidents")} x WHERE ${balanceScope("x.balance_id")}`, scopeParams, "x.created_at DESC,x.id"),
        partTransfers:query(`SELECT t.id,t.movement_id movementId,t.source_car_id sourceCarId,t.destination_car_id destinationCarId,s.unit_name sourceUnit,d.unit_name destinationUnit,t.transfer_type transferType,t.replacement_required replacementRequired,CASE WHEN EXISTS(SELECT 1 FROM ${this.wh("wh_inventory_movements")} reversed WHERE reversed.reverses_movement_id=t.movement_id AND reversed.movement_status='POSTED') THEN 'REVERSED' ELSE t.replacement_status END status,t.created_at createdAt FROM ${this.wh("wh_part_transfers")} t JOIN ${this.core("cars")} s ON s.id=t.source_car_id JOIN ${this.core("cars")} d ON d.id=t.destination_car_id WHERE ${unitScope("t.source_car_id")} OR ${unitScope("t.destination_car_id")}`,[...scopeParams,...scopeParams],"t.created_at DESC,t.id"),
        movementItems:query(`SELECT i.id,i.movement_id movementId,m.item_name item,CAST(i.base_qty AS CHAR) quantity,s.unit_name sourceUnit,d.unit_name destinationUnit FROM ${this.wh("wh_inventory_movement_items")} i JOIN ${this.wh("wh_part_transfers")} t ON t.movement_id=i.movement_id JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id JOIN ${this.core("cars")} s ON s.id=t.source_car_id JOIN ${this.core("cars")} d ON d.id=t.destination_car_id WHERE ${unitScope("t.source_car_id")} OR ${unitScope("t.destination_car_id")}`,[...scopeParams,...scopeParams],"i.id"),
        replacementReceipts:query(`SELECT i.id,m.item_name item,CAST(i.base_qty AS CHAR) quantity,c.car_id carId,c.car_name unit FROM ${this.wh("wh_inventory_movement_items")} i JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id JOIN ${this.wh("wh_inventory_balances")} b ON b.id=i.destination_balance_id JOIN ${this.wh("wh_stock_card_items")} ci ON ci.id=b.stock_card_item_id JOIN ${this.wh("wh_stock_card")} c ON c.id=ci.stock_card_id JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id WHERE ${unitScope("c.car_id")} AND h.movement_type IN ('CUSTOMER_RECEIPT','PURCHASE_RECEIPT','OPENING_BALANCE') AND b.qty>0 AND NOT EXISTS(SELECT 1 FROM ${this.wh("wh_inventory_movements")} x WHERE x.reverses_movement_id=h.id) AND i.base_qty>COALESCE((SELECT SUM(r.old_qty) FROM ${this.wh("wh_part_replacements")} r WHERE r.old_receipt_item_id=i.id),0)`,scopeParams,"h.posted_at DESC,i.id"),
        replacementInstallations:query(`SELECT i.id,m.item_name item,CAST(i.base_qty AS CHAR) quantity,t.car_id carId,t.car_name unit,d.master_panel_id masterPanelId FROM ${this.wh("wh_inventory_movement_items")} i JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id JOIN ${this.wh("wh_transaction_items")} d ON d.id=i.transaction_item_id JOIN ${this.wh("wh_transactions")} t ON t.id=d.transaction_id JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id WHERE ${unitScope("t.car_id")} AND h.movement_type='INSTALLATION' AND NOT EXISTS(SELECT 1 FROM ${this.wh("wh_inventory_movements")} x WHERE x.reverses_movement_id=h.id) AND i.base_qty>COALESCE((SELECT SUM(r.new_qty) FROM ${this.wh("wh_part_replacements")} r WHERE r.new_installation_item_id=i.id),0)`,scopeParams,"h.posted_at DESC,i.id"),
        replacements:query(`SELECT r.id,r.master_panel_id masterPanelId,p.car_id carId,c.unit_name unit,p.panel_name panel,old.item_name oldItem,replacement.item_name newItem,CAST(r.old_qty AS CHAR) oldQuantity,CAST(r.new_qty AS CHAR) newQuantity,r.disposition,r.document_status status,r.document_version version,r.reason,r.disposition_authorization_ref authorizationReference,r.occurred_at occurredAt,r.created_at createdAt FROM ${this.wh("wh_part_replacements")} r JOIN ${this.core("master_panels")} p ON p.id=r.master_panel_id JOIN ${this.core("cars")} c ON c.id=p.car_id JOIN ${this.wh("wh_inventory_balances")} ob ON ob.id=r.old_balance_id JOIN ${this.wh("wh_item_master")} old ON old.id=ob.item_id JOIN ${this.wh("wh_inventory_balances")} nb ON nb.id=r.new_balance_id JOIN ${this.wh("wh_item_master")} replacement ON replacement.id=nb.item_id WHERE ${unitScope("p.car_id")}`,scopeParams,"r.created_at DESC,r.id"),
        replenishment: query(`SELECT p.id,p.item_id itemId,m.item_name item,m.uom,p.location_id locationId,l.label location,p.warehouse_id warehouseId,h.name warehouse,CASE WHEN p.warehouse_id IS NULL THEN 'NEEDS_WAREHOUSE_MAPPING' WHEN h.is_active<>1 OR EXISTS(SELECT 1 FROM ${this.wh("wh_replenishment_policies")} legacy JOIN ${this.wh("wh_storage_locations")} legacy_location ON legacy_location.id=legacy.location_id WHERE legacy.id<>p.id AND legacy.item_id=p.item_id AND legacy.is_active=1 AND legacy.warehouse_id IS NULL AND legacy_location.warehouse_id=p.warehouse_id) THEN 'POLICY_REVIEW_REQUIRED' ELSE 'ACTIVE' END status,CAST(p.minimum_qty AS CHAR) minimumQuantity,CAST(p.target_qty AS CHAR) targetQuantity FROM ${this.wh("wh_replenishment_policies")} p JOIN ${this.wh("wh_item_master")} m ON m.id=p.item_id JOIN ${this.wh("wh_storage_locations")} l ON l.id=p.location_id LEFT JOIN ${this.wh("wh_warehouses")} h ON h.id=p.warehouse_id WHERE p.is_active=1 AND m.is_active=1 AND l.is_active=1`, [], "m.item_name,p.id"),
        assembly: query(`SELECT a.id,a.parent_inventory_item_id parentInventoryItemId,a.component_inventory_item_id componentInventoryItemId,parent_sku.item_name parentItem,component_sku.item_name componentItem,a.joined_at joinedAt,a.detached_at detachedAt FROM ${this.wh("wh_assembly_members")} a JOIN ${this.wh("wh_inventory_items")} parent ON parent.id=a.parent_inventory_item_id JOIN ${this.wh("wh_item_master")} parent_sku ON parent_sku.id=parent.item_id JOIN ${this.wh("wh_inventory_items")} component ON component.id=a.component_inventory_item_id JOIN ${this.wh("wh_item_master")} component_sku ON component_sku.id=component.item_id WHERE EXISTS(SELECT 1 FROM ${physicalFrom} AND p.id=a.parent_inventory_item_id)`, scopeParams, "a.joined_at DESC,a.id"),
      };
      if (options.reference) {
        const key = options.reference;
        const fields: Record<keyof InventoryWorkspace["references"], string[]> = {
          replacementReceipts:["id","item","unit"],replacementInstallations:["id","item","unit"],replacements:["id","oldItem","newItem","unit","panel","status"],
          partAllocations:["id","item","unit","panel","location"],
          partySubjects:["id","name"],uoms:["id","code","name"],lots:["id","name","lotNumber"],groups:["id","name","code"],categories:["id","name","code"],locationRules:["id","name"],
          partTransfers:["id","sourceUnit","destinationUnit","status"],movementItems:["id","item","sourceUnit","destinationUnit"],incidents:["id","type","notes","status"],
          items: ["id", "name", "itemCode", "partNumber"], units: ["id", "name"], locations: ["id", "name"], parties: ["id", "name", "type"], conditions: ["id", "name"],
          positions: ["id", "item", "location", "owner", "custodian"], requestItems: ["id", "requestId", "name", "purpose"], loans: ["id", "borrower", "item", "status"],
          substitutions: ["id", "requestedItem", "alternativeItem", "decision"], materialIssues: ["id", "item", "requestItemId"], reservations: ["id", "balanceId", "status"], movements: ["id", "type"], counts: ["id", "status"], physicalItems: ["id", "type", "serialNumber"], masterPanels: ["id", "label"], countdownJobs: ["id", "label"],
        };
        const source = key === "positions" ? query(`SELECT b.id,b.item_id itemId,m.item_name item,l.label location,o.name owner,custodian.name custodian FROM ${balanceFrom} JOIN ${this.wh("wh_item_master")} m ON m.id=b.item_id JOIN ${this.wh("wh_storage_locations")} l ON l.id=b.location_id JOIN ${this.wh("wh_inventory_parties")} o ON o.id=b.owner_party_id LEFT JOIN ${this.wh("wh_inventory_parties")} custodian ON custodian.id=b.custodian_party_id WHERE ${balanceWhere}`, scopeParams) : sources[key];
        const search = options.search?.trim() ?? "";
        const pattern = `%${search.replace(/[=%_]/gu, "=$&")}%`;
        const matches = fields[key].map(field => `CAST(reference_rows.\`${field}\` AS CHAR) LIKE ? ESCAPE '='`);
        const searchParams: unknown[] = search ? fields[key].map(() => pattern) : [];
        if (key === "items" && search) { matches.push(`reference_rows.id IN (SELECT alias_lookup.item_id FROM ${this.wh("wh_item_aliases")} alias_lookup WHERE alias_lookup.alias LIKE ? ESCAPE '=' GROUP BY alias_lookup.item_id)`); searchParams.push(pattern); }
        const orderFields = ["items", "units", "locations", "parties", "conditions"].includes(key) ? ["name", "id"] : ["masterPanels", "countdownJobs"].includes(key) ? ["label", "id"] : key === "positions" ? ["item", "location", "id"] : key === "requestItems" ? ["name", "id"] : ["loans", "materialIssues"].includes(key) ? ["item", "id"] : ["id"];
        const filters:string[]=search?[`(${matches.join(" OR ")})`]:[];
        if(key==="partAllocations")filters.push("reference_rows.endedAt IS NULL AND reference_rows.status='ACTIVE'");
        if(options.requestId){if(!["requestItems","loans","materialIssues","substitutions"].includes(key))throw new InventoryError("INVENTORY_FILTER_INVALID",400);filters.push("reference_rows.requestId=?");searchParams.push(options.requestId);}
        if(options.parentId){const column=({replacementReceipts:"carId",partAllocations:"balanceId",requestItems:"carId",physicalItems:"itemId",positions:"itemId",masterPanels:"carId",countdownJobs:"carId",movementItems:"movementId"} as Record<string,string>)[key];if(!column)throw new InventoryError("INVENTORY_FILTER_INVALID",400);filters.push(`reference_rows.\`${column}\`=?`);searchParams.push(options.parentId);}
        if(options.panelId){if(key!=="countdownJobs")throw new InventoryError("INVENTORY_FILTER_INVALID",400);filters.push("reference_rows.panelId=?");searchParams.push(options.panelId);}
        const selected = query(`SELECT reference_rows.* FROM (${source.sql}) reference_rows${filters.length?` WHERE ${filters.join(" AND ")}`:""}`, [...source.params, ...searchParams], orderFields.map(field => `reference_rows.\`${field}\``).join(","));
        const found = await readRows(selected, limit, offset), total = await countRows(selected);
        let mapped: Array<Record<string, unknown>> = found;
        if (key === "positions") {
          const available = await getAvailability(connection, found.map(row => row.id), this.env.WAREHOUSE_DB_NAME);
          const byId = new Map(available.map(row => [row.id, row]));
          mapped = found.map(row => { const balance = byId.get(row.id)!; return { id: row.id, label: `${row.item} · ${row.location} · ${balance.qty}`, itemId: balance.item_id, quantity: balance.qty, availableQuantity: balance.free_qty, version: balance.row_version, ...positionIdentity(balance) }; });
        } else if (key === "requestItems") mapped = found.map(row => ({ id: row.id, requestId:row.requestId,carId:row.carId,divisionId:Number(row.divisionId),requestNumber:row.requestNumber,requestStatus:row.requestStatus,itemId:row.itemId,itemName:row.itemName,uom:row.uom,masterPanelId:row.masterPanelId==null?null:Number(row.masterPanelId),countdownId:row.countdownId??null,purpose:row.purpose,label: `${row.name} · ${row.quantity}`, version: Number(row.version), quantity: String(row.quantity), fulfilledQuantity: String(row.fulfilledQuantity),searchVersion:Number(row.searchVersion),searchStatus:row.searchStatus,searchDeadlineAt:row.searchDeadlineAt }));
        else if(key==="partTransfers")mapped=found.map(row=>({id:row.id,label:`${row.sourceUnit} → ${row.destinationUnit} · ${row.status}`,movementId:row.movementId,status:row.status}));
        else if(key==="replacementReceipts"||key==="replacementInstallations")mapped=found.map(row=>({id:row.id,label:`${row.item} · ${row.unit} · ${row.quantity}`,carId:row.carId,masterPanelId:row.masterPanelId}));
        else if(key==="replacements")mapped=found.map(row=>({id:row.id,label:`${row.oldItem} → ${row.newItem} · ${row.unit} · ${row.status}`,version:Number(row.version),status:row.status}));
        else if(key==="movementItems")mapped=found.map(row=>({id:row.id,label:`${row.item} · ${row.quantity} · ${row.sourceUnit} → ${row.destinationUnit}`,movementId:row.movementId}));
        else if(key==="incidents")mapped=found.map(row=>({id:row.id,label:`${row.type} · ${row.notes} · ${row.status}`,version:Number(row.version),status:row.status}));
        else if(key==="partAllocations")mapped=found.map(row=>({...row,label:`${row.item} · ${row.unit} · ${row.panel} · ${row.quantity}`}));
        else if (key === "loans") mapped = found.map(row => ({ id: row.id, label: `${row.item} · ${row.borrower}`, quantity: String(row.issuedQuantity), returnedQuantity: String(row.returnedQuantity),requestId:row.requestId,requestItemId:row.requestItemId,itemId:row.itemId,borrowerId:row.borrowerId }));
        else if (key === "substitutions") mapped = found.map(row => ({ id: row.id, label: `${row.requestedItem} → ${row.alternativeItem} · ${row.decision}`, requestItemId: row.requestItemId, version: Number(row.version), alternativeItemId: row.alternativeItemId, quantity: String(row.quantity), decision: row.decision }));
        else if (key === "materialIssues") mapped = found.map(row => ({ id: row.id, label: `${row.item} · ${row.remainingQuantity}`, requestItemId: row.requestItemId, balanceId: row.balanceId, quantity: String(row.quantity), consumedQuantity: String(row.consumedQuantity), returnedQuantity: String(row.returnedQuantity), remainingQuantity: String(row.remainingQuantity) }));
        else if (key === "reservations") mapped = found.map(row => ({ id: row.id, label: `${row.id} · ${row.quantity}` }));
        else if (key === "movements") mapped = found.map(row => ({ id: row.id, label: `${row.type} · ${row.id}` }));
        else if (key === "counts") mapped = found.map(row => ({ id: row.id, label: `${row.status} · ${row.id}` }));
        else if (key === "physicalItems") mapped = found.map(row => ({ id: row.id, label: `${row.item} · ${row.type} · ${row.serialNumber ?? row.id}`,itemId:row.itemId,stockCardItemId:row.stockCardItemId }));
        const references: InventoryWorkspace["references"] = { items: [], positions: [], requestItems: [], loans: [], units: [], parties: [], locations: [], reservations: [], movements: [], counts: [], physicalItems: [], [key]: mapped };
        return { actorId: actor.employeeId, rows: mapped, references, summary: {}, pagination: { offset, limit, total, hasMore: offset + mapped.length < total }, referenceMeta: { [key]: { limit, returned: mapped.length, truncated: total > mapped.length } }, asOf: new Date().toISOString() };
      }
      const items = await reference("items", sources.items,25), units = await reference("units", sources.units,25);
      const conditions = await reference("conditions", sources.conditions);
      const masterPanels = await reference("masterPanels", sources.masterPanels,25), countdownJobs = await reference("countdownJobs", sources.countdownJobs,25);
      const details = await reference("requestItems", sources.requestItems,25), loans = await reference("loans", sources.loans,25);
      const substitutions = await reference("substitutions", sources.substitutions,25), materialIssues = await reference("materialIssues", sources.materialIssues,25);
      const consoleReference = async (name: keyof typeof sources) => consoleAccess ? reference(name, sources[name],25) : [];
      const catalogKinds=["uoms","lots","conversions","groups","categories","conditions","panelMappings","alternatives","locationRules","parties"] as const;
      if(options.catalog&&!catalogKinds.includes(options.catalog))throw new InventoryError("INVENTORY_FILTER_INVALID",400);
      const catalogSource=sources[options.catalog??"uoms"];
      if(section==="catalog"){
        const pattern=`%${options.search?.trim().replace(/[=%_]/gu,"=$&")??""}%`;
        const searchField=({uoms:"name",lots:"name",conversions:"item",groups:"name",categories:"name",conditions:"name",panelMappings:"item",alternatives:"item",locationRules:"name",parties:"name"} as const)[options.catalog??"uoms"];
        const source=options.search?query(`SELECT catalog_rows.* FROM (${catalogSource.sql}) catalog_rows WHERE catalog_rows.\`${searchField}\` LIKE ? ESCAPE '='`,[...catalogSource.params,pattern],"id"):catalogSource;
        const page=await readRows(source,limit,offset),total=await countRows(source);
        for(const name of ["uoms","lots","groups","categories","locationRules"] as const)referenceMeta[name]={limit:0,returned:0,truncated:true};
        return{actorId:actor.employeeId,rows:page,references:{items:items as InventoryWorkspace["references"]["items"],positions:[],requestItems:[],loans:[],units:units as InventoryWorkspace["references"]["units"],parties:[],locations:[],reservations:[],movements:[],counts:[],physicalItems:[],conditions:conditions as InventoryWorkspace["references"]["conditions"],masterPanels:masterPanels as InventoryWorkspace["references"]["masterPanels"],uoms:[],lots:[],groups:[],categories:[],locationRules:[]},pagination:{offset,limit,total,hasMore:offset+page.length<total},referenceMeta,summary:{},asOf:new Date().toISOString()};
      }
      const locations = await consoleReference("locations"), parties = await consoleReference("parties"), positionIds = await consoleReference("positions");
      const movements = await consoleReference("movements"), reservations = await consoleReference("reservations"), counts = await consoleReference("counts"), physical = await consoleReference("physicalItems");
      const sectionSource: Record<string, ReadQuery> = { replacements:sources.replacements,"part-allocations":sources.partAllocations,transfers:sources.partTransfers,requests: sources.requests, loans: sources.loans, balances: sources.positions, reports: sources.positions, dashboard: sources.positions, movements: sources.movements, reservations: sources.reservations, counts: sources.counts, "physical-items": sources.physicalItems, storage: sources.locations, "stock-cards": sources.stockCards, incidents: sources.incidents, replenishment: sources.replenishment, assembly: sources.assembly, substitutions: sources.substitutions, "material-issues": sources.materialIssues };
      let selectedSource=sectionSource[section];
      if(options.requestId&&selectedSource){const key=section==="requests"?"id":["loans","material-issues","substitutions"].includes(section)?"requestId":null;if(!key)throw new InventoryError("INVENTORY_FILTER_INVALID",400);selectedSource=query(`SELECT request_rows.* FROM (${selectedSource.sql}) request_rows WHERE request_rows.\`${key}\`=?`,[...selectedSource.params,options.requestId],"id");}
      if(selectedSource&&(options.search||options.status||options.sortBy)){
        const fields=sortFields;
        const conditions:string[]=[],params=[...selectedSource.params];
        if(options.search){const pattern=`%${options.search.trim().replace(/[=%_]/gu,"=$&")}%`;conditions.push(`(${["id",...fields].map(field=>`CAST(filtered_inventory.\`${field}\` AS CHAR) LIKE ? ESCAPE '='`).join(" OR ")})`);params.push(...["id",...fields].map(()=>pattern));}
        if(options.status){const key=section==="balances"||section==="dashboard"?"state":section==="substitutions"?"decision":"status";if(!fields.includes(key))throw new InventoryError("INVENTORY_STATUS_FILTER_UNAVAILABLE",400);conditions.push(`filtered_inventory.\`${key}\`=?`);params.push(options.status);}
        const field=options.sortBy??"id";if(!["id",...fields].includes(field))throw new InventoryError("INVENTORY_SORT_UNAVAILABLE",400);
        const expression=/quantity$/iu.test(field)?`CAST(filtered_inventory.\`${field}\` AS DECIMAL(18,6))`:`filtered_inventory.\`${field}\``;
        selectedSource=query(`SELECT filtered_inventory.* FROM (${selectedSource.sql}) filtered_inventory${conditions.length?` WHERE ${conditions.join(" AND ")}`:""}`,params,`${expression} ${(options.sortDirection??"asc").toUpperCase()},filtered_inventory.id${section==="stock-cards"?",filtered_inventory.stockCardItemId":""}`);
      }
      const page = section === "references" ? [] : await readRows(selectedSource!, limit, offset);
      let rows: Array<Record<string, unknown>> = page;
      const total = section === "references" ? 0 : await countRows(selectedSource!);
      const selectedPositions = ["balances", "reports", "dashboard"].includes(section) ? page : [];
      const balances = await getAvailability(connection, [...new Set([...positionIds, ...selectedPositions].map(row => String(row.id)))], this.env.WAREHOUSE_DB_NAME);
      const [labels] = balances.length ? await connection.query<RowDataPacket[]>(`SELECT b.id,m.item_name item,l.label location,o.name owner,c.name custodian FROM ${this.wh("wh_inventory_balances")} b JOIN ${this.wh("wh_item_master")} m ON m.id=b.item_id JOIN ${this.wh("wh_storage_locations")} l ON l.id=b.location_id JOIN ${this.wh("wh_inventory_parties")} o ON o.id=b.owner_party_id LEFT JOIN ${this.wh("wh_inventory_parties")} c ON c.id=b.custodian_party_id WHERE b.id IN (${balances.map(() => "?").join(",")})`, balances.map(row => row.id)) : [[]];
      const labelById = new Map(labels.map(row => [row.id, row]));
      const balanceById = new Map(balances.map(row => [row.id, { id: row.id, itemId: row.item_id, item: labelById.get(row.id)?.item, location: labelById.get(row.id)?.location, owner: labelById.get(row.id)?.owner, custodian: labelById.get(row.id)?.custodian ?? null, quantity: row.qty, reservedQuantity: row.reserved_qty, availableQuantity: row.free_qty, version: row.row_version, condition: row.condition_code, state: row.availability_state, ...positionIdentity(row) }]));
      if (selectedPositions.length) rows = selectedPositions.map(row => balanceById.get(row.id)!);
      if (section === "loans") rows = rows.map(row => ({ ...row, isOverdue: Number(row.isOverdue)===1 }));
      if (section === "movements" && rows.length) {
        const [reasons] = await connection.query<RowDataPacket[]>(`SELECT m.id movementId,JSON_UNQUOTE(JSON_EXTRACT(a.new_data,'$.reason')) reason FROM ${this.wh("wh_inventory_movements")} m JOIN ${this.core("sm_transaction_operations")} o ON o.business_event_key=m.business_event_key AND o.completed_at IS NOT NULL JOIN ${qualifyTable(this.env.AUDIT_DB_NAME,"log_audit_trails")} a ON a.source_db=? AND a.table_name='business_operations' AND a.record_id=CAST(o.id AS CHAR) COLLATE utf8mb4_unicode_ci AND a.performed_by=o.actor_employee_id COLLATE utf8mb4_unicode_ci WHERE m.id IN (${rows.map(() => "?").join(",")}) AND JSON_TYPE(JSON_EXTRACT(a.new_data,'$.reason'))='STRING' ORDER BY a.id DESC`, [this.env.CORE_DB_NAME, ...rows.map(row => row.id)]);
        const reasonByMovement = new Map<string, string>();
        for (const row of reasons) if (!reasonByMovement.has(String(row.movementId))) reasonByMovement.set(String(row.movementId), String(row.reason));
        rows = rows.map(row => ({ ...row, reason: reasonByMovement.get(String(row.id)) ?? null }));
      }
      if (section === "requests" && rows.length) {
        const [pageDetails] = await connection.query<RowDataPacket[]>(`SELECT i.id,i.transaction_id requestId,i.item_id itemId,m.item_name name,CAST(i.original_qty AS CHAR) originalQuantity,CAST(i.revised_qty AS CHAR) quantity,CAST(i.fulfilled_qty+i.baseline_fulfilled_qty AS CHAR) fulfilledQuantity,i.purpose,i.document_version version,i.search_version searchVersion,i.search_status searchStatus,i.search_deadline_at searchDeadlineAt FROM ${this.wh("wh_transaction_items")} i JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id WHERE i.transaction_id IN (${rows.map(() => "?").join(",")}) ORDER BY i.transaction_id,i.id`, rows.map(row => row.id));
        const detailByRequest = new Map<string, RowDataPacket[]>();
        for (const detail of pageDetails) { const list = detailByRequest.get(detail.requestId) ?? []; list.push(detail); detailByRequest.set(detail.requestId, list); }
        const pageSubstitutions = await reference("pageSubstitutions", query(`${sources.substitutions.sql} AND t.id IN (${rows.map(() => "?").join(",")})`, [...requestParams, ...rows.map(row => row.id)], sources.substitutions.order));
        rows = rows.map(row => {
          const items = detailByRequest.get(String(row.id)) ?? [];
          const fulfillmentStatus = items.length && row.status === "APPROVED" && items.every(item => parseQuantity(String(item.fulfilledQuantity)) >= parseQuantity(String(item.quantity))) ? "CLOSED" : items.some(item => parseQuantity(String(item.fulfilledQuantity)) > 0n) ? "PARTIAL" : "OPEN";
          return { ...row, fulfillmentStatus, items, substitutions: pageSubstitutions.filter(substitution => substitution.requestId === row.id), substitutionsTruncated: referenceMeta.pageSubstitutions!.truncated };
        });
        const [history]=await connection.query<RowDataPacket[]>(`SELECT e.id,i.transaction_id requestId,m.item_name item,e.status,e.deadline_at deadline,e.notes,e.created_at createdAt,a.full_name actor FROM ${this.wh("wh_request_search_events")} e JOIN ${this.wh("wh_transaction_items")} i ON i.id=e.transaction_item_id JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id JOIN ${this.core("sm_employee")} a ON a.employee_id=e.actor_id WHERE i.transaction_id IN (${rows.map(()=>"?").join(",")}) ORDER BY e.created_at DESC,e.id`,rows.map(row=>row.id));
        rows=rows.map(row=>({...row,history:history.filter(event=>event.requestId===row.id)}));
      }
      if(section==="incidents"&&rows.length){
        const [events]=await connection.query<RowDataPacket[]>(`SELECT e.id,e.incident_id incidentId,e.status,e.notes,e.created_at createdAt,a.full_name actor FROM ${this.wh("wh_incident_events")} e JOIN ${this.core("sm_employee")} a ON a.employee_id=e.actor_id WHERE e.incident_id IN (${rows.map(()=>"?").join(",")}) ORDER BY e.created_at DESC,e.id`,rows.map(row=>row.id));
        rows=rows.map(row=>({...row,history:events.filter(event=>event.incidentId===row.id)}));
      }
      if(section==="replacements"&&rows.length){
        const [events]=await connection.query<RowDataPacket[]>(`SELECT CAST(id AS CHAR) id,record_id replacementId,created_at createdAt,performed_name actor,JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.status')) status,JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.reason')) notes FROM ${qualifyTable(this.env.AUDIT_DB_NAME,"log_audit_trails")} WHERE source_db=? AND table_name='wh_part_replacements' AND record_id IN (${rows.map(()=>"?").join(",")}) ORDER BY created_at DESC,id DESC`,[this.env.WAREHOUSE_DB_NAME,...rows.map(row=>row.id)]);
        rows=rows.map(row=>({...row,history:events.filter(event=>event.replacementId===row.id)}));
      }
      if(section==="transfers"&&rows.length){
        const [events]=await connection.query<RowDataPacket[]>(`SELECT r.id,r.transfer_id transferId,m.item_name item,CAST(r.qty AS CHAR) quantity,r.notes,r.created_at createdAt,a.full_name actor FROM ${this.wh("wh_replacement_resolutions")} r JOIN ${this.wh("wh_inventory_movement_items")} i ON i.id=r.original_movement_item_id JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id JOIN ${this.core("sm_employee")} a ON a.employee_id=r.actor_id WHERE r.transfer_id IN (${rows.map(()=>"?").join(",")}) ORDER BY r.created_at DESC,r.id`,rows.map(row=>row.id));
        rows=rows.map(row=>({...row,history:events.filter(event=>event.transferId===row.id)}));
      }
      if (section === "replenishment" && rows.length) {
        const available = new Map<string, bigint>();
        let after = "";
        while (true) {
          const [batch] = await connection.query<RowDataPacket[]>(`SELECT b.id,b.item_id,storage.warehouse_id FROM ${balanceFrom} JOIN ${this.wh("wh_storage_locations")} storage ON storage.id=b.location_id WHERE ${balanceWhere} AND b.id>? AND EXISTS(SELECT 1 FROM ${this.wh("wh_inventory_parties")} owner WHERE owner.id=b.owner_party_id AND owner.party_type='COMPANY' AND owner.is_active=1) AND EXISTS(SELECT 1 FROM ${this.wh("wh_replenishment_policies")} p WHERE p.id IN (${rows.map(() => "?").join(",")}) AND p.item_id=b.item_id AND p.warehouse_id=storage.warehouse_id) ORDER BY b.id LIMIT 1000`, [...scopeParams, after, ...rows.map(row => row.id)]);
          if (!batch.length) break;
          const warehousesByBalance=new Map(batch.map(row=>[String(row.id),row.warehouse_id]));
          for (const balance of await getAvailability(connection, batch.map(row => row.id), this.env.WAREHOUSE_DB_NAME)) {
            const key = `${balance.item_id}:${warehousesByBalance.get(String(balance.id))}`;
            available.set(key, (available.get(key) ?? 0n) + parseQuantity(balance.free_qty));
          }
          after = String(batch[batch.length - 1]!.id);
          if (batch.length < 1000) break;
        }
        const purchase=(table:string)=>qualifyTable(this.env.PURCHASE_DB_NAME,table);
        const itemIds=[...new Set(rows.map(row=>row.itemId))];
        const [incoming]=await connection.query<RowDataPacket[]>(`WITH stock_lines AS (
          SELECT r.po_item_id,r.item_id,r.qty FROM ${purchase("pur_po_revision_items")} r
          JOIN ${purchase("pur_po_header")} h ON h.active_revision_id=r.revision_id
          JOIN ${this.wh("wh_item_master")} m ON m.id=r.item_id AND m.uom=r.uom
          WHERE r.item_id IN (${itemIds.map(()=>"?").join(",")}) AND h.document_status='PURCHASED'
            AND NOT EXISTS(SELECT 1 FROM ${purchase("pur_pr_po_allocations")} a WHERE a.po_item_id=r.po_item_id AND a.qty>a.cancelled_qty)
        ), received AS (
          SELECT g.po_item_id,SUM(g.received_qty) qty FROM ${purchase("pur_gr_items")} g
          JOIN stock_lines s ON s.po_item_id=g.po_item_id AND s.item_id=g.item_id GROUP BY g.po_item_id
        ), replacements AS (
          SELECT g.po_item_id,SUM(r.qty) qty FROM ${purchase("pur_return_items")} r
          JOIN ${purchase("pur_gr_items")} g ON g.id=r.gr_item_id
          JOIN stock_lines s ON s.po_item_id=g.po_item_id AND s.item_id=g.item_id
          WHERE r.resolution='REPLACE' GROUP BY g.po_item_id
        ) SELECT s.item_id,CAST(SUM(GREATEST(s.qty-COALESCE(g.qty,0)+COALESCE(r.qty,0),0)) AS CHAR) qty
          FROM stock_lines s LEFT JOIN received g ON g.po_item_id=s.po_item_id
          LEFT JOIN replacements r ON r.po_item_id=s.po_item_id GROUP BY s.item_id`,itemIds);
        const inbound=new Map(incoming.map(row=>[String(row.item_id),String(row.qty)]));
        rows = rows.map(policy => { const incomingQuantity=formatDecimal(parseDecimal(inbound.get(String(policy.itemId))??"0"));if(policy.status!=="ACTIVE")return{...policy,availableQuantity:null,unallocatedInboundQuantity:incomingQuantity,replenishmentQuantity:null};const quantity = available.get(`${policy.itemId}:${policy.warehouseId}`) ?? 0n; return { ...policy, availableQuantity: formatDecimal(quantity),unallocatedInboundQuantity:incomingQuantity, replenishmentQuantity: formatQuantity(quantity < parseQuantity(String(policy.minimumQuantity)) ? parseQuantity(String(policy.targetQuantity)) - quantity : 0n) }; });
      }
      const globalConsole=consoleAccess&&actor.scope.canViewAllUnits;
      const positionCount=globalConsole?`(SELECT COUNT(*) FROM ${this.wh("wh_inventory_balances")})`:consoleAccess?`(SELECT COUNT(*) FROM ${balanceFrom} WHERE ${balanceWhere})`:"0";
      const movementCount=globalConsole?`(SELECT COUNT(*) FROM ${this.wh("wh_inventory_movements")})`:consoleAccess?`(SELECT COUNT(*) FROM (${sources.movements.sql}) scoped_movements)`:"0";
      const [summary] = await connection.query<RowDataPacket[]>(`SELECT (SELECT COUNT(*) FROM ${requestFrom}) requestCount,(SELECT COUNT(*) FROM ${loanFrom} AND l.status IN ('OPEN','PARTIAL')) openLoanCount,(SELECT COUNT(*) FROM ${loanFrom} AND ${overdueLoan}) overdueLoanCount,${positionCount} positionCount,${movementCount} movementCount`, [...requestParams, ...loanParams, ...loanParams, ...(consoleAccess ? [...scopeParams, ...scopeParams, ...scopeParams] : [])]);
      const positions = positionIds.map(row => balanceById.get(row.id)!);
      referenceMeta.partAllocations={limit:0,returned:0,truncated:true};
      for(const key of ["replacementReceipts","replacementInstallations","replacements"])referenceMeta[key]={limit:0,returned:0,truncated:true};
      return {
        actorId: actor.employeeId, rows, pagination: { offset, limit, total, hasMore: offset + rows.length < total }, referenceMeta,
        references: {
          partAllocations:[],replacementReceipts:[],replacementInstallations:[],replacements:[],
          masterPanels: masterPanels as InventoryWorkspace["references"]["masterPanels"], countdownJobs: countdownJobs as InventoryWorkspace["references"]["countdownJobs"], conditions: conditions as InventoryWorkspace["references"]["conditions"], items: items as InventoryWorkspace["references"]["items"], locations: locations as InventoryWorkspace["references"]["locations"], parties: parties as InventoryWorkspace["references"]["parties"], units: units as InventoryWorkspace["references"]["units"],
          positions: positions.map(row => ({ id: row.id, label: `${row.item} · ${row.location} · ${row.quantity}`, itemId: row.itemId, quantity: row.quantity, availableQuantity: row.availableQuantity, version: row.version, locationId: row.locationId, ownerPartyId: row.ownerPartyId, custodianPartyId: row.custodianPartyId, conditionCode: row.conditionCode, availabilityState: row.availabilityState, inventoryItemId: row.inventoryItemId, stockCardItemId: row.stockCardItemId, lotId: row.lotId, presence: row.presence })),
          requestItems: [...new Map([...details,...(section==="requests"?rows.flatMap(row=>row.items as RowDataPacket[]):[])].map(row=>[row.id,row])).values()].map(row => ({ id: row.id, label: `${row.name} · ${row.quantity}`, version: Number(row.version), quantity: String(row.quantity), fulfilledQuantity: String(row.fulfilledQuantity),searchVersion:Number(row.searchVersion),searchStatus:row.searchStatus,searchDeadlineAt:row.searchDeadlineAt })),
          loans: loans.map(row => ({ id: row.id, label: `${row.item} · ${row.borrower}`, quantity: String(row.issuedQuantity), returnedQuantity: String(row.returnedQuantity) })), reservations: reservations.map(row => ({ id: row.id, label: `${row.id} · ${row.quantity}` })), movements: movements.map(row => ({ id: row.id, label: `${row.type} · ${row.id}` })), counts: counts.map(row => ({ id: row.id, label: `${row.status} · ${row.id}` })), physicalItems: physical.map(row => ({ id: row.id, label: `${row.item} · ${row.type} · ${row.serialNumber ?? row.id}`,itemId:row.itemId,stockCardItemId:row.stockCardItemId })),
          substitutions: substitutions.map(row => ({ id: row.id, label: `${row.requestedItem} → ${row.alternativeItem} · ${row.decision}`, requestItemId: row.requestItemId, version: Number(row.version), alternativeItemId: row.alternativeItemId, quantity: String(row.quantity), decision: row.decision })),
          materialIssues: materialIssues.map(row => ({ id: row.id, label: `${row.item} · ${row.remainingQuantity}`, requestItemId: row.requestItemId, balanceId: row.balanceId, quantity: String(row.quantity), consumedQuantity: String(row.consumedQuantity), returnedQuantity: String(row.returnedQuantity), remainingQuantity: String(row.remainingQuantity) })),
        },
        summary: { requestCount: Number(summary[0]!.requestCount), openLoanCount: Number(summary[0]!.openLoanCount), overdueLoanCount: Number(summary[0]!.overdueLoanCount), positionCount: Number(summary[0]!.positionCount), movementCount: Number(summary[0]!.movementCount) }, asOf: new Date().toISOString(),
      };
    } finally { connection.release(); }
  }
}
