import { compatibilityDecimal,resolveRequestDivision,validateRequestParents,validateMasterItem,nextRequestNumber,validateRequestScope } from "@/services/purchase/request-validation";
import { lockActiveBaseUom } from "@/services/inventory/inventory-catalog.service";
import { randomUUID } from "node:crypto";
import { runBusinessTransaction } from "@/services/transactions/business-transaction";
import {cancelProcurementRequest,type RequestCancellationContext} from "@/services/purchase/request-cancellation";
import type { AuthScope } from "@smsystem/contracts/auth";
import type {
  CreateVendorRequest,
  VendorDetailItem,
  VendorContextReferences,
  VendorGridQuery,
  VendorGridReference,
  VendorMutationResult,
  VendorRecord,
  VendorStatusUpdateRequest,
  VendorSummary,
  ReceiveVendorRequest,
} from "@smsystem/contracts/vendor";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { getMySqlPool } from "@/db/mysql";

interface ScopeParams {
  employeeId: string;
  scope: AuthScope;
}

interface VendorListParams extends ScopeParams {
  query: VendorGridQuery;
}

interface CountRow extends RowDataPacket {
  total: number;
}

interface SummaryRow extends RowDataPacket {
  pendingApproval: number | null;
  activeVendorCount: number | null;
  overdueCount: number | null;
  reworkCount: number | null;
}

interface OptionRow extends RowDataPacket {
  value: string | number | null;
  label: string | null;
}

interface VendorRow extends RowDataPacket {
  wovId: string;
  documentVersion: number;
  submittedBy: string | null;
  receivedBy: string | null;
  targetDivisionId: number | null;
  wovNumber: string;
  carId: string | null;
  unitName: string | null;
  customerName: string | null;
  coreId: string | null;
  prId: string | null;
  divisionName: string | null;
  requestedBy: string | null;
  requestedByName: string | null;
  accTracking: string;
  status: string | null;
  vendorId: string | null;
  vendorName: string;
  picVendor: string | null;
  itemName: string;
  quantity: number | null;
  uom: string | null;
  goodsConditionOut: string | null;
  goodsConditionIn: string | null;
  dateOut: string | null;
  targetDateReturn: string | null;
  dateIn: string | null;
  qcStatus: string | null;
  estimatedCost: number | null;
  actualCost: number | null;
  remarks: string | null;
  createdAt: string;
  updatedAt: string | null;
  agingDays: number | null;
}

interface CreateVendorContext {
  actorId: string;
  actorName: string;
  divisionName: string;
  scope?: AuthScope;
}

function normalizeVendorApprovalStage(value: unknown): VendorRecord["accTracking"] {
  const stage = String(value ?? "").trim().toUpperCase();
  if (
    stage === "PENDING_ADV" ||
    stage === "PENDING_KP" ||
    stage === "PENDING_PM" ||
    stage === "APPROVED"
  ) {
    return stage;
  }

  if (stage === "1" || stage === "TRUE") {
    return "APPROVED";
  }

  return "PENDING_ADV";
}

function computeVendorRisk(params: {
  status: string;
  agingDays: number;
  targetDateReturn: string | null;
}): { riskScore: number; isCritical: boolean } {
  let score = Math.min(40, Math.max(0, params.agingDays * 6));

  if (params.status === "PROSES_VENDOR") {
    score += 20;
  } else if (params.status === "DONE_VENDOR") {
    score += 10;
  } else if (params.status === "REWORK_VENDOR") {
    score += 30;
  } else if (params.status === "SENT") {
    score += 15;
  }

  if (params.targetDateReturn) {
    const target = new Date(params.targetDateReturn);
    const now = new Date();
    if (Number.isFinite(target.getTime()) && target.getTime() < now.getTime()) {
      score += 20;
    }
  }

  const riskScore = Math.min(100, score);
  return {
    riskScore,
    isCritical:
      ["SENT", "PROSES_VENDOR", "DONE_VENDOR", "REWORK_VENDOR"].includes(params.status) &&
      (params.agingDays >= 5 || riskScore >= 70),
  };
}

function mapVendorRow(row: VendorRow): VendorRecord {
  const agingDays = Math.max(0, Number(row.agingDays ?? 0));
  const accTracking = normalizeVendorApprovalStage(row.accTracking);
  const risk = computeVendorRisk({
    status: row.status ?? "OPEN",
    agingDays,
    targetDateReturn: row.targetDateReturn,
  });

  return {
    wovId: row.wovId,
    documentVersion: Number(row.documentVersion ?? 1),
    submittedBy: row.submittedBy == null ? null : String(row.submittedBy),
    receivedBy: row.receivedBy == null ? null : String(row.receivedBy),
    targetDivisionId: row.targetDivisionId == null ? null : Number(row.targetDivisionId),
    wovNumber: row.wovNumber,
    carId: row.carId,
    unitName: row.unitName ?? row.carId ?? "-",
    customerName: row.customerName ?? "-",
    coreId: row.coreId,
    prId: row.prId,
    divisionName: row.divisionName ?? "-",
    requestedBy: row.requestedBy,
    requestedByName: row.requestedByName ?? row.requestedBy ?? "-",
    accTracking,
    status: (row.status ?? "OPEN") as VendorRecord["status"],
    vendorId: row.vendorId,
    vendorName: row.vendorName,
    picVendor: row.picVendor,
    itemName: row.itemName,
    quantity: row.quantity === null ? null : Number(row.quantity),
    uom: row.uom,
    goodsConditionOut: row.goodsConditionOut,
    goodsConditionIn: row.goodsConditionIn,
    dateOut: row.dateOut,
    targetDateReturn: row.targetDateReturn,
    dateIn: row.dateIn,
    qcStatus: row.qcStatus as VendorRecord["qcStatus"],
    estimatedCost: row.estimatedCost === null ? null : Number(row.estimatedCost),
    actualCost: row.actualCost === null ? null : Number(row.actualCost),
    remarks: row.remarks,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    agingDays,
    riskScore: risk.riskScore,
    isCritical: risk.isCritical,
  };
}

function buildScopeWhereClause(scope: AuthScope, employeeId: string, params: unknown[]): string {
  if (scope.canViewAllUnits) {
    return "";
  }

  const clauses: string[] = ["w.requested_by = ?"];
  params.push(employeeId);

  if (scope.divisionIds.length > 0) {
    clauses.push(`req.division_id IN (${scope.divisionIds.map(() => "?").join(", ")})`);
    params.push(...scope.divisionIds);
  }

  if (scope.unitIds.length > 0) {
    clauses.push(`w.car_id IN (${scope.unitIds.map(() => "?").join(", ")})`);
    params.push(...scope.unitIds);
  }

  if (scope.canViewAssignedUnits) {
    clauses.push(
      `EXISTS (
        SELECT 1
        FROM car_project_assignment cpa_scope
        WHERE cpa_scope.car_id = w.car_id
          AND cpa_scope.ended_at IS NULL
          AND (
            cpa_scope.kp_id = ?
            OR cpa_scope.advisor_id = ?
            OR cpa_scope.kd_id = ?
          )
      )`,
    );
    params.push(employeeId, employeeId, employeeId);
  }

  if (scope.divisionIds.length > 0) {
    clauses.push(
      `EXISTS (
        SELECT 1
        FROM sm_jobdesc_countdown cd_scope
        WHERE cd_scope.car_id = w.car_id
          AND cd_scope.division_id IN (${scope.divisionIds.map(() => "?").join(", ")})
      )`,
    );
    params.push(...scope.divisionIds);
  }

  return `(${clauses.join(" OR ")})`;
}

function buildVendorSelectSql(purchaseDb: string, coreDb: string): string {
  return `
    SELECT
      w.id AS wovId,
      w.document_version AS documentVersion,
      w.submitted_by AS submittedBy,
      w.purchase_received_by AS receivedBy,
      w.request_division_id AS targetDivisionId,
      w.wov_number AS wovNumber,
      w.car_id AS carId,
      COALESCE(c.unit_name, w.car_name, w.car_id) AS unitName,
      COALESCE(c.customer_name, '-') AS customerName,
      w.core_id AS coreId,
      w.pr_id AS prId,
      COALESCE(w.division_name, d.name, '-') AS divisionName,
      w.requested_by AS requestedBy,
      COALESCE(w.requested_by_name, req.full_name, w.requested_by) AS requestedByName,
      w.acc_tracking AS accTracking,
      COALESCE(w.status, 'OPEN') AS status,
      w.vendor_id AS vendorId,
      w.vendor_name AS vendorName,
      w.pic_vendor AS picVendor,
      w.item_name AS itemName,
      w.quantity AS quantity,
      w.uom AS uom,
      w.goods_condition_out AS goodsConditionOut,
      w.goods_condition_in AS goodsConditionIn,
      DATE_FORMAT(w.date_out, '%Y-%m-%d') AS dateOut,
      DATE_FORMAT(w.target_date_return, '%Y-%m-%d') AS targetDateReturn,
      DATE_FORMAT(w.date_in, '%Y-%m-%d') AS dateIn,
      w.qc_status AS qcStatus,
      w.estimated_cost AS estimatedCost,
      w.actual_cost AS actualCost,
      w.remarks AS remarks,
      DATE_FORMAT(w.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
      DATE_FORMAT(w.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt,
      TIMESTAMPDIFF(DAY, w.created_at, CURRENT_TIMESTAMP) AS agingDays
    FROM ${qualifyTable(purchaseDb, "vnd_wo_vendor")} w
    LEFT JOIN ${qualifyTable(coreDb, "cars")} c ON c.id = w.car_id
    LEFT JOIN ${qualifyTable(coreDb, "sm_employee")} req ON req.employee_id = w.requested_by
    LEFT JOIN ${qualifyTable(coreDb, "sm_divisi")} d ON d.id = req.division_id
  `;
}

function buildSearchClauses(query: VendorGridQuery, params: unknown[]): string[] {
  const clauses: string[] = [];
  if (!query.search) {
    return clauses;
  }

  const value = `%${query.search}%`;
  clauses.push(
    `(
      w.wov_number LIKE ?
      OR COALESCE(c.unit_name, w.car_name, w.car_id, '') LIKE ?
      OR COALESCE(c.customer_name, '') LIKE ?
      OR COALESCE(w.division_name, d.name, '') LIKE ?
      OR COALESCE(w.vendor_name, '') LIKE ?
      OR COALESCE(w.item_name, '') LIKE ?
    )`,
  );
  params.push(value, value, value, value, value, value);
  return clauses;
}

function buildFilterClauses(query: VendorGridQuery, params: unknown[]): string[] {
  const clauses: string[] = [];
  for (const filter of query.filters) {
    if (filter.field === "status") {
      clauses.push("COALESCE(w.status, 'OPEN') = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "accTracking") {
      clauses.push("w.acc_tracking = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "divisionName") {
      clauses.push("COALESCE(w.division_name, d.name, '') = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "vendorName") {
      clauses.push("COALESCE(w.vendor_name, '') LIKE ?");
      params.push(`%${filter.value}%`);
    }
  }
  return clauses;
}

function buildViewModeClause(viewMode: VendorGridQuery["viewMode"]): string {
  if (viewMode === "active") {
    return `COALESCE(w.status, 'OPEN') NOT IN ('RECEIVED', 'REJECTED', 'CANCELLED')`;
  }

  if (viewMode === "received") {
    return `COALESCE(w.status, 'OPEN') = 'RECEIVED'`;
  }

  return "";
}

function buildOrderBy(sortBy: VendorGridQuery["sortBy"], direction: "asc" | "desc"): string {
  const columnMap: Record<string, string> = {
    createdAt: "w.created_at",
    updatedAt: "w.updated_at",
    wovNumber: "w.wov_number",
    unitName: "COALESCE(c.unit_name, w.car_name, w.car_id)",
    divisionName: "COALESCE(w.division_name, d.name, '')",
    accTracking: "w.acc_tracking",
    status: "COALESCE(w.status, 'OPEN')",
    vendorName: "w.vendor_name",
    targetDateReturn: "w.target_date_return",
    dateIn: "w.date_in",
    agingDays: "TIMESTAMPDIFF(DAY, w.created_at, CURRENT_TIMESTAMP)",
  };

  return `${columnMap[sortBy] ?? "w.created_at"} ${direction.toUpperCase()}, w.created_at DESC`;
}


export interface VendorRepository {
  list(params: VendorListParams): Promise<{ rows: VendorRecord[]; total: number; summary: VendorSummary }>;
  listReferences(params: ScopeParams): Promise<VendorGridReference>;
  contextReferences?(params:ScopeParams&{carId:string;masterPanelId?:number}):Promise<VendorContextReferences>;
  create(context: CreateVendorContext, input: CreateVendorRequest): Promise<VendorMutationResult>;
  update(wovId: string, input: CreateVendorRequest, context?: CreateVendorContext): Promise<VendorMutationResult>;
  findById(params: ScopeParams & { wovId: string }): Promise<{ ticket: VendorRecord; items?:VendorDetailItem[] } | null>;
  advanceApproval(wovId: string, notes: string | null): Promise<VendorMutationResult>;
  updateStatus(wovId: string, input: VendorStatusUpdateRequest): Promise<VendorMutationResult>;
  receive(wovId: string, input: ReceiveVendorRequest): Promise<VendorMutationResult>;
  cancel(wovId: string, reason: string, context?:RequestCancellationContext): Promise<VendorMutationResult>;
}

export class MySqlVendorRepository implements VendorRepository {
  constructor(
    private readonly poolFactory: (env?: ApiEnv) => Pick<Pool, "query" | "execute" | "getConnection"> = getMySqlPool,
    private readonly env: ApiEnv = getApiEnv(),
  ) {}

  async list(params: VendorListParams): Promise<{ rows: VendorRecord[]; total: number; summary: VendorSummary }> {
    const pool = this.poolFactory(this.env);
    const baseSql = buildVendorSelectSql(this.env.PURCHASE_DB_NAME, this.env.CORE_DB_NAME);
    const queryParams: unknown[] = [];
    const whereClauses = [
      ...buildSearchClauses(params.query, queryParams),
      ...buildFilterClauses(params.query, queryParams),
    ];
    const scopeClause = buildScopeWhereClause(params.scope, params.employeeId, queryParams);
    if (scopeClause) {
      whereClauses.push(scopeClause);
    }

    const viewModeClause = buildViewModeClause(params.query.viewMode);
    if (viewModeClause) {
      whereClauses.push(viewModeClause);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const offset = (params.query.page - 1) * params.query.limit;
    const [rowsResult, countResult, summaryResult] = await Promise.all([
      pool.query<VendorRow[]>(
        `
          ${baseSql}
          ${whereSql}
          ORDER BY ${buildOrderBy(params.query.sortBy, params.query.sortDirection)}
          LIMIT ? OFFSET ?
        `,
        [...queryParams, params.query.limit, offset],
      ),
      pool.query<CountRow[]>(
        `
          SELECT COUNT(*) AS total
          FROM (${baseSql} ${whereSql}) counted
        `,
        queryParams,
      ),
      pool.query<SummaryRow[]>(
        `
          SELECT
            SUM(CASE WHEN accTracking <> 'APPROVED' THEN 1 ELSE 0 END) AS pendingApproval,
            SUM(CASE WHEN status IN ('OPEN', 'SENT', 'PROSES_VENDOR', 'DONE_VENDOR', 'REWORK_VENDOR') THEN 1 ELSE 0 END) AS activeVendorCount,
            SUM(
              CASE
                WHEN targetDateReturn IS NOT NULL
                  AND targetDateReturn < CURDATE()
                  AND status NOT IN ('RECEIVED', 'REJECTED', 'CANCELLED')
                THEN 1 ELSE 0
              END
            ) AS overdueCount,
            SUM(CASE WHEN status = 'REWORK_VENDOR' THEN 1 ELSE 0 END) AS reworkCount
          FROM (${baseSql} ${whereSql}) summary_source
        `,
        queryParams,
      ),
    ]);

    const rows = rowsResult[0].map(mapVendorRow);
    const summaryRow = summaryResult[0][0];

    return {
      rows,
      total: Number(countResult[0][0]?.total ?? 0),
      summary: {
        pendingApproval: Number(summaryRow?.pendingApproval ?? 0),
        activeVendorCount: Number(summaryRow?.activeVendorCount ?? 0),
        overdueCount: Number(summaryRow?.overdueCount ?? 0),
        reworkCount: Number(summaryRow?.reworkCount ?? 0),
      },
    };
  }

  async listReferences(params: ScopeParams): Promise<VendorGridReference> {
    const pool = this.poolFactory(this.env);
    const unitsParams: unknown[] = [];
    let unitsWhereSql = "";

    if (!params.scope.canViewAllUnits) {
      const unitClauses: string[] = [];

      if (params.scope.canViewAssignedUnits) {
        unitClauses.push(
          `EXISTS (
            SELECT 1
            FROM car_project_assignment cpa
            WHERE cpa.car_id = c.id
              AND cpa.ended_at IS NULL
              AND (cpa.kp_id = ? OR cpa.advisor_id = ? OR cpa.kd_id = ?)
          )`,
        );
        unitsParams.push(params.employeeId, params.employeeId, params.employeeId);
      }

      if (params.scope.unitIds.length > 0) {
        unitClauses.push(`c.id IN (${params.scope.unitIds.map(() => "?").join(", ")})`);
        unitsParams.push(...params.scope.unitIds);
      }

      if (params.scope.divisionIds.length > 0) {
        unitClauses.push(
          `EXISTS (
            SELECT 1
            FROM sm_jobdesc_countdown cd
            WHERE cd.car_id = c.id
              AND cd.division_id IN (${params.scope.divisionIds.map(() => "?").join(", ")})
          )`,
        );
        unitsParams.push(...params.scope.divisionIds);
      }

      unitsWhereSql = unitClauses.length > 0 ? `WHERE ${unitClauses.join(" OR ")}` : "WHERE 1 = 0";
    }

    const [unitRows, divisionRows, vendorRows] = await Promise.all([
      pool.query<OptionRow[]>(
        `
          SELECT CAST(c.id AS CHAR) AS value, c.unit_name AS label
          FROM ${qualifyTable(this.env.CORE_DB_NAME, "cars")} c
          ${unitsWhereSql}
          ORDER BY c.unit_name ASC
          LIMIT 200
        `,
        unitsParams,
      ),
      pool.query<OptionRow[]>(
        `
          SELECT CAST(d.id AS CHAR) AS value, d.name AS label
          FROM ${qualifyTable(this.env.CORE_DB_NAME, "sm_divisi")} d
          ORDER BY d.name ASC
        `,
      ),
      pool.query<OptionRow[]>(
        `
          SELECT CAST(v.id AS CHAR) AS value, v.vendor_name AS label
          FROM ${qualifyTable(this.env.PURCHASE_DB_NAME, "pur_vendors")} v
          WHERE COALESCE(v.is_active, 1) = 1
          ORDER BY v.vendor_name ASC
        `,
      ),
    ]);

    return {
      units: unitRows[0]
        .filter((row) => row.value !== null && row.label)
        .map((row) => ({ value: String(row.value), label: String(row.label) })),
      divisions: divisionRows[0]
        .filter((row) => row.value !== null && row.label)
        .map((row) => ({ value: String(row.value), label: String(row.label) })),
      statuses: [
        "OPEN",
        "SENT",
        "PROSES_VENDOR",
        "DONE_VENDOR",
        "RECEIVED",
        "REWORK_VENDOR",
        "REJECTED",
        "CANCELLED",
      ].map((status) => ({ value: status, label: status })),
      approvalStages: [
        "PENDING_ADV",
        "PENDING_KP",
        "PENDING_PM",
        "APPROVED",
      ].map((status) => ({ value: status, label: status })),
      vendors: vendorRows[0]
        .filter((row) => row.value !== null && row.label)
        .map((row) => ({ value: String(row.value), label: String(row.label) })),
    };
  }

  async contextReferences(params:ScopeParams&{carId:string;masterPanelId?:number}):Promise<VendorContextReferences>{
    const connection=await this.poolFactory(this.env).getConnection();
    try{
      await validateRequestScope(connection,this.env,{actorId:params.employeeId,scope:params.scope},params.carId);
      await validateRequestParents(connection,this.env,params);
      const core=(name:string)=>qualifyTable(this.env.CORE_DB_NAME,name);
      const [panels]=await connection.query<RowDataPacket[]>(`SELECT id,COALESCE(NULLIF(name_part,''),panel_name) label FROM ${core("master_panels")} WHERE car_id=? ORDER BY id`,[params.carId]);
      const [jobs]=await connection.query<RowDataPacket[]>(`SELECT cd.id,cd.panel_id,COALESCE(NULLIF(jt.job_name,''),NULLIF(cd.work_description,''),cd.id) label FROM ${core("sm_jobdesc_countdown")} cd LEFT JOIN ${core("master_job_types")} jt ON jt.id=cd.job_type_id WHERE cd.car_id=?${params.masterPanelId===undefined?"":" AND cd.panel_id=?"} ORDER BY cd.id`,params.masterPanelId===undefined?[params.carId]:[params.carId,params.masterPanelId]);
      return {panels:panels.map(row=>({value:String(row.id),label:String(row.label??row.id)})),countdowns:jobs.map(row=>({value:String(row.id),label:String(row.label??row.id),masterPanelId:row.panel_id==null?null:Number(row.panel_id)}))};
    }finally{connection.release();}
  }

  private requestItems(input: CreateVendorRequest):CreateVendorRequest["items"] {
    const items=input.items.length?input.items:[{itemName:input.itemName??"",quantity:input.quantity,uom:input.uom,goodsConditionOut:input.goodsConditionOut,estimatedCost:input.estimatedCost}];
    if(items.some(item=>!item.itemName||!item.quantity||!item.uom))throw new Error("WOV_ITEM_QUANTITY_UOM_REQUIRED");
    return items;
  }
  private async itemContext(connection:PoolConnection,input:CreateVendorRequest,item:CreateVendorRequest["items"][number],stored?:RowDataPacket){
    const masterPanelId=item.masterPanelId===undefined?(stored?.master_panel_id??input.masterPanelId??null):(item.masterPanelId??input.masterPanelId??null);
    const countdownId=item.countdownId===undefined?(stored?.countdown_id??input.coreId??null):(item.countdownId??input.coreId??null);
    await validateRequestParents(connection,this.env,{carId:input.carId,masterPanelId});
    if(countdownId){
      const [rows]=await connection.query<RowDataPacket[]>(`SELECT id,panel_id FROM ${qualifyTable(this.env.CORE_DB_NAME,"sm_jobdesc_countdown")} WHERE id=? AND car_id=? FOR SHARE`,[countdownId,input.carId]);
      if(!rows[0]||(masterPanelId!==null&&rows[0].panel_id!==null&&Number(rows[0].panel_id)!==masterPanelId))throw new Error("WOV_COUNTDOWN_PARENT_MISMATCH");
    }
    return {masterPanelId,countdownId};
  }
  async create(context: CreateVendorContext,input: CreateVendorRequest):Promise<VendorMutationResult>{
    const {operationKey,businessEventKey,...request}=input;
    if(!operationKey||!businessEventKey)throw new Error("REQUEST_OPERATION_IDENTITY_REQUIRED");
    return runBusinessTransaction(this.poolFactory(this.env),this.env,{operationKey,businessEventKey,operationType:"wov.create",actorId:context.actorId,request},async connection=>{
      await validateRequestScope(connection,this.env,context,input.carId);
      const requestDivisionId=await resolveRequestDivision(connection,this.env,context.actorId,input.targetDivisionId,context.scope);
      await validateRequestParents(connection,this.env,input);
      const items=this.requestItems(input),first=items[0],id=randomUUID();
      const number=await nextRequestNumber(connection,this.env,"WOV","WOV");
      await connection.execute(`INSERT INTO ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor")} (id,wov_number,car_id,master_panel_id,core_id,pr_id,requested_by,requested_by_name,division_name,acc_tracking,status,vendor_id,vendor_name,pic_vendor,item_name,quantity,uom,goods_condition_out,date_out,target_date_return,estimated_cost,remarks,document_version) VALUES (?,?,?,?,?,?,?,?,?,'PENDING_ADV','OPEN',?,?,?,?,?,?,?,NULL,?,?,?,1)`,[id,number,input.carId,input.masterPanelId??null,input.coreId,input.prId,context.actorId,context.actorName,context.divisionName,input.vendorId,input.vendorName??"",input.picVendor,first.itemName,compatibilityDecimal(first.quantity!),first.uom,first.goodsConditionOut,input.targetDateReturn,first.estimatedCost===null?null:compatibilityDecimal(first.estimatedCost),input.remarks]);
      await connection.execute(`UPDATE ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor")} SET request_division_id=? WHERE id=?`,[requestDivisionId,id]);
      for(const item of items){
        await lockActiveBaseUom(connection,this.env.WAREHOUSE_DB_NAME,item.uom);
        await validateMasterItem(connection,this.env.WAREHOUSE_DB_NAME,item.masterItemId,item.uom);
        const parent=await this.itemContext(connection,input,item);
        await connection.execute(`INSERT INTO ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor_items")} (id,wov_id,item_id,item_name,qty,uom,master_panel_id,countdown_id,goods_condition_out,estimated_cost,document_version) VALUES (?,?,?,?,?,?,?,?,?,?,1)`,[randomUUID(),id,item.masterItemId??null,item.itemName,compatibilityDecimal(item.quantity!),item.uom,parent.masterPanelId,parent.countdownId,item.goodsConditionOut,item.estimatedCost===null?null:compatibilityDecimal(item.estimatedCost)]);
      }
      return {wovId:id,accTracking:"PENDING_ADV",status:"OPEN"};
    });
  }
  async update(wovId:string,input:CreateVendorRequest,context?:CreateVendorContext):Promise<VendorMutationResult>{
    const {operationKey,businessEventKey,...document}=input;
    if(!context||!operationKey||!businessEventKey)throw new Error("REQUEST_OPERATION_IDENTITY_REQUIRED");
    if(input.expectedVersion===undefined)throw new Error("DOCUMENT_VERSION_REQUIRED");
    return runBusinessTransaction(this.poolFactory(this.env),this.env,{operationKey,businessEventKey,operationType:"wov.update",actorId:context.actorId,request:{wovId,...document}},async connection=>{
      const [headers]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor")} WHERE id=? FOR UPDATE`,[wovId]);const header=headers[0];if(!header)throw new Error("VENDOR_WO_NOT_FOUND");
      const inheritedInput={...input,masterPanelId:input.masterPanelId??header.master_panel_id??null,coreId:input.coreId??header.core_id??null};
      if(header.requested_by!==context.actorId)throw new Error("REQUEST_MAKER_FORBIDDEN");
      await validateRequestScope(connection,this.env,context,input.carId);
      const requestDivisionId=await resolveRequestDivision(connection,this.env,context.actorId,input.targetDivisionId,context.scope);
      if(header.status!=="OPEN")throw new Error("REQUEST_ALREADY_PROCESSED");
      if(input.expectedVersion!==undefined&&input.expectedVersion!==Number(header.document_version))throw new Error("DOCUMENT_VERSION_CONFLICT");
      const [assigned]=await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor_assignments")} WHERE wov_id=? LIMIT 1`,[wovId]);if(assigned.length)throw new Error("REQUEST_ALREADY_ASSIGNED");
      await validateRequestParents(connection,this.env,inheritedInput);
      const items=this.requestItems(input),first=items[0];
      const [existing]=await connection.query<RowDataPacket[]>(`SELECT id,master_panel_id,countdown_id,goods_condition_out,estimated_cost FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor_items")} WHERE wov_id=? ORDER BY id FOR UPDATE`,[wovId]);
      if(items.some(item=>!("detailId" in item)||!item.detailId)&&existing.length!==items.length)throw new Error("STABLE_DETAIL_IDS_REQUIRED");
      const used=new Set<string>();
      let firstCondition:string|null=null,firstCost:string|null=null;
      for(const [index,item] of items.entries()){
        const id=("detailId" in item?item.detailId:null)??String(existing[index]?.id??randomUUID());
        if(used.has(id)||("detailId" in item&&item.detailId&&!existing.some(row=>row.id===id)))throw new Error("REQUEST_DETAIL_ID_MISMATCH");used.add(id);
        await lockActiveBaseUom(connection,this.env.WAREHOUSE_DB_NAME,item.uom);
        await validateMasterItem(connection,this.env.WAREHOUSE_DB_NAME,"masterItemId" in item?item.masterItemId:null,item.uom);
        const stored=existing.find(row=>row.id===id);
        const parent=await this.itemContext(connection,inheritedInput,item,stored);
        const condition=item.goodsConditionOut??stored?.goods_condition_out??null,cost=item.estimatedCost===null?(stored?.estimated_cost??null):compatibilityDecimal(item.estimatedCost);
        if(index===0){firstCondition=condition;firstCost=cost;}
        await connection.execute(`INSERT INTO ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor_items")} (id,wov_id,item_id,item_name,qty,uom,master_panel_id,countdown_id,goods_condition_out,estimated_cost,document_version) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE item_id=VALUES(item_id),item_name=VALUES(item_name),qty=VALUES(qty),uom=VALUES(uom),master_panel_id=VALUES(master_panel_id),countdown_id=VALUES(countdown_id),goods_condition_out=VALUES(goods_condition_out),estimated_cost=VALUES(estimated_cost),document_version=VALUES(document_version)`,[id,wovId,item.masterItemId??null,item.itemName,compatibilityDecimal(item.quantity!),item.uom,parent.masterPanelId,parent.countdownId,condition,cost,Number(header.document_version)+1]);
      }
      for(const row of existing)if(!used.has(String(row.id)))await connection.execute(`DELETE FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor_items")} WHERE id=? AND wov_id=?`,[row.id,wovId]);
      await connection.execute(`UPDATE ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor")} SET car_id=?,master_panel_id=?,core_id=?,pr_id=?,vendor_id=?,vendor_name=?,pic_vendor=?,item_name=?,quantity=?,uom=?,goods_condition_out=?,target_date_return=?,estimated_cost=?,remarks=?,request_division_id=?,submitted_by=NULL,submitted_at=NULL,purchase_received_by=NULL,purchase_received_at=NULL,purchase_received_version=NULL,document_version=document_version+1,acc_tracking='PENDING_ADV' WHERE id=?`,[input.carId,inheritedInput.masterPanelId,inheritedInput.coreId,input.prId,input.vendorId,input.vendorName??"",input.picVendor,first.itemName,compatibilityDecimal(first.quantity!),first.uom,firstCondition??header.goods_condition_out,input.targetDateReturn,firstCost??header.estimated_cost,input.remarks,requestDivisionId,wovId]);
      return {wovId,accTracking:"PENDING_ADV",status:"OPEN"};
    });
  }

  async findById(params: ScopeParams & { wovId: string }): Promise<{ ticket: VendorRecord; items?:VendorDetailItem[] } | null> {
    const pool = this.poolFactory(this.env);
    const queryParams: unknown[] = [params.wovId];
    const whereClauses = ["w.id = ?"];
    const scopeClause = buildScopeWhereClause(params.scope, params.employeeId, queryParams);
    if (scopeClause) {
      whereClauses.push(scopeClause);
    }

    const [rows] = await pool.query<VendorRow[]>(
      `
        ${buildVendorSelectSql(this.env.PURCHASE_DB_NAME, this.env.CORE_DB_NAME)}
        WHERE ${whereClauses.join(" AND ")}
        LIMIT 1
      `,
      queryParams,
    );

    const row = rows[0];
    if (!row) {
      return null;
    }

    const [items]=await pool.query<RowDataPacket[]>(`SELECT i.id,i.item_id,i.item_name,i.qty,i.uom,i.goods_condition_out,i.estimated_cost,COALESCE(i.master_panel_id,h.master_panel_id) master_panel_id,COALESCE(i.countdown_id,h.core_id) countdown_id,COALESCE(mp.name_part,mp.panel_name) panel_name,COALESCE(NULLIF(jt.job_name,''),NULLIF(cd.work_description,''),cd.id) countdown_job_name FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor_items")} i JOIN ${qualifyTable(this.env.PURCHASE_DB_NAME,"vnd_wo_vendor")} h ON h.id=i.wov_id LEFT JOIN ${qualifyTable(this.env.CORE_DB_NAME,"master_panels")} mp ON mp.id=COALESCE(i.master_panel_id,h.master_panel_id) LEFT JOIN ${qualifyTable(this.env.CORE_DB_NAME,"sm_jobdesc_countdown")} cd ON cd.id=COALESCE(i.countdown_id,h.core_id) LEFT JOIN ${qualifyTable(this.env.CORE_DB_NAME,"master_job_types")} jt ON jt.id=cd.job_type_id WHERE i.wov_id=? ORDER BY i.id`,[params.wovId]);
    return {
      ticket: mapVendorRow(row),
      items:items.map(item=>({detailId:String(item.id),masterItemId:item.item_id==null?null:String(item.item_id),itemName:String(item.item_name),quantity:Number(item.qty),uom:String(item.uom),masterPanelId:item.master_panel_id==null?null:Number(item.master_panel_id),countdownId:item.countdown_id==null?null:String(item.countdown_id),panelName:item.panel_name==null?null:String(item.panel_name),countdownJobName:item.countdown_job_name==null?null:String(item.countdown_job_name),goodsConditionOut:item.goods_condition_out==null?null:String(item.goods_condition_out),estimatedCost:item.estimated_cost==null?null:String(item.estimated_cost)})),
    };
  }

  async advanceApproval(wovId: string, notes: string | null): Promise<VendorMutationResult> {
    throw new Error("CANONICAL_APPROVAL_PROTOCOL_REQUIRED");
  }

  async updateStatus(wovId: string, input: VendorStatusUpdateRequest): Promise<VendorMutationResult> {
    throw new Error("CANONICAL_PURCHASE_COMMAND_REQUIRED");
  }

  async receive(wovId: string, input: ReceiveVendorRequest): Promise<VendorMutationResult> {
    throw new Error("CANONICAL_PURCHASE_COMMAND_REQUIRED");
  }

  async cancel(wovId: string, reason: string, context?:RequestCancellationContext): Promise<VendorMutationResult> {
    const result=await cancelProcurementRequest(this.poolFactory(this.env),this.env,"WOV",wovId,reason,context);
    return{wovId,status:result.status,accTracking:normalizeVendorApprovalStage(result.accTracking)};
  }
}
