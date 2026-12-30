import { currentBusinessActor } from "@/services/rbac/business-role";
import { randomUUID } from "node:crypto";
import type { AuthScope } from "@smsystem/contracts/auth";
import type {
  WoApproveRequest,
  WoCommandIdentity,
  WoCreateRequest,
  WoGridQuery,
  WoGridReference,
  WoLinkedCountdown,
  WoRecord,
  WoStatus,
  WoSummary,
} from "@smsystem/contracts/wo";
import { permissionCodes } from "@smsystem/permissions";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { getMySqlPool } from "@/db/mysql";
import type { ApprovalActor, ApprovalPolicy, ApprovalSubjectAdapter } from "@/services/approval/approval.service";
import { getApiEnv } from "@/config/env";
import { documentHash, runBusinessTransaction, type TransactionEnv } from "@/services/transactions/business-transaction";
import { formatQuantity, parseQuantity } from "@/services/transactions/decimal";

const WO_KD_STATUSES = new Set<WoStatus | string>([
  "OPEN",
  "SUBMITTED",
  "PENDING_TARGET_KD_APPROVAL",
]);
const WO_ADVISOR_STATUS: WoStatus = "PENDING_ADVISOR_APPROVAL";
const WO_KP_STATUS: WoStatus = "PENDING_KP_APPROVAL";
const WO_PM_STATUS: WoStatus = "PENDING_PM_APPROVAL";

interface ScopeParams {
  employeeId: string;
  scope: AuthScope;
}

interface WoListParams extends ScopeParams {
  query: WoGridQuery;
}

interface WoMutationParams extends ScopeParams {
  woId: string;
}

interface WoRow extends RowDataPacket {
  documentVersion: number;
  woId: string;
  woNumber: string;
  carId: string | null;
  unitName: string | null;
  customerName: string | null;
  fromDivisionId: number | null;
  fromDivisionName: string | null;
  toDivisionId: number | null;
  toDivisionName: string | null;
  masterPanelId: number | null;
  panelName: string | null;
  jobDetail: string | null;
  estimatedHours: number | null;
  isPriority: number | boolean;
  status: string | null;
  requestDate: string | null;
  approvalDate: string | null;
  createdAt: string | null;
  notes: string | null;
  issueNote: string | null;
  mediaUrl: string | null;
  mediaType: string | null;
  picId: string | null;
  picName: string | null;
  approverId: string | null;
  linkedCountdownId: string | null;
  linkedCountdownStatus: string | null;
  agingHours: number | null;
}

interface CountRow extends RowDataPacket {
  total: number;
}

interface SummaryRow extends RowDataPacket {
  pendingApproval: number | null;
  approvedOpen: number | null;
  urgentCount: number | null;
}

interface ReferenceRow extends RowDataPacket {
  value: string;
  label: string;
}

interface LinkedCountdownRow extends RowDataPacket {
  coreId: string;
  divisionId: number | null;
  divisionName: string | null;
  status: string | null;
  createdAt: string | null;
}

interface ExistingCountdownRow extends RowDataPacket {
  coreId: string;
}

interface MasterPanelSnapshotRow extends RowDataPacket {
  id: number;
  panelName: string | null;
  namePart: string | null;
}

function toBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function toNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function computeWoRisk(params: {
  status: string;
  isPriority: boolean;
  agingHours: number;
  linkedCountdownId: string | null;
}): { agingScore: number; isUrgent: boolean } {
  let score = Math.min(40, Math.max(0, Math.round(params.agingHours * 2)));

  if (
    WO_KD_STATUSES.has(params.status) ||
    params.status === WO_ADVISOR_STATUS ||
    params.status === WO_KP_STATUS ||
    params.status === WO_PM_STATUS
  ) {
    score += 20;
  }

  if (params.status === "APPROVED") {
    score += 30;
  }

  if (params.isPriority) {
    score += 20;
  }

  if (params.status === "APPROVED" && !params.linkedCountdownId) {
    score += 15;
  }

  const agingScore = Math.min(100, score);
  const isUrgent =
    params.isPriority ||
    agingScore >= 70 ||
    ((WO_KD_STATUSES.has(params.status) ||
      params.status === WO_ADVISOR_STATUS ||
      params.status === WO_KP_STATUS ||
      params.status === WO_PM_STATUS) &&
      params.agingHours >= 24);

  return {
    agingScore,
    isUrgent,
  };
}

function mapWoRow(row: WoRow): WoRecord {
  const agingHours = Math.max(0, toNumber(row.agingHours, 0));
  const isPriority = toBoolean(row.isPriority);
  const risk = computeWoRisk({
    status: row.status ?? "SUBMITTED",
    isPriority,
    agingHours,
    linkedCountdownId: row.linkedCountdownId,
  });

  return {
    woId: row.woId,
    documentVersion: Number(row.documentVersion),
    woNumber: row.woNumber,
    carId: row.carId,
    unitName: row.unitName ?? "-",
    customerName: row.customerName ?? "-",
    fromDivisionId: row.fromDivisionId,
    fromDivisionName: row.fromDivisionName ?? "-",
    toDivisionId: row.toDivisionId,
    toDivisionName: row.toDivisionName ?? "-",
    masterPanelId:
      row.masterPanelId === null ? null : Number(row.masterPanelId),
    panelName: row.panelName,
    jobDetail: row.jobDetail ?? "",
    estimatedHours:
      row.estimatedHours === null ? null : Number(row.estimatedHours),
    isPriority,
    status: (row.status ?? "SUBMITTED") as WoStatus,
    requestDate: row.requestDate ?? "",
    approvalDate: row.approvalDate,
    createdAt: row.createdAt ?? "",
    notes: row.notes,
    issueNote: row.issueNote,
    mediaUrl: row.mediaUrl,
    mediaType:
      row.mediaType === "video"
        ? "video"
        : row.mediaType === "image"
          ? "image"
          : null,
    picId: row.picId,
    picName: row.picName,
    approverId: row.approverId,
    linkedCountdownId: row.linkedCountdownId,
    linkedCountdownStatus: row.linkedCountdownStatus,
    agingHours,
    agingScore: risk.agingScore,
    isUrgent: risk.isUrgent,
  };
}

function buildWoSelectSql(): string {
  return `
    SELECT
      w.id AS woId,
      w.document_version AS documentVersion,
      w.wo_number AS woNumber,
      w.car_id AS carId,
      COALESCE(c.unit_name, w.car_id) AS unitName,
      COALESCE(c.customer_name, '-') AS customerName,
      w.from_div_id AS fromDivisionId,
      COALESCE(fd.name, '-') AS fromDivisionName,
      w.to_div_id AS toDivisionId,
      COALESCE(td.name, '-') AS toDivisionName,
      w.master_panel_id AS masterPanelId,
      w.panel_name AS panelName,
      COALESCE(w.job_detail, '') AS jobDetail,
      w.estimated_hours AS estimatedHours,
      COALESCE(w.is_priority, 0) AS isPriority,
      COALESCE(w.status, 'SUBMITTED') AS status,
      DATE_FORMAT(w.request_date, '%Y-%m-%d') AS requestDate,
      DATE_FORMAT(w.approval_date, '%Y-%m-%d %H:%i:%s') AS approvalDate,
      DATE_FORMAT(w.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
      w.notes AS notes,
      w.issue_note AS issueNote,
      w.media_url AS mediaUrl,
      w.media_type AS mediaType,
      w.pic_id AS picId,
      COALESCE(ep.full_name, NULL) AS picName,
      w.approver_id AS approverId,
      (
        SELECT ctd.id
        FROM sm_jobdesc_countdown ctd
        WHERE ctd.ref_taks_id = w.id
        ORDER BY ctd.created_at DESC
        LIMIT 1
      ) AS linkedCountdownId,
      (
        SELECT ctd.status
        FROM sm_jobdesc_countdown ctd
        WHERE ctd.ref_taks_id = w.id
        ORDER BY ctd.created_at DESC
        LIMIT 1
      ) AS linkedCountdownStatus,
      TIMESTAMPDIFF(
        HOUR,
        COALESCE(w.created_at, TIMESTAMP(w.request_date)),
        CURRENT_TIMESTAMP
      ) AS agingHours
    FROM sm_jobdesc_wo w
    LEFT JOIN cars c ON c.id = w.car_id
    LEFT JOIN sm_divisi fd ON fd.id = w.from_div_id
    LEFT JOIN sm_divisi td ON td.id = w.to_div_id
    LEFT JOIN sm_employee ep ON ep.employee_id = w.pic_id
  `;
}

function buildScopeWhereClause(
  scope: AuthScope,
  employeeId: string,
  params: unknown[],
): string {
  if (scope.canViewAllUnits) {
    return "";
  }

  const clauses: string[] = [];

  if (scope.divisionIds.length > 0) {
    clauses.push(
      `(w.from_div_id IN (${scope.divisionIds.map(() => "?").join(", ")}) OR w.to_div_id IN (${scope.divisionIds.map(() => "?").join(", ")}))`,
    );
    params.push(...scope.divisionIds, ...scope.divisionIds);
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

  if (clauses.length === 0) {
    return "0 = 1";
  }

  return `(${clauses.join(" OR ")})`;
}

function buildFilterClauses(query: WoGridQuery, params: unknown[]): string[] {
  const clauses: string[] = [];

  if (query.viewMode === "active") {
    clauses.push(
      "COALESCE(w.status, 'SUBMITTED') NOT IN ('DONE', 'REJECTED', 'CLOSED')",
    );
  } else if (query.viewMode === "done") {
    clauses.push(
      "COALESCE(w.status, 'SUBMITTED') IN ('DONE', 'REJECTED', 'CLOSED')",
    );
  }

  if (query.search) {
    const value = `%${query.search}%`;
    clauses.push(
      `(
        w.wo_number LIKE ?
        OR COALESCE(c.unit_name, w.car_id) LIKE ?
        OR COALESCE(fd.name, '') LIKE ?
        OR COALESCE(td.name, '') LIKE ?
        OR COALESCE(w.job_detail, '') LIKE ?
        OR COALESCE(w.panel_name, '') LIKE ?
      )`,
    );
    params.push(value, value, value, value, value, value);
  }

  for (const filter of query.filters) {
    if (filter.field === "status") {
      clauses.push("COALESCE(w.status, 'SUBMITTED') = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "fromDivisionId") {
      clauses.push("w.from_div_id = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "toDivisionId") {
      clauses.push("w.to_div_id = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "carId") {
      clauses.push("w.car_id = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "isPriority") {
      clauses.push("COALESCE(w.is_priority, 0) = ?");
      params.push(filter.value === "1" ? 1 : 0);
    }
  }

  return clauses;
}

function buildOrderBy(query: WoGridQuery): string {
  const direction = query.sortDirection.toUpperCase();
  const columnMap: Record<string, string> = {
    requestDate: "w.request_date",
    status: "w.status",
    unitName: "COALESCE(c.unit_name, w.car_id)",
    fromDivisionName: "COALESCE(fd.name, '')",
    toDivisionName: "COALESCE(td.name, '')",
    estimatedHours: "COALESCE(w.estimated_hours, 0)",
    agingHours:
      "TIMESTAMPDIFF(HOUR, COALESCE(w.created_at, TIMESTAMP(w.request_date)), CURRENT_TIMESTAMP)",
    createdAt: "w.created_at",
  };

  const column = columnMap[query.sortBy] ?? columnMap.requestDate;
  return `${column} ${direction}, w.created_at DESC, w.id DESC`;
}

async function assertScopeAccess(
  connection: Pick<PoolConnection, "query">,
  params: ScopeParams & {
    carId: string | null;
    fromDivisionId: number | null;
    toDivisionId: number | null;
  },
): Promise<boolean> {
  if (params.scope.canViewAllUnits) {
    return true;
  }

  if (
    params.fromDivisionId !== null &&
    params.scope.divisionIds.includes(params.fromDivisionId)
  ) {
    return true;
  }

  if (
    params.toDivisionId !== null &&
    params.scope.divisionIds.includes(params.toDivisionId)
  ) {
    return true;
  }

  if (params.carId && params.scope.unitIds.includes(params.carId)) {
    return true;
  }

  if (!params.carId || !params.scope.canViewAssignedUnits) {
    return false;
  }

  const [rows] = (await connection.query(
    `
      SELECT 1 AS ok
      FROM car_project_assignment
      WHERE car_id = ?
        AND ended_at IS NULL
        AND (kp_id = ? OR advisor_id = ? OR kd_id = ?)
      LIMIT 1
    `,
    [params.carId, params.employeeId, params.employeeId, params.employeeId],
  )) as [Array<RowDataPacket & { ok: number }>, unknown];

  return rows.length > 0;
}

async function hasAdvisorForDivision(
  connection: Pick<PoolConnection, "query">,
  divisionId: number | null,
): Promise<boolean> {
  if (divisionId === null) {
    return false;
  }

  const [rows] = (await connection.query(
    `
      SELECT 1 AS ok
      FROM employee_managed_divisions emd
      JOIN sm_employee e ON e.employee_id = emd.employee_id
      JOIN sys_role_permissions srp ON srp.role_id = e.role_id
      JOIN sys_permissions sp ON sp.id = srp.permission_id
      WHERE emd.division_id = ?
        AND COALESCE(e.is_active, 1) = 1
        AND sp.permission_code = ?
      LIMIT 1
    `,
    [divisionId, permissionCodes.woApproveAdvisor],
  )) as [Array<RowDataPacket & { ok: number }>, unknown];

  return rows.length > 0;
}

async function canApproveKpForUnit(
  connection: Pick<PoolConnection, "query">,
  params: ScopeParams & { carId: string | null },
  approvalRank: number | null,
): Promise<boolean> {
  if ((approvalRank ?? 0) < 3 || !params.carId) {
    return false;
  }

  if (params.scope.canViewAllUnits) {
    return true;
  }

  if (params.scope.unitIds.includes(params.carId)) {
    return true;
  }

  if (!params.scope.canViewAssignedUnits) {
    return false;
  }

  const [rows] = (await connection.query(
    `
      SELECT 1 AS ok
      FROM car_project_assignment
      WHERE car_id = ?
        AND ended_at IS NULL
        AND kp_id = ?
      LIMIT 1
    `,
    [params.carId, params.employeeId],
  )) as [Array<RowDataPacket & { ok: number }>, unknown];

  return rows.length > 0;
}

export interface WoRepository {
  list(
    params: WoListParams,
  ): Promise<{ rows: WoRecord[]; total: number; summary: WoSummary }>;
  listPendingApproval(
    params: ScopeParams,
  ): Promise<{ rows: WoRecord[]; total: number; summary: WoSummary }>;
  listMyDivision(
    params: ScopeParams,
  ): Promise<{ rows: WoRecord[]; total: number; summary: WoSummary }>;
  listUrgent(params: ScopeParams): Promise<WoRecord[]>;
  listReferences(params: ScopeParams): Promise<WoGridReference>;
  create(
    params: { actorId: string; fromDivisionId: number },
    input: WoCreateRequest,
  ): Promise<{ woId: string; woIds?: string[] }>;
  update(woId: string, input: WoCreateRequest, actor?: ApprovalActor): Promise<{ woId: string; woIds?: string[] }>;
  markDone?(woId: string, identity: WoCommandIdentity, actor: ApprovalActor): Promise<void>;
  findById(params: WoMutationParams): Promise<WoRecord | null>;
  updateStatus(
    woId: string,
    status: WoStatus,
    input?: { actorId?: string; reason?: string | null },
  ): Promise<void>;
  approveStage(
    params: WoMutationParams,
    options: {
      actorId: string;
      actorDivisionId: number | null;
      approvalRank: number | null;
      permissions: string[];
      input: WoApproveRequest;
    },
  ): Promise<{ status: WoStatus; linkedCountdownId: string | null } | null>;
  getApprovalAdapter?(): ApprovalSubjectAdapter;
  findLinkedCountdowns(woId: string): Promise<WoLinkedCountdown[]>;
}

export class MySqlWoRepository implements WoRepository {
  constructor(private readonly poolFactory: () => Pool = getMySqlPool, private readonly transactionEnv?: TransactionEnv) {}

  private command<T>(actorId: string, input: WoCommandIdentity, type: string, request: unknown,
    action: (connection: PoolConnection) => Promise<T>, eventKey?: string): Promise<T> {
    if (!input.operationKey) throw new Error("WO_COMMAND_IDENTITY_REQUIRED");
    const businessEventKey = eventKey ?? `wo:create:${actorId}:${input.operationKey}`;
    if (input.businessEventKey && input.businessEventKey !== businessEventKey) throw new Error("OPERATION_CONFLICT");
    return runBusinessTransaction(this.poolFactory(), this.transactionEnv ?? getApiEnv(), {
      operationKey: input.operationKey, businessEventKey, operationType: type, actorId, request,
    }, action);
  }

  private async runListQuery(
    params: ScopeParams,
    query: WoGridQuery,
    options: {
      extraClauses?: string[];
      extraParams?: unknown[];
      limit?: number;
    } = {},
  ): Promise<{ rows: WoRecord[]; total: number; summary: WoSummary }> {
    const pool = this.poolFactory();
    const queryParams: unknown[] = [];
    const whereClauses = buildFilterClauses(query, queryParams);
    const scopeClause = buildScopeWhereClause(
      params.scope,
      params.employeeId,
      queryParams,
    );
    if (scopeClause) {
      whereClauses.push(scopeClause);
    }
    if (options.extraClauses?.length) {
      whereClauses.push(...options.extraClauses);
    }
    if (options.extraParams?.length) {
      queryParams.push(...options.extraParams);
    }

    const whereSql =
      whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
    const limit = options.limit ?? query.limit;

    const [[rows], [countRows], [summaryRows]] = (await Promise.all([
      pool.query(
        `
          ${buildWoSelectSql()}
          ${whereSql}
          ORDER BY ${buildOrderBy(query)}
          LIMIT ? OFFSET ?
        `,
        [...queryParams, limit, (query.page - 1) * query.limit],
      ),
      pool.query(
        `
          SELECT COUNT(*) AS total
          FROM sm_jobdesc_wo w
          LEFT JOIN cars c ON c.id = w.car_id
          LEFT JOIN sm_divisi fd ON fd.id = w.from_div_id
          LEFT JOIN sm_divisi td ON td.id = w.to_div_id
          ${whereSql}
        `,
        queryParams,
      ),
      pool.query(
        `
          SELECT
            SUM(CASE WHEN COALESCE(w.status, 'SUBMITTED') IN ('OPEN', 'SUBMITTED', 'PENDING_TARGET_KD_APPROVAL', 'PENDING_ADVISOR_APPROVAL', 'PENDING_KP_APPROVAL', 'PENDING_PM_APPROVAL') THEN 1 ELSE 0 END) AS pendingApproval,
            SUM(CASE WHEN COALESCE(w.status, 'SUBMITTED') = 'APPROVED' THEN 1 ELSE 0 END) AS approvedOpen,
            SUM(
              CASE
                WHEN COALESCE(w.is_priority, 0) = 1 THEN 1
                WHEN COALESCE(w.status, 'SUBMITTED') IN ('OPEN', 'SUBMITTED', 'PENDING_TARGET_KD_APPROVAL', 'PENDING_ADVISOR_APPROVAL', 'PENDING_KP_APPROVAL', 'PENDING_PM_APPROVAL')
                  AND TIMESTAMPDIFF(HOUR, COALESCE(w.created_at, TIMESTAMP(w.request_date)), CURRENT_TIMESTAMP) >= 24
                  THEN 1
                ELSE 0
              END
            ) AS urgentCount
          FROM sm_jobdesc_wo w
          LEFT JOIN cars c ON c.id = w.car_id
          LEFT JOIN sm_divisi fd ON fd.id = w.from_div_id
          LEFT JOIN sm_divisi td ON td.id = w.to_div_id
          ${whereSql}
        `,
        queryParams,
      ),
    ])) as [[WoRow[], unknown], [CountRow[], unknown], [SummaryRow[], unknown]];

    return {
      rows: rows.map(mapWoRow),
      total: toNumber(countRows[0]?.total, 0),
      summary: {
        pendingApproval: toNumber(summaryRows[0]?.pendingApproval, 0),
        approvedOpen: toNumber(summaryRows[0]?.approvedOpen, 0),
        urgentCount: toNumber(summaryRows[0]?.urgentCount, 0),
      },
    };
  }

  async list(
    params: WoListParams,
  ): Promise<{ rows: WoRecord[]; total: number; summary: WoSummary }> {
    return this.runListQuery(
      {
        employeeId: params.employeeId,
        scope: params.scope,
      },
      params.query,
    );
  }

  async listPendingApproval(
    params: ScopeParams,
  ): Promise<{ rows: WoRecord[]; total: number; summary: WoSummary }> {
    return this.runListQuery(
      params,
      {
        page: 1,
        limit: 25,
        search: "",
        sortBy: "requestDate",
        sortDirection: "desc",
        view: null,
        filters: [],
        viewMode: "active",
      },
      {
        extraClauses: [
          "COALESCE(w.status, 'SUBMITTED') IN ('OPEN', 'SUBMITTED', 'PENDING_TARGET_KD_APPROVAL', 'PENDING_ADVISOR_APPROVAL', 'PENDING_KP_APPROVAL', 'PENDING_PM_APPROVAL')",
        ],
      },
    );
  }

  async listMyDivision(
    params: ScopeParams,
  ): Promise<{ rows: WoRecord[]; total: number; summary: WoSummary }> {
    const divisionFocusId = params.scope.divisionIds[0] ?? null;
    if (divisionFocusId === null) {
      return {
        rows: [],
        total: 0,
        summary: {
          pendingApproval: 0,
          approvedOpen: 0,
          urgentCount: 0,
        },
      };
    }

    return this.runListQuery(
      params,
      {
        page: 1,
        limit: 25,
        search: "",
        sortBy: "requestDate",
        sortDirection: "desc",
        view: null,
        filters: [],
        viewMode: "active",
      },
      {
        extraClauses: ["(w.from_div_id = ? OR w.to_div_id = ?)"],
        extraParams: [divisionFocusId, divisionFocusId],
      },
    );
  }

  async listUrgent(params: ScopeParams): Promise<WoRecord[]> {
    const result = await this.runListQuery(
      params,
      {
        page: 1,
        limit: 10,
        search: "",
        sortBy: "requestDate",
        sortDirection: "desc",
        view: null,
        filters: [],
        viewMode: "active",
      },
      {
        limit: 20,
      },
    );

    return result.rows.filter((row) => row.isUrgent).slice(0, 10);
  }

  async listReferences(params: ScopeParams): Promise<WoGridReference> {
    const pool = this.poolFactory();
    const divisionQuery = pool.query(
      `
        SELECT CAST(id AS CHAR) AS value, name AS label
        FROM sm_divisi
        ORDER BY name ASC
      `,
    );

    let unitSql = `
      SELECT CAST(c.id AS CHAR) AS value, c.unit_name AS label
      FROM cars c
    `;
    const unitParams: unknown[] = [];
    if (!params.scope.canViewAllUnits) {
      const unitClauses: string[] = [];
      if (params.scope.unitIds.length > 0) {
        unitClauses.push(
          `c.id IN (${params.scope.unitIds.map(() => "?").join(", ")})`,
        );
        unitParams.push(...params.scope.unitIds);
      }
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
        unitParams.push(
          params.employeeId,
          params.employeeId,
          params.employeeId,
        );
      }

      if (unitClauses.length > 0) {
        unitSql += ` WHERE ${unitClauses.join(" OR ")}`;
      } else {
        unitSql += " WHERE 0 = 1";
      }
    }
    unitSql += " ORDER BY c.unit_name ASC LIMIT 200";

    const unitQuery = pool.query(unitSql, unitParams);
    const statusRows: Array<{ value: string; label: string }> = [
      { value: "OPEN", label: "Open" },
      { value: "SUBMITTED", label: "Submitted" },
      { value: "PENDING_TARGET_KD_APPROVAL", label: "Menunggu KD Penerima" },
      { value: "PENDING_ADVISOR_APPROVAL", label: "Menunggu QA" },
      { value: "PENDING_KP_APPROVAL", label: "Menunggu KP" },
      { value: "PENDING_PM_APPROVAL", label: "Menunggu PM" },
      { value: "APPROVED", label: "Approved" },
      { value: "REJECTED", label: "Rejected" },
      { value: "DONE", label: "Done" },
      { value: "CLOSED", label: "Closed" },
    ];

    const [[divisionRows], [unitRows]] = (await Promise.all([
      divisionQuery,
      unitQuery,
    ])) as [[ReferenceRow[], unknown], [ReferenceRow[], unknown]];

    return {
      units: unitRows.map((row) => ({ value: row.value, label: row.label })),
      divisions: divisionRows.map((row) => ({
        value: row.value,
        label: row.label,
      })),
      statuses: statusRows.map((row) => ({
        value: row.value,
        label: row.label,
      })),
    };
  }

  async create(
    params: { actorId: string; fromDivisionId: number },
    input: WoCreateRequest,
  ): Promise<{ woId: string; woIds?: string[] }> {
    const { operationKey: _operationKey, businessEventKey: _businessEventKey, ...document } = input;
    return this.command(params.actorId, input, "wo.create", { document: JSON.parse(JSON.stringify(document)), fromDivisionId: params.fromDivisionId }, async connection => {
      let masterPanelSnapshot: MasterPanelSnapshotRow | null = null;
      if (input.masterPanelId !== undefined && input.masterPanelId !== null) {
        const [masterPanelRows] = (await connection.query(
          `
            SELECT
              id,
              panel_name AS panelName,
              name_part AS namePart
            FROM master_panels
            WHERE id = ?
              AND car_id = ?
            LIMIT 1
          `,
          [input.masterPanelId, input.carId],
        )) as [MasterPanelSnapshotRow[], unknown];
        masterPanelSnapshot = masterPanelRows[0] ?? null;
        if (!masterPanelSnapshot) {
          throw new Error("WO_MASTER_PANEL_NOT_FOUND");
        }
      }

      const createItems =
        input.items && input.items.length > 0
          ? input.items
          : [
              {
                jobDetail: input.jobDetail || "",
                panelName: input.panelName,
                sectionName: null,
                panelCategory: null,
                addPanelToMaster: false,
                notes: input.notes,
                issueNote: input.issueNote,
                estimatedHours: input.estimatedHours,
              },
            ];

      if (createItems.some(item => item.addPanelToMaster)) throw new Error("WO_MASTER_PANEL_CREATE_DISABLED");

      const createdIds: string[] = [];

      for (const item of createItems) {
        const woId = randomUUID();
        const requestDate = new Date(`${input.requestDate}T00:00:00.000Z`);
        const month = String(requestDate.getUTCMonth() + 1).padStart(2, "0");
        const year = String(requestDate.getUTCFullYear());
        const sequenceKey = `WO:${year}-${month}`;
        await connection.execute(`INSERT INTO sm_document_sequences(sequence_key,next_value)
          SELECT ?,COALESCE(MAX(CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(wo_number,'/',2),'/',-1) AS UNSIGNED)),0)+1
          FROM sm_jobdesc_wo WHERE MONTH(request_date)=? AND YEAR(request_date)=?
          ON DUPLICATE KEY UPDATE sequence_key=sequence_key`, [sequenceKey, Number(month), Number(year)]);
        const [sequenceRows] = await connection.query<RowDataPacket[]>("SELECT next_value FROM sm_document_sequences WHERE sequence_key=? FOR UPDATE", [sequenceKey]);
        const sequence = String(sequenceRows[0]!.next_value).padStart(3,"0");
        await connection.execute("UPDATE sm_document_sequences SET next_value=next_value+1 WHERE sequence_key=?", [sequenceKey]);
        const woNumber = `WO/${sequence}/${month}/${year}`;

        const panelDisplay =
          item.sectionName?.trim() ||
          item.panelName?.trim() ||
          input.panelName?.trim() ||
          masterPanelSnapshot?.panelName ||
          masterPanelSnapshot?.namePart ||
          null;
        if (!panelDisplay) {
          throw new Error("WO_PANEL_REQUIRED");
        }

        await connection.execute(
          `
            INSERT INTO sm_jobdesc_wo (
              id,
              wo_number,
              request_date,
              car_id,
              master_panel_id,
              pic_id,
              from_div_id,
              to_div_id,
              panel_name,
              job_detail,
              estimated_hours,
              is_priority,
              status,
              acc_tracking,
              notes,
              issue_note,
              media_url,
              media_type,
              created_by
            ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'PENDING_TARGET_KD_APPROVAL', 0, ?, ?, ?, ?, ?)
          `,
          [
            woId,
            woNumber,
            input.requestDate,
            input.carId,
            input.masterPanelId ?? null,
            params.fromDivisionId,
            input.toDivisionId,
            panelDisplay,
            item.jobDetail,
            item.estimatedHours,
            input.isPriority ? 1 : 0,
            item.notes,
            item.issueNote ?? input.issueNote ?? null,
            item.mediaUrl ?? input.mediaUrl ?? null,
            item.mediaType ?? input.mediaType ?? null,
            params.actorId,
          ],
        );

        createdIds.push(woId);
      }

      return { woId: createdIds[0]!, woIds: createdIds };
    });
  }

  async update(woId: string, input: WoCreateRequest, actor?: ApprovalActor): Promise<{ woId: string }> {
    if (!actor || !input.expectedDocumentVersion) throw new Error("WO_COMMAND_IDENTITY_REQUIRED");
    const item = input.items?.[0];
    const panelName = item?.panelName?.trim() || input.panelName?.trim() || null;
    if (!panelName) throw new Error("WO_PANEL_REQUIRED");
    const { operationKey: _operationKey, businessEventKey: _businessEventKey, ...document } = input;
    return this.command(actor.employeeId, input, "wo.update", { woId, document: JSON.parse(JSON.stringify(document)) }, async connection => {
      await this.getApprovalAdapter().lock(connection, { subjectType: "WO", subjectId: woId }, actor);
      if (input.masterPanelId !== null && input.masterPanelId !== undefined) {
        const [panels] = await connection.query<RowDataPacket[]>("SELECT id FROM master_panels WHERE id=? AND car_id=? FOR UPDATE", [input.masterPanelId,input.carId]);
        if (!panels.length) throw new Error("WO_MASTER_PANEL_NOT_FOUND");
      }
    const [result] = await connection.execute(
      `
        UPDATE sm_jobdesc_wo
        SET request_date = ?,
            car_id = ?,
            to_div_id = ?,
            panel_name = ?,
            job_detail = ?,
            estimated_hours = ?,
            is_priority = ?,
            notes = ?,
            issue_note = ?,
            media_url = ?,
            media_type = ?,
            master_panel_id = ?,
            document_version = document_version + 1
        WHERE id = ? AND document_version = ? AND status IN ('OPEN', 'SUBMITTED', 'PENDING_TARGET_KD_APPROVAL')
      `,
      [
        input.requestDate,
        input.carId,
        input.toDivisionId,
        panelName,
        item?.jobDetail ?? input.jobDetail ?? null,
        item?.estimatedHours ?? input.estimatedHours ?? null,
        input.isPriority ? 1 : 0,
        item?.notes ?? input.notes ?? null,
        item?.issueNote ?? input.issueNote ?? null,
        item?.mediaUrl ?? input.mediaUrl ?? null,
        item?.mediaType ?? input.mediaType ?? null,
        input.masterPanelId ?? null,
        woId,
        input.expectedDocumentVersion!,
      ],
    );
      if ("affectedRows" in result && Number(result.affectedRows) === 0) throw new Error("WO_REVISION_REQUIRED");
      return { woId };
    }, `wo:update:${woId}:${input.expectedDocumentVersion}`);
  }

  async markDone(woId: string, input: WoCommandIdentity, actor: ApprovalActor): Promise<void> {
    if (!input.expectedDocumentVersion) throw new Error("WO_COMMAND_IDENTITY_REQUIRED");
    await this.command(actor.employeeId, input, "wo.done", { woId, version: input.expectedDocumentVersion }, async connection => {
      const locked = await this.getApprovalAdapter().lock(connection, { subjectType: "WO", subjectId: woId }, actor);
      if (locked.version !== input.expectedDocumentVersion) throw new Error("WO_REVISION_REQUIRED");
      if ((locked.document as { status: string }).status !== "APPROVED") throw new Error("INVALID_STATUS_TRANSITION");
      const [countdowns] = await connection.query<RowDataPacket[]>("SELECT id,status FROM sm_jobdesc_countdown WHERE ref_taks_id=? ORDER BY id FOR UPDATE", [woId]);
      if (!countdowns.length || !countdowns.some(row => row.status === "DONE")) throw new Error("COUNTDOWN_NOT_DONE");
      await connection.execute("UPDATE sm_jobdesc_wo SET status='DONE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='APPROVED'", [woId]);
      return { woId, status: "DONE" };
    }, `wo:done:${woId}:${input.expectedDocumentVersion}`);
  }

  async findById(params: WoMutationParams): Promise<WoRecord | null> {
    const pool = this.poolFactory();
    const connection = await pool.getConnection();

    try {
      const [rows] = (await connection.query(
        `
          ${buildWoSelectSql()}
          WHERE w.id = ?
          LIMIT 1
        `,
        [params.woId],
      )) as [WoRow[], unknown];
      const row = rows[0];
      if (!row) {
        return null;
      }

      const canAccess = await assertScopeAccess(connection, {
        employeeId: params.employeeId,
        scope: params.scope,
        carId: row.carId,
        fromDivisionId: row.fromDivisionId,
        toDivisionId: row.toDivisionId,
      });
      if (!canAccess) {
        return null;
      }

      return mapWoRow(row);
    } finally {
      connection.release();
    }
  }

  async updateStatus(_woId: string, _status: WoStatus, _input?: { actorId?: string; reason?: string | null }): Promise<void> {
    throw new Error("WO_TYPED_APPROVAL_REQUIRED");
  }

  async approveStage(
    _params: WoMutationParams,
    _options: { actorId: string; actorDivisionId: number | null; approvalRank: number | null; permissions: string[]; input: WoApproveRequest },
  ): Promise<{ status: WoStatus; linkedCountdownId: string | null } | null> {
    throw new Error("WO_TYPED_APPROVAL_REQUIRED");
  }

  getApprovalAdapter(): ApprovalSubjectAdapter {
    return {
      lock: async (connection, reference, actor) => {
        const [lockedRows] = await connection.query<RowDataPacket[]>(
          "SELECT id, document_version, created_by FROM sm_jobdesc_wo WHERE id = ? FOR UPDATE", [reference.subjectId],
        );
        if (!lockedRows.length) throw new Error("WO_NOT_FOUND");
        const [rows] = await connection.query<WoRow[]>(`${buildWoSelectSql()} WHERE w.id = ? LIMIT 1`, [reference.subjectId]);
        const row = rows[0];
        if (!row || !await assertScopeAccess(connection, { employeeId: actor.employeeId, scope: actor.scope,
          carId: row.carId, fromDivisionId: row.fromDivisionId, toDivisionId: row.toDivisionId })) throw new Error("WO_APPROVAL_FORBIDDEN");
        if (!lockedRows[0].created_by) throw new Error("APPROVAL_MAKER_REQUIRED");
        return { version: Number(lockedRows[0].document_version), makerId: String(lockedRows[0].created_by),
          document: { woId: row.woId, status: row.status, carId: row.carId, fromDivisionId: row.fromDivisionId, toDivisionId: row.toDivisionId,
            masterPanelId: row.masterPanelId, panelName: row.panelName, jobDetail: row.jobDetail,
            estimatedHours: row.estimatedHours === null ? null : String(row.estimatedHours), isPriority: Boolean(row.isPriority),
            requestDate: row.requestDate, notes: row.notes, issueNote: row.issueNote, mediaUrl: row.mediaUrl, mediaType: row.mediaType } };
      },
      policy: async (connection, _reference, locked) => {
        const row = locked.document as { carId: string; toDivisionId: number; status: string };
        if (["APPROVED", "REJECTED", "DONE", "CLOSED"].includes(row.status)) throw new Error("INVALID_STATUS_TRANSITION");
        const [actors] = await connection.query<RowDataPacket[]>(`SELECT DISTINCT e.employee_id AS employeeId,
          e.division_id AS divisionId, rp.approval_rank AS approvalRank, p.permission_code AS permission,
          sp.division_mode AS divisionMode, sp.division_ids_json AS divisionIds, sp.unit_mode AS unitMode, sp.unit_ids_json AS unitIds,
          EXISTS(SELECT 1 FROM employee_managed_divisions md WHERE md.employee_id=e.employee_id AND md.division_id=?) AS managesTarget,
          EXISTS(SELECT 1 FROM car_project_assignment ca WHERE ca.car_id=? AND ca.ended_at IS NULL AND ca.kp_id=e.employee_id) AS unitKp,
          EXISTS(SELECT 1 FROM sys_role_permissions gp JOIN sys_permissions g ON g.id=gp.permission_id
            WHERE gp.role_id=e.role_id AND g.permission_code=?) AS allUnits
          FROM sm_employee e JOIN sys_role_permissions r ON r.role_id=e.role_id JOIN sys_permissions p ON p.id=r.permission_id
          LEFT JOIN sys_role_profiles rp ON rp.role_id=e.role_id LEFT JOIN sys_role_scope_presets sp ON sp.role_id=e.role_id
          WHERE COALESCE(e.is_active,1)=1 AND p.permission_code IN (?,?,?) ORDER BY e.employee_id,p.permission_code`,
        [row.toDivisionId, row.carId, permissionCodes.viewAllUnits, permissionCodes.woApprove, permissionCodes.woApproveAdvisor, permissionCodes.woApprovePm]);
        const array = (value: unknown): unknown[] => {
          if (Array.isArray(value)) return value;
          if (typeof value === "string") { try { const parsed: unknown = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; } }
          return [];
        };
        const isGlobal = (a: RowDataPacket) => Number(a.allUnits)===1 || a.unitMode === "GLOBAL";
        const kd = actors.filter(a => a.permission === permissionCodes.woApprove && (isGlobal(a) || Number(a.divisionId) === row.toDivisionId || Number(a.managesTarget)===1 || a.divisionMode === "GLOBAL" || array(a.divisionIds).map(Number).includes(row.toDivisionId)));
        const kp = actors.filter(a => a.permission === permissionCodes.woApprove && Number(a.approvalRank) >= 3 && (isGlobal(a) || Number(a.unitKp)===1 || array(a.unitIds).includes(row.carId)));
        const stages: ApprovalPolicy["stages"] = [{ code: "PENDING_TARGET_KD_APPROVAL", permission: permissionCodes.woApprove, roleIds: [], employeeIds: kd.map(a => String(a.employeeId)), requiredCount: 1 }];
        if (await hasAdvisorForDivision(connection, row.toDivisionId)) stages.push({ code: WO_ADVISOR_STATUS, permission: permissionCodes.woApproveAdvisor, roleIds: [], employeeIds: actors.filter(a => a.permission === permissionCodes.woApproveAdvisor).map(a => String(a.employeeId)), requiredCount: 1 });
        stages.push({ code: WO_KP_STATUS, permission: permissionCodes.woApprove, roleIds: [], employeeIds: kp.map(a => String(a.employeeId)), requiredCount: 1 },
          { code: WO_PM_STATUS, permission: permissionCodes.woApprovePm, roleIds: [], employeeIds: actors.filter(a => a.permission === permissionCodes.woApprovePm).map(a => String(a.employeeId)), requiredCount: 1 });
        const policy = { version: "wo-existing-policy-v1", makerChecker: true, stages };
        if (stages.some(stage => !stage.employeeIds.length)) throw new Error("APPROVAL_POLICY_NOT_CONFIGURED");
        return { ...policy, hash: documentHash(policy) };
      },
      authorizeDecision: async (connection, _reference, actor, stage) => {
        const current = await currentBusinessActor(connection, this.transactionEnv ?? getApiEnv(), actor.employeeId);
        if (!current.permissions.includes(stage.permission) || !stage.employeeIds.includes(actor.employeeId) && !stage.roleIds.includes(current.roleId)) throw new Error("APPROVAL_ACTOR_REVOKED");
      },
      prepareDecision: async (run, _actor, raw, decision) => {
        const input = (raw ?? {}) as Partial<WoApproveRequest> & { reason?: string };
        const data = { ...run.stageData };
        if (decision !== "REJECTED" && !input.reason && run.policy.stages[run.stageIndex]?.code === "PENDING_TARGET_KD_APPROVAL") {
          if (!input.picId || !input.estimatedHours || input.estimatedHours <= 0) throw new Error("MISSING_KD_ASSIGNMENT");
          data.picId = input.picId;
        }
        if (input.estimatedHours !== undefined && input.estimatedHours !== null) {
          if (input.estimatedHours > 72) throw new Error("MISSING_KD_ASSIGNMENT");
          data.estimatedHours = formatQuantity(parseQuantity(String(input.estimatedHours)));
          if (parseQuantity(String(data.estimatedHours)) <= 0n) throw new Error("MISSING_KD_ASSIGNMENT");
        }
        if (input.notes?.trim()) data.notes = [...(Array.isArray(data.notes) ? data.notes : []), input.notes.trim()];
        if (input.reason?.trim()) data.rejectReason = input.reason.trim();
        return data;
      },
      projectDocument: (document, data) => ({ ...(document as Record<string, unknown>), approvalAssignment: data }),
      onFinal: (connection, reference, decision, actor, data) => this.applyFinalApproval(connection, reference.subjectId, decision, actor, data ?? {}),
    };
  }

  async applyFinalApproval(connection: PoolConnection, woId: string, decision: "APPROVED" | "REJECTED", actor: ApprovalActor, stageData: Record<string, unknown>) {
    const [rows] = await connection.query<WoRow[]>(`${buildWoSelectSql()} WHERE w.id = ? LIMIT 1`, [woId]);
    const row = rows[0];
    if (!row) throw new Error("WO_NOT_FOUND");
    if (["APPROVED", "DONE", "CLOSED", "REJECTED"].includes(row.status ?? "")) throw new Error("INVALID_STATUS_TRANSITION");
    const notes = [...(Array.isArray(stageData.notes) ? stageData.notes : []), ...(decision === "REJECTED" && typeof stageData.rejectReason === "string" ? [stageData.rejectReason] : [])].join(" | ") || null;
    const noteSql = notes ? ", notes = CONCAT(COALESCE(notes,''), IF(notes IS NULL OR notes = '', '', ' | '), ?)" : "";
    const noteParams = notes ? [notes] : [];
    if (decision === "REJECTED") {
      await connection.execute(`UPDATE sm_jobdesc_wo SET status='REJECTED',approver_id=?,updated_at=CURRENT_TIMESTAMP ${noteSql} WHERE id=?`, [actor.employeeId, ...noteParams, woId]);
      return { status: "REJECTED", linkedCountdownId: null };
    }
    if (typeof stageData.picId !== "string" || !stageData.picId) throw new Error("MISSING_KD_ASSIGNMENT");
    if (!actor.permissions.includes(permissionCodes.woApprovePm)) throw new Error("WO_APPROVAL_FORBIDDEN");
    const [picRows] = await connection.query<RowDataPacket[]>("SELECT employee_id FROM sm_employee WHERE employee_id=? AND COALESCE(is_active,1)=1 FOR UPDATE", [stageData.picId]);
    if (!picRows.length) throw new Error("MISSING_KD_ASSIGNMENT");
        const rawHours = stageData.estimatedHours ?? row.estimatedHours;
        const targetHours = formatQuantity(parseQuantity(String(rawHours)));
        if (parseQuantity(targetHours) <= 0n) throw new Error("MISSING_KD_ASSIGNMENT");
        if (!row.carId || row.toDivisionId === null) throw new Error("WO_PARENT_REQUIRED");
        const [unitRows] = await connection.query<RowDataPacket[]>(
          "SELECT id FROM cars WHERE id = ? FOR UPDATE", [row.carId],
        );
        if (!unitRows.length) throw new Error("WO_PARENT_REQUIRED");

        const [existingRows] = (await connection.query(
          `
            SELECT id AS coreId
            FROM sm_jobdesc_countdown
            WHERE ref_taks_id = ?
            ORDER BY created_at DESC
            LIMIT 1 FOR UPDATE
          `,
          [woId],
        )) as [ExistingCountdownRow[], unknown];
        let linkedCountdownId = existingRows[0]?.coreId ?? null;

        if (!linkedCountdownId) {
          let panelId = row.masterPanelId ?? null;
          if (panelId !== null) {
            const [panels] = await connection.query<RowDataPacket[]>(
              "SELECT id FROM master_panels WHERE id = ? AND car_id = ? FOR UPDATE", [panelId, row.carId],
            );
            if (!panels.length) throw new Error("WO_MASTER_PANEL_NOT_FOUND");
            panelId = Number(panels[0]!.id);
          }
          linkedCountdownId = randomUUID();
          const sectionName = row.panelName
            ? `WO: ${row.panelName} - ${row.woNumber}`
            : `WO: ${row.woNumber}`;
          const deadlineDate =
            row.requestDate || new Date().toISOString().slice(0, 10);

          await connection.execute(
            `
              INSERT INTO sm_jobdesc_countdown (
                id,
                car_id,
                division_id,
                task_category,
                ref_taks_id,
                panel_id,
                work_description,
                target_hours_initial,
                target_hours,
                remaining_hours,
                status,
                start_date,
                deadline_date,
                temuan_awal,
                keterangan,
                user_update
              ) VALUES (?, ?, ?, 'WO', ?, ?, ?, ?, ?, ?, 'PLAN', CURRENT_DATE, ?, ?, ?, ?)
            `,
            [
              linkedCountdownId,
              row.carId,
              row.toDivisionId,
              woId,
              panelId,
              sectionName,
              targetHours,
              targetHours,
              targetHours,
              deadlineDate,
              row.issueNote,
              row.jobDetail,
              actor.employeeId,
            ],
          );

          const [budgetRows] = await connection.query<RowDataPacket[]>(
            "SELECT id FROM sm_unit_budgets WHERE car_id = ? AND division_id = ? LIMIT 2 FOR UPDATE",
            [row.carId, row.toDivisionId],
          );
          if (budgetRows.length > 1) throw new Error("WO_BUDGET_AMBIGUOUS");
          if (budgetRows[0]) {
            await connection.execute(
              "UPDATE sm_unit_budgets SET kd_allocated_hours = COALESCE(kd_allocated_hours, 0) + CAST(? AS DECIMAL(18,6)), updated_at = CURRENT_TIMESTAMP WHERE id = ?",
              [String(targetHours), budgetRows[0].id],
            );
          } else {
            await connection.execute(
              "INSERT INTO sm_unit_budgets (id, car_id, division_id, kd_allocated_hours) VALUES (?, ?, ?, CAST(? AS DECIMAL(18,6)))",
              [randomUUID(), row.carId, row.toDivisionId, String(targetHours)],
            );
          }
        }

        await connection.execute(
          `
            UPDATE sm_jobdesc_wo
            SET
              status = 'APPROVED',
              estimated_hours = ?,
              approval_date = CURRENT_TIMESTAMP,
              approver_id = ?,
              pic_id = ?,
              updated_at = CURRENT_TIMESTAMP
              ${noteSql}
            WHERE id = ?
          `,
          [targetHours, actor.employeeId, stageData.picId, ...noteParams, woId],
        );

    return { status: "APPROVED", linkedCountdownId };
  }

  async findLinkedCountdowns(woId: string): Promise<WoLinkedCountdown[]> {
    const pool = this.poolFactory();
    const [rows] = (await pool.query(
      `
        SELECT
          ctd.id AS coreId,
          ctd.division_id AS divisionId,
          COALESCE(d.name, '-') AS divisionName,
          COALESCE(ctd.status, 'PLAN') AS status,
          DATE_FORMAT(ctd.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
        FROM sm_jobdesc_countdown ctd
        LEFT JOIN sm_divisi d ON d.id = ctd.division_id
        WHERE ctd.ref_taks_id = ?
        ORDER BY ctd.created_at DESC, ctd.id DESC
      `,
      [woId],
    )) as [LinkedCountdownRow[], unknown];

    return rows.map((row) => ({
      coreId: row.coreId,
      divisionId: row.divisionId,
      divisionName: row.divisionName ?? "-",
      status: row.status ?? "PLAN",
      createdAt: row.createdAt ?? "",
    }));
  }
}
