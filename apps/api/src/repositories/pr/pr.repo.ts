import { compatibilityDecimal,resolveRequestDivision,validateRequestParents,validateMasterItem,nextRequestNumber,validateRequestScope } from "@/services/purchase/request-validation";
import { randomUUID } from "node:crypto";
import { runBusinessTransaction } from "@/services/transactions/business-transaction";
import {parseQuantity} from "@/services/transactions/decimal";
import {cancelProcurementRequest,type RequestCancellationContext} from "@/services/purchase/request-cancellation";
import type { AuthScope } from "@smsystem/contracts/auth";
import type {
  CreatePrRequest,
  OrderPrRequest,
  PrGridQuery,
  PrGridReference,
  PrItemRecord,
  PrMutationResult,
  PrRecord,
  PrSummary,
  ReceivePrRequest,
} from "@smsystem/contracts/pr";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { getMySqlPool } from "@/db/mysql";
import {prProgressSource,prProcessingStatusSql} from "@/repositories/purchase/pr-progress";
import { PurchaseError } from "@/services/purchase/purchase-policy";

interface ScopeParams {
  employeeId: string;
  scope: AuthScope;
}

interface PrListParams extends ScopeParams {
  query: PrGridQuery;
}

interface CountRow extends RowDataPacket {
  total: number;
}

interface SummaryRow extends RowDataPacket {
  pendingApproval: number | null;
  huntingCount: number | null;
  orderedCount: number | null;
  criticalCount: number | null;
}

interface OptionRow extends RowDataPacket {
  value: string | number | null;
  label: string | null;
}

interface PrHeaderRow extends RowDataPacket {
  prId: string;
  documentVersion: number;
  submittedBy: string | null;
  receivedBy: string | null;
  targetDivisionId: number | null;
  prNumber: string;
  carId: string | null;
  unitName: string | null;
  customerName: string | null;
  divisionName: string | null;
  requestedBy: string;
  requestedByName: string | null;
  accTracking: string;
  status: string | null;
  targetDate: string | null;
  priority: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string | null;
  totalItems: number | null;
  totalQty: number | null;
  totalEstimatedPrice: number | null;
  totalActualPrice: number | null;
  vendorSummary: string | null;
  latestArrivalDate: string | null;
  agingDays: number | null;
}

interface PrItemRow extends RowDataPacket {
  itemId: string;
  masterItemId: string | null;
  panelId: number | null;
  panelName: string | null;
  countdownId: string | null;
  sourceTransactionItemId: string | null;
  sourceRequestId: string | null;
  sourceRequestNumber: string | null;
  prId: string;
  itemName: string;
  description: string | null;
  originType: "LOKAL" | "LN" | null;
  intent?:"PURCHASE"|"HUNTING"|"PRICE_CHECK";
  qty: number | null;
  uom: string | null;
  estimatedPrice: number | null;
  actualPrice: number | null;
  vendorId: string | null;
  vendorName: string | null;
  photoUrl: string | null;
  status: PrItemRecord["status"];
  huntingNotes: string | null;
  arrivalDate: string | null;
}

interface CreatePrContext {
  actorId: string;
  actorName: string;
  divisionName: string;
  scope?: AuthScope;
}

function toNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function derivePrPrefix(divisionName: string): string {
  const cleaned = divisionName.replace(/[^A-Za-z0-9 ]+/gu, " ").trim().toUpperCase();
  if (!cleaned) {
    return "PR";
  }

  const words = cleaned.split(/\s+/u).filter(Boolean);
  const initial =
    words.length <= 1 ? words[0]?.slice(0, 2) ?? "PR" : `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`;
  return `PR${initial}`.slice(0, 6);
}

function normalizePrApprovalStage(value: unknown): PrRecord["accTracking"] {
  const stage = String(value ?? "").trim().toUpperCase();
  if (
    stage === "PENDING_ADV" ||
    stage === "PENDING_KP" ||
    stage === "PENDING_MP" ||
    stage === "PENDING_PUR" ||
    stage === "APPROVED"
  ) {
    return stage;
  }

  if (stage === "1" || stage === "TRUE") {
    return "APPROVED";
  }

  return "PENDING_ADV";
}

function computePrRisk(params: {
  accTracking: string;
  status: string;
  agingDays: number;
  totalItems: number;
  latestArrivalDate: string | null;
}): { riskScore: number; isCritical: boolean } {
  let score = Math.min(40, Math.max(0, params.agingDays * 8));

  if (params.accTracking !== "APPROVED") {
    score += 20;
  }

  if (params.status === "HUNTING") {
    score += 25;
  } else if (params.status === "ORDERED") {
    score += 15;
  } else if (params.status === "OPEN") {
    score += 10;
  }

  if (!params.latestArrivalDate && ["HUNTING", "ORDERED"].includes(params.status)) {
    score += 10;
  }

  if (params.totalItems >= 5) {
    score += 5;
  }

  const riskScore = Math.min(100, score);
  const isCritical =
    ["OPEN", "HUNTING", "ORDERED"].includes(params.status) &&
    (params.agingDays >= 3 || riskScore >= 70);

  return {
    riskScore,
    isCritical,
  };
}

function mapPrHeaderRow(row: PrHeaderRow): PrRecord {
  const agingDays = Math.max(0, Number(row.agingDays ?? 0));
  const accTracking = normalizePrApprovalStage(row.accTracking);
  const risk = computePrRisk({
    accTracking,
    status: row.processingStatus==="CLOSED"?"ARRIVED":row.status ?? "OPEN",
    agingDays,
    totalItems: Number(row.totalItems ?? 0),
    latestArrivalDate: row.latestArrivalDate,
  });

  return {
    prId: row.prId,
    documentVersion: Number(row.documentVersion ?? 1),
    submittedBy: row.submittedBy == null ? null : String(row.submittedBy),
    receivedBy: row.receivedBy == null ? null : String(row.receivedBy),
    targetDivisionId: row.targetDivisionId == null ? null : Number(row.targetDivisionId),
    prNumber: row.prNumber,
    carId: row.carId,
    unitName: row.unitName ?? row.carId ?? "-",
    customerName: row.customerName ?? "-",
    divisionName: row.divisionName ?? "-",
    requestedBy: row.requestedBy,
    requestedByName: row.requestedByName ?? row.requestedBy,
    accTracking,
    status: (row.status ?? "OPEN") as PrRecord["status"],
    processingStatus:row.processingStatus as PrRecord["processingStatus"],
    targetDate: row.targetDate,
    priority: row.priority,
    notes: row.notes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    totalItems: Number(row.totalItems ?? 0),
    totalQty: toNumber(row.totalQty),
    totalEstimatedPrice: toNumber(row.totalEstimatedPrice),
    totalActualPrice: toNumber(row.totalActualPrice),
    vendorSummary: row.vendorSummary?.trim() || "-",
    latestArrivalDate: row.latestArrivalDate,
    agingDays,
    riskScore: risk.riskScore,
    isCritical: risk.isCritical,
  };
}

function mapPrItemRow(row: PrItemRow): PrItemRecord {
  return {
    itemId: row.itemId,
    masterItemId: row.masterItemId ?? null,
    panelId: row.panelId == null ? null : Number(row.panelId),
    panelName: row.panelName ?? null,
    countdownId: row.countdownId ?? null,
    sourceTransactionItemId: row.sourceTransactionItemId ?? null,
    sourceRequestId: row.sourceRequestId ?? null,
    sourceRequestNumber: row.sourceRequestNumber ?? null,
    prId: row.prId,
    itemName: row.itemName,
    description: row.description,
    originType: row.originType,
    intent:row.intent,
    qty: toNumber(row.qty),
    originalQuantity:row.originalQuantity,
    cancelledQuantity:row.cancelledQuantity,
    effectiveQuantity:row.effectiveQuantity,
    receivedQuantity:row.receivedQuantity,
    processingResult:row.processingResult,
    completedAt:row.completedAt,
    processingVersion:row.processingVersion==null?undefined:Number(row.processingVersion),
    processingStatus:row.completedAt?"COMPLETED":row.status??"HUNTING",
    uom: row.uom ?? "-",
    estimatedPrice: row.estimatedPrice === null ? null : Number(row.estimatedPrice),
    actualPrice: row.actualPrice === null ? null : Number(row.actualPrice),
    vendorId: row.vendorId,
    vendorName: row.vendorName,
    photoUrl: row.photoUrl,
    status: row.status,
    huntingNotes: row.huntingNotes,
    arrivalDate: row.arrivalDate,
  };
}

function buildScopeWhereClause(
  scope: AuthScope,
  employeeId: string,
  params: unknown[],
  coreCarsTable: string,
): string {
  if (scope.canViewAllUnits) {
    return "";
  }

  const clauses: string[] = ["h.requested_by = ?"];
  params.push(employeeId);

  if (scope.divisionIds.length > 0) {
    clauses.push(`req.division_id IN (${scope.divisionIds.map(() => "?").join(", ")})`);
    params.push(...scope.divisionIds);
  }

  if (scope.unitIds.length > 0) {
    clauses.push(`h.car_id IN (${scope.unitIds.map(() => "?").join(", ")})`);
    params.push(...scope.unitIds);
  }

  if (scope.canViewAssignedUnits) {
    clauses.push(
      `EXISTS (
        SELECT 1
        FROM car_project_assignment cpa_scope
        WHERE cpa_scope.car_id = h.car_id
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
        WHERE cd_scope.car_id = h.car_id
          AND cd_scope.division_id IN (${scope.divisionIds.map(() => "?").join(", ")})
      )`,
    );
    params.push(...scope.divisionIds);
  }

  if (clauses.length === 0) {
    return "1 = 0";
  }

  return `(${clauses.join(" OR ")})`;
}

function buildPrHeaderSelectSql(purchaseDb: string, coreDb: string): string {
  const headerTable = qualifyTable(purchaseDb, "pur_pr_header");
  const itemsTable = qualifyTable(purchaseDb, "pur_pr_items");
  const carsTable = qualifyTable(coreDb, "cars");
  const employeeTable = qualifyTable(coreDb, "sm_employee");
  const divisionTable = qualifyTable(coreDb, "sm_divisi");

  return `
    SELECT
      h.id AS prId,
      h.document_version AS documentVersion,
      h.submitted_by AS submittedBy,
      h.purchase_received_by AS receivedBy,
      h.request_division_id AS targetDivisionId,
      h.pr_number AS prNumber,
      h.car_id AS carId,
      COALESCE(c.unit_name, h.car_name, h.car_id) AS unitName,
      COALESCE(c.customer_name, '-') AS customerName,
      COALESCE(h.division_name, d.name, '-') AS divisionName,
      h.requested_by AS requestedBy,
      COALESCE(h.requested_by_name, req.full_name, h.requested_by) AS requestedByName,
      h.acc_tracking AS accTracking,
      COALESCE(h.status, 'OPEN') AS status,
      ${prProcessingStatusSql} AS processingStatus,
      DATE_FORMAT(h.target_date, '%Y-%m-%d') AS targetDate,
      h.priority AS priority,
      h.notes AS notes,
      DATE_FORMAT(h.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
      DATE_FORMAT(h.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt,
      COALESCE(items.totalItems, 0) AS totalItems,
      COALESCE(items.totalQty, 0) AS totalQty,
      COALESCE(items.totalEstimatedPrice, 0) AS totalEstimatedPrice,
      COALESCE(items.totalActualPrice, 0) AS totalActualPrice,
      COALESCE(items.vendorSummary, '-') AS vendorSummary,
      DATE_FORMAT(items.latestArrivalDate, '%Y-%m-%d') AS latestArrivalDate,
      TIMESTAMPDIFF(DAY, h.created_at, CURRENT_TIMESTAMP) AS agingDays
    FROM ${headerTable} h
    LEFT JOIN ${carsTable} c ON c.id = h.car_id
    LEFT JOIN ${employeeTable} req ON req.employee_id = h.requested_by
    LEFT JOIN ${divisionTable} d ON d.id = req.division_id
    LEFT JOIN (${prProgressSource(purchaseDb)}) progress ON progress.pr_id=h.id
    LEFT JOIN (
      SELECT
        i.pr_id,
        COUNT(*) AS totalItems,
        SUM(COALESCE(i.qty, 0)) AS totalQty,
        SUM(COALESCE(i.estimated_price, 0)) AS totalEstimatedPrice,
        SUM(COALESCE(i.actual_price, 0)) AS totalActualPrice,
        GROUP_CONCAT(DISTINCT NULLIF(TRIM(i.vendor_name), '') ORDER BY i.vendor_name SEPARATOR ', ') AS vendorSummary,
        MAX(i.arrival_date) AS latestArrivalDate
      FROM ${itemsTable} i
      GROUP BY i.pr_id
    ) items ON items.pr_id = h.id
  `;
}

function buildSearchClauses(query: PrGridQuery, params: unknown[]): string[] {
  const clauses: string[] = [];
  if (!query.search) {
    return clauses;
  }

  const value = `%${query.search}%`;
  clauses.push(
    `(
      h.pr_number LIKE ?
      OR COALESCE(c.unit_name, h.car_name, h.car_id, '') LIKE ?
      OR COALESCE(c.customer_name, '') LIKE ?
      OR COALESCE(h.division_name, d.name, '') LIKE ?
      OR COALESCE(h.requested_by_name, h.requested_by, '') LIKE ?
      OR EXISTS (
        SELECT 1
        FROM ${qualifyTable(getApiEnv().PURCHASE_DB_NAME, "pur_pr_items")} i_search
        WHERE i_search.pr_id = h.id
          AND (
            i_search.item_name LIKE ?
            OR COALESCE(i_search.vendor_name, '') LIKE ?
          )
      )
    )`,
  );
  params.push(value, value, value, value, value, value, value);
  return clauses;
}

function buildFilterClauses(query: PrGridQuery, params: unknown[]): string[] {
  const clauses: string[] = [];
  for (const filter of query.filters) {
    if (filter.field === "status") {
      clauses.push("COALESCE(h.status, 'OPEN') = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "accTracking") {
      clauses.push("h.acc_tracking = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "divisionName") {
      clauses.push("COALESCE(h.division_name, d.name, '') = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "vendorSummary") {
      clauses.push("COALESCE(items.vendorSummary, '') LIKE ?");
      params.push(`%${filter.value}%`);
    }
  }
  return clauses;
}

function buildViewModeClause(viewMode: PrGridQuery["viewMode"]): string {
  if (viewMode === "active") {
    return `(${prProcessingStatusSql}) NOT IN ('CLOSED', 'REJECTED', 'CANCELLED')`;
  }

  if (viewMode === "closed") {
    return `(${prProcessingStatusSql}) IN ('CLOSED', 'REJECTED', 'CANCELLED')`;
  }

  return "";
}

function buildOrderBy(sortBy: PrGridQuery["sortBy"], direction: "asc" | "desc"): string {
  const columnMap: Record<string, string> = {
    createdAt: "h.created_at",
    updatedAt: "h.updated_at",
    prNumber: "h.pr_number",
    unitName: "COALESCE(c.unit_name, h.car_name, h.car_id)",
    divisionName: "COALESCE(h.division_name, d.name, '')",
    accTracking: "h.acc_tracking",
    status: "COALESCE(h.status, 'OPEN')",
    totalItems: "COALESCE(items.totalItems, 0)",
    totalQty: "COALESCE(items.totalQty, 0)",
    totalEstimatedPrice: "COALESCE(items.totalEstimatedPrice, 0)",
    totalActualPrice: "COALESCE(items.totalActualPrice, 0)",
    latestArrivalDate: "items.latestArrivalDate",
    agingDays: "TIMESTAMPDIFF(DAY, h.created_at, CURRENT_TIMESTAMP)",
  };

  return `${columnMap[sortBy] ?? "h.created_at"} ${direction.toUpperCase()}, h.created_at DESC`;
}


async function assertUnitMasterPanel(
  connection: PoolConnection,
  coreDb: string,
  carId: string,
  panelId: number,
): Promise<number> {
  const [panelRows] = await connection.query<RowDataPacket[]>(
    `
      SELECT id
      FROM ${qualifyTable(coreDb, "master_panels")}
      WHERE id = ? AND car_id = ?
      LIMIT 1
      FOR SHARE
    `,
    [panelId, carId],
  );
  if (panelRows.length === 0) {
    throw new Error("UNIT_PANEL_NOT_FOUND");
  }

  return Number(panelRows[0]?.id);
}

async function assertPrCountdown(connection:PoolConnection,coreDb:string,carId:string,countdownId:string,panelId:number|null):Promise<void>{
  const [rows]=await connection.query<RowDataPacket[]>(`SELECT id,panel_id FROM ${qualifyTable(coreDb,"sm_jobdesc_countdown")} WHERE id=? AND car_id=? FOR SHARE`,[countdownId,carId]);
  if(!rows[0]||(panelId!==null&&rows[0].panel_id!==null&&Number(rows[0].panel_id)!==panelId))throw new Error("PR_COUNTDOWN_PARENT_MISMATCH");
}

async function resolvePrWarehouseSources(connection:PoolConnection,env:Pick<ApiEnv,"WAREHOUSE_DB_NAME">,
  carId:string,divisionId:number,items:CreatePrRequest["items"],headerPanelId:number|null):Promise<CreatePrRequest["items"]>{
  const ids=[...new Set(items.map(item=>item.sourceTransactionItemId).filter((id):id is string=>Boolean(id)))].sort();
  if(!ids.length)return items;
  const [sources]=await connection.query<RowDataPacket[]>(`SELECT i.id,i.item_id,i.master_panel_id,i.countdown_id,i.purpose,
    CAST(i.revised_qty-i.fulfilled_qty-i.baseline_fulfilled_qty AS CHAR) outstanding_qty,
    t.id request_id,t.car_id,t.division_id,t.requester_id,t.employee_id,t.document_status
    FROM ${qualifyTable(env.WAREHOUSE_DB_NAME,"wh_transaction_items")} i
    JOIN ${qualifyTable(env.WAREHOUSE_DB_NAME,"wh_transactions")} t ON t.id=i.transaction_id
    WHERE i.id IN (${ids.map(()=>"?").join(",")}) ORDER BY t.id,i.id FOR SHARE`,ids);
  return items.map(item=>{
    if(!item.sourceTransactionItemId)return item;
    const source=sources.find(row=>row.id===item.sourceTransactionItemId);
    if(!source)throw new PurchaseError("PR_WAREHOUSE_SOURCE_NOT_FOUND",404);
    if(source.car_id!==carId||Number(source.division_id)!==divisionId||!String(source.requester_id??source.employee_id??"").trim())throw new PurchaseError("PR_WAREHOUSE_SOURCE_SCOPE_MISMATCH",403);
    if(["CANCELLED","REJECTED","CLOSED"].includes(String(source.document_status))||source.purpose==="STORE"||parseQuantity(String(source.outstanding_qty))<=0n)throw new PurchaseError("PR_WAREHOUSE_SOURCE_CLOSED");
    if(item.masterItemId!=null&&item.masterItemId!==source.item_id)throw new PurchaseError("PR_WAREHOUSE_SOURCE_ITEM_MISMATCH");
    const panelId=item.panelId??headerPanelId??(source.master_panel_id==null?null:Number(source.master_panel_id));
    const countdownId=item.countdownId??source.countdown_id??null;
    if(source.master_panel_id!=null&&Number(source.master_panel_id)!==panelId||source.countdown_id!=null&&source.countdown_id!==countdownId)throw new PurchaseError("PR_WAREHOUSE_SOURCE_PARENT_MISMATCH");
    return {...item,masterItemId:String(source.item_id),panelId,countdownId};
  });
}

export interface PrRepository {
  list(params: PrListParams): Promise<{ rows: PrRecord[]; total: number; summary: PrSummary }>;
  listCritical(params: ScopeParams): Promise<PrRecord[]>;
  listReferences(params: ScopeParams): Promise<PrGridReference>;
  create(context: CreatePrContext, input: CreatePrRequest): Promise<PrMutationResult>;
  update(prId: string, input: CreatePrRequest, context?: CreatePrContext): Promise<PrMutationResult>;
  findById(
    params: ScopeParams & { prId: string },
  ): Promise<{ header: PrRecord; items: PrItemRecord[] } | null>;
  advanceApproval(prId: string, notes: string | null): Promise<PrMutationResult>;
  markOrdered(prId: string, input: OrderPrRequest): Promise<PrMutationResult>;
  markReceived(prId: string, input: ReceivePrRequest): Promise<PrMutationResult>;
  cancel(prId: string, reason: string, context?:RequestCancellationContext): Promise<PrMutationResult>;
}

async function lockPrMasterItems(connection:PoolConnection,warehouseDb:string,items:CreatePrRequest["items"]){
  for(const item of [...items].sort((a,b)=>(a.masterItemId??"").localeCompare(b.masterItemId??""))){
    await validateMasterItem(connection,warehouseDb,item.masterItemId,item.uom);
  }
}

export class MySqlPrRepository implements PrRepository {
  constructor(
    private readonly poolFactory: (env?: ApiEnv) => Pick<Pool, "query" | "execute" | "getConnection"> = getMySqlPool,
    private readonly env: ApiEnv = getApiEnv(),
  ) {}

  async list(params: PrListParams): Promise<{ rows: PrRecord[]; total: number; summary: PrSummary }> {
    const pool = this.poolFactory(this.env);
    const baseSql = buildPrHeaderSelectSql(this.env.PURCHASE_DB_NAME, this.env.CORE_DB_NAME);
    const coreCarsTable = qualifyTable(this.env.CORE_DB_NAME, "cars");
    const queryParams: unknown[] = [];
    const whereClauses = [
      ...buildSearchClauses(params.query, queryParams),
      ...buildFilterClauses(params.query, queryParams),
    ];
    const scopeClause = buildScopeWhereClause(
      params.scope,
      params.employeeId,
      queryParams,
      coreCarsTable,
    );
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
      pool.query<PrHeaderRow[]>(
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
            SUM(CASE WHEN status = 'HUNTING' AND processingStatus<>'CLOSED' THEN 1 ELSE 0 END) AS huntingCount,
            SUM(CASE WHEN status = 'ORDERED' AND processingStatus<>'CLOSED' THEN 1 ELSE 0 END) AS orderedCount,
            SUM(
              CASE
                WHEN status IN ('OPEN', 'HUNTING', 'ORDERED') AND processingStatus<>'CLOSED'
                  AND (agingDays >= 3 OR (accTracking <> 'APPROVED' AND agingDays >= 2))
                THEN 1 ELSE 0
              END
            ) AS criticalCount
          FROM (${baseSql} ${whereSql}) summary_source
        `,
        queryParams,
      ),
    ]);

    const rows = rowsResult[0].map(mapPrHeaderRow);
    const summaryRow = summaryResult[0][0];
    return {
      rows,
      total: Number(countResult[0][0]?.total ?? 0),
      summary: {
        pendingApproval: Number(summaryRow?.pendingApproval ?? 0),
        huntingCount: Number(summaryRow?.huntingCount ?? 0),
        orderedCount: Number(summaryRow?.orderedCount ?? 0),
        criticalCount: Number(summaryRow?.criticalCount ?? 0),
      },
    };
  }

  async listCritical(params: ScopeParams): Promise<PrRecord[]> {
    const result = await this.list({
      ...params,
      query: {
        page: 1,
        limit: 50,
        search: "",
        sortBy: "agingDays",
        sortDirection: "desc",
        view: null,
        filters: [],
        viewMode: "active",
      },
    });
    return result.rows.filter((row) => row.isCritical);
  }

  async listReferences(params: ScopeParams): Promise<PrGridReference> {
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
        "HUNTING",
        "ORDERED",
        "ARRIVED",
        "NOT_FOUND",
        "REJECTED",
        "CANCELLED",
      ].map((status) => ({ value: status, label: status })),
      approvalStages: [
        "PENDING_ADV",
        "PENDING_KP",
        "PENDING_MP",
        "PENDING_PUR",
        "APPROVED",
      ].map((status) => ({ value: status, label: status })),
      vendors: vendorRows[0]
        .filter((row) => row.value !== null && row.label)
        .map((row) => ({ value: String(row.value), label: String(row.label) })),
    };
  }

  async create(context: CreatePrContext, input: CreatePrRequest): Promise<PrMutationResult> {
    const pool = this.poolFactory(this.env);
    const {operationKey,businessEventKey,...request}=input;
    if(!operationKey||!businessEventKey)throw new Error("REQUEST_OPERATION_IDENTITY_REQUIRED");
    return runBusinessTransaction(pool,this.env,{operationKey,businessEventKey,operationType:"pr.create",actorId:context.actorId,request},async connection=>{
      await validateRequestScope(connection,this.env,context,input.carId);
      const requestDivisionId=await resolveRequestDivision(connection,this.env,context.actorId,input.targetDivisionId,context.scope);
      const items=await resolvePrWarehouseSources(connection,this.env,input.carId,requestDivisionId,input.items,input.panelId);
      await lockPrMasterItems(connection,this.env.WAREHOUSE_DB_NAME,items);
      await validateRequestParents(connection,this.env,{carId:input.carId,masterPanelId:input.panelId});
      let masterPanelId: number | null = null;
      if (input.panelId) {
        masterPanelId = await assertUnitMasterPanel(
          connection,
          this.env.DB_NAME,
          input.carId,
          input.panelId,
        );
      }
      for(const panelId of [...new Set(items.map(item=>item.panelId).filter((id):id is number=>id!=null))].sort((a,b)=>a-b)){
        if(panelId!==masterPanelId)await assertUnitMasterPanel(connection,this.env.CORE_DB_NAME,input.carId,panelId);
      }
      for(const item of [...items].sort((a,b)=>(a.countdownId??"").localeCompare(b.countdownId??"")))if(item.countdownId)await assertPrCountdown(connection,this.env.CORE_DB_NAME,input.carId,item.countdownId,item.panelId??masterPanelId);
      const prefix = derivePrPrefix(input.divisionName ?? context.divisionName);
      const prNumber = await nextRequestNumber(connection,this.env,"PR",prefix);
      const prId = randomUUID();

      await connection.execute(
        `
          INSERT INTO ${qualifyTable(this.env.PURCHASE_DB_NAME, "pur_pr_header")} (
            id,
            pr_number,
            car_id,
            master_panel_id,
            requested_by,
            requested_by_name,
            division_name,
            target_date,
            priority,
            acc_tracking,
            status,
            notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_ADV', 'OPEN', ?)
        `,
        [
          prId,
          prNumber,
          input.carId,
          masterPanelId,
          context.actorId,
          context.actorName,
          input.divisionName ?? context.divisionName,
          input.targetDate ?? null,
          input.priority ?? "NORMAL",
          input.notes,
        ],
      );

      await connection.execute(`UPDATE ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_header")} SET request_division_id=? WHERE id=?`,[requestDivisionId,prId]);

      for (const item of items) {
        await connection.execute(
          `
            INSERT INTO ${qualifyTable(this.env.PURCHASE_DB_NAME, "pur_pr_items")} (
              id,
              pr_id,
              item_id,
              item_name,
              description,
              origin_type,
              qty,
              uom,
              estimated_price,
              photo_url,
              status,
              intent,
              source_transaction_item_id,
              countdown_id,
              master_panel_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'HUNTING', ?, ?, ?, ?)
          `,
          [
            randomUUID(),
            prId,
            item.masterItemId??null,
            item.itemName,
            item.description,
            item.originType,
            compatibilityDecimal(item.qty),
            item.uom,
            item.estimatedPrice===null?null:compatibilityDecimal(item.estimatedPrice),
            item.photoUrl ?? null,
            item.intent??"PURCHASE",
            item.sourceTransactionItemId??null,
            item.countdownId??null,
            item.panelId??masterPanelId,
          ],
        );
      }

      return {
        prId,
        accTracking: "PENDING_ADV",
        status: "OPEN",
      };
    });
  }

  async update(prId:string,input:CreatePrRequest,context?:CreatePrContext):Promise<PrMutationResult>{
    const {operationKey,businessEventKey,...document}=input;
    if(!context||!operationKey||!businessEventKey)throw new Error("REQUEST_OPERATION_IDENTITY_REQUIRED");
    if(input.expectedVersion===undefined)throw new Error("DOCUMENT_VERSION_REQUIRED");
    return runBusinessTransaction(this.poolFactory(this.env),this.env,{operationKey,businessEventKey,operationType:"pr.update",actorId:context.actorId,request:{prId,...document}},async connection=>{
      const [headers]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_header")} WHERE id=? FOR UPDATE`,[prId]);const header=headers[0];if(!header)throw new Error("PR_NOT_FOUND");
      if(header.requested_by!==context.actorId)throw new Error("REQUEST_MAKER_FORBIDDEN");
      await validateRequestScope(connection,this.env,context,input.carId);
      const requestDivisionId=await resolveRequestDivision(connection,this.env,context.actorId,input.targetDivisionId,context.scope);
      if(!["OPEN","HUNTING"].includes(header.status))throw new Error("REQUEST_ALREADY_PROCESSED");
      if(input.expectedVersion!==undefined&&input.expectedVersion!==Number(header.document_version))throw new Error("DOCUMENT_VERSION_CONFLICT");
      await validateRequestParents(connection,this.env,{carId:input.carId,masterPanelId:input.panelId});
      const [existing]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_items")} WHERE pr_id=? ORDER BY item_name,id FOR UPDATE`,[prId]);
      if(existing.some(item=>item.completed_at||parseQuantity(String(item.cancelled_qty??0))>0n))throw new Error("REQUEST_ALREADY_PROCESSED");
      const [allocated]=await connection.query<RowDataPacket[]>(`SELECT a.id FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_po_allocations")} a JOIN ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_items")} i ON i.id=a.pr_item_id WHERE i.pr_id=? LIMIT 1`,[prId]);if(allocated.length)throw new Error("REQUEST_ALREADY_ALLOCATED");
      if(input.items.some(item=>!item.detailId)&&existing.length!==input.items.length)throw new Error("STABLE_DETAIL_IDS_REQUIRED");
      const items=await resolvePrWarehouseSources(connection,this.env,input.carId,requestDivisionId,input.items.map((item,index)=>{
        const stored=existing.find(row=>row.id===(item.detailId??existing[index]?.id));
        return {...item,panelId:item.panelId===undefined?stored?.master_panel_id??input.panelId:item.panelId,
          countdownId:item.countdownId===undefined?stored?.countdown_id??null:item.countdownId,
          sourceTransactionItemId:item.sourceTransactionItemId===undefined?stored?.source_transaction_item_id??null:item.sourceTransactionItemId};
      }),input.panelId);
      await lockPrMasterItems(connection,this.env.WAREHOUSE_DB_NAME,items);
      const panelIds=items.map(item=>item.panelId??null);
      const countdownIds=items.map(item=>item.countdownId??null);
      for(const panelId of [...new Set(panelIds.filter((id):id is number=>id!=null).map(Number))].sort((a,b)=>a-b))await assertUnitMasterPanel(connection,this.env.CORE_DB_NAME,input.carId,panelId);
      for(const row of countdownIds.map((id,index)=>({id,panelId:panelIds[index]})).sort((a,b)=>(a.id??"").localeCompare(b.id??"")))if(row.id)await assertPrCountdown(connection,this.env.CORE_DB_NAME,input.carId,row.id,row.panelId);
      const used=new Set<string>();
      for(const [index,item] of items.entries()){
        const id=item.detailId??String(existing[index]?.id??randomUUID());
        if(used.has(id)||(item.detailId&&!existing.some(row=>row.id===id)))throw new Error("REQUEST_DETAIL_ID_MISMATCH");used.add(id);
        await connection.execute(`INSERT INTO ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_items")} (id,pr_id,item_id,item_name,description,origin_type,qty,uom,estimated_price,photo_url,status,intent,source_transaction_item_id,countdown_id,master_panel_id) VALUES (?,?,?,?,?,?,?,?,?,?,'HUNTING',?,?,?,?) ON DUPLICATE KEY UPDATE item_id=VALUES(item_id),item_name=VALUES(item_name),description=VALUES(description),origin_type=VALUES(origin_type),qty=VALUES(qty),uom=VALUES(uom),estimated_price=VALUES(estimated_price),photo_url=VALUES(photo_url),intent=VALUES(intent),source_transaction_item_id=VALUES(source_transaction_item_id),countdown_id=VALUES(countdown_id),master_panel_id=VALUES(master_panel_id)`,[id,prId,item.masterItemId??null,item.itemName,item.description,item.originType,compatibilityDecimal(item.qty),item.uom,item.estimatedPrice===null?null:compatibilityDecimal(item.estimatedPrice),item.photoUrl,item.intent??"PURCHASE",item.sourceTransactionItemId??null,countdownIds[index],panelIds[index]]);
      }
      for(const row of existing)if(!used.has(String(row.id)))await connection.execute(`DELETE FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_items")} WHERE id=? AND pr_id=?`,[row.id,prId]);
      await connection.execute(`UPDATE ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_header")} SET car_id=?,master_panel_id=?,division_name=?,target_date=?,priority=?,notes=?,request_division_id=?,submitted_by=NULL,submitted_at=NULL,purchase_received_by=NULL,purchase_received_at=NULL,purchase_received_version=NULL,document_version=document_version+1,acc_tracking='PENDING_ADV' WHERE id=?`,[input.carId,input.panelId,input.divisionName??header.division_name,input.targetDate,input.priority,input.notes,requestDivisionId,prId]);
      return {prId,accTracking:"PENDING_ADV",status:"OPEN"};
    });
  }

  async findById(
    params: ScopeParams & { prId: string },
  ): Promise<{ header: PrRecord; items: PrItemRecord[] } | null> {
    const pool = this.poolFactory(this.env);
    const baseSql = buildPrHeaderSelectSql(this.env.PURCHASE_DB_NAME, this.env.CORE_DB_NAME);
    const coreCarsTable = qualifyTable(this.env.CORE_DB_NAME, "cars");
    const queryParams: unknown[] = [params.prId];
    const whereClauses = ["h.id = ?"];
    const scopeClause = buildScopeWhereClause(
      params.scope,
      params.employeeId,
      queryParams,
      coreCarsTable,
    );
    if (scopeClause) {
      whereClauses.push(scopeClause);
    }

    const [headerRows, itemRows] = await Promise.all([
      pool.query<PrHeaderRow[]>(
        `
          ${baseSql}
          WHERE ${whereClauses.join(" AND ")}
          LIMIT 1
        `,
        queryParams,
      ),
      pool.query<PrItemRow[]>(
        `
          SELECT
            i.id AS itemId,
            i.item_id AS masterItemId,
            COALESCE(i.master_panel_id,h.master_panel_id) AS panelId,
            COALESCE(NULLIF(TRIM(panel.name_part),''),NULLIF(TRIM(panel.panel_name),'')) AS panelName,
            i.countdown_id AS countdownId,
            i.source_transaction_item_id AS sourceTransactionItemId,
            source_request.id AS sourceRequestId,
            source_request.request_number AS sourceRequestNumber,
            i.pr_id AS prId,
            i.item_name AS itemName,
            i.description AS description,
            i.origin_type AS originType,
            i.qty AS qty,
            CAST(i.qty AS CHAR) originalQuantity,
            CAST(i.cancelled_qty AS CHAR) cancelledQuantity,
            CAST(i.qty-i.cancelled_qty AS CHAR) effectiveQuantity,
            CAST(COALESCE((SELECT SUM(g.qty-g.returned_qty) FROM ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_gr_allocations")} g JOIN ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_po_allocations")} a ON a.id=g.pr_po_allocation_id WHERE a.pr_item_id=i.id),0) AS CHAR) receivedQuantity,
            i.intent,i.processing_result processingResult,i.completed_at completedAt,i.processing_version processingVersion,
            i.uom AS uom,
            i.estimated_price AS estimatedPrice,
            i.actual_price AS actualPrice,
            i.vendor_id AS vendorId,
            i.vendor_name AS vendorName,
            i.photo_url AS photoUrl,
            i.status AS status,
            i.hunting_notes AS huntingNotes,
            DATE_FORMAT(i.arrival_date, '%Y-%m-%d') AS arrivalDate
          FROM ${qualifyTable(this.env.PURCHASE_DB_NAME, "pur_pr_items")} i
          JOIN ${qualifyTable(this.env.PURCHASE_DB_NAME,"pur_pr_header")} h ON h.id=i.pr_id
          LEFT JOIN ${qualifyTable(this.env.CORE_DB_NAME,"master_panels")} panel ON panel.id=COALESCE(i.master_panel_id,h.master_panel_id)
          LEFT JOIN ${qualifyTable(this.env.WAREHOUSE_DB_NAME,"wh_transaction_items")} source_item ON source_item.id=i.source_transaction_item_id
          LEFT JOIN ${qualifyTable(this.env.WAREHOUSE_DB_NAME,"wh_transactions")} source_request ON source_request.id=source_item.transaction_id
          WHERE i.pr_id = ?
          ORDER BY i.item_name ASC, i.id ASC
        `,
        [params.prId],
      ),
    ]);

    const headerRow = headerRows[0][0];
    if (!headerRow) {
      return null;
    }

    return {
      header: mapPrHeaderRow(headerRow),
      items: itemRows[0].map(mapPrItemRow),
    };
  }

  async advanceApproval(prId: string, notes: string | null): Promise<PrMutationResult> {
    throw new Error("CANONICAL_APPROVAL_PROTOCOL_REQUIRED");
  }

  async markOrdered(prId: string, input: OrderPrRequest): Promise<PrMutationResult> {
    throw new Error("CANONICAL_PURCHASE_COMMAND_REQUIRED");
  }

  async markReceived(prId: string, input: ReceivePrRequest): Promise<PrMutationResult> {
    throw new Error("CANONICAL_PURCHASE_COMMAND_REQUIRED");
  }

  async cancel(prId: string, reason: string, context?:RequestCancellationContext): Promise<PrMutationResult> {
    const result=await cancelProcurementRequest(this.poolFactory(this.env),this.env,"PR",prId,reason,context);
    return{prId,status:result.status,accTracking:normalizePrApprovalStage(result.accTracking)};
  }
}
