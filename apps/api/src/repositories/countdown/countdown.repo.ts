import type { AuthScope } from "@smsystem/contracts/auth";
import { assertUnitAcceptsNewWork } from "@/db/unit-work-guard";
import type { GridFilter } from "@smsystem/contracts/grid";
import type {
  CountdownBoardRow,
  CountdownBatchCreateRequest,
  CountdownCreateRequest,
  CountdownDetail,
  CountdownImportResult,
  CountdownRevisionDecision,
  CountdownRevisionHistoryEntry,
  CountdownRevisionRequest,
  CountdownTemplateRow,
  CountdownTargetReduction,
  CountdownTargetReductionResult,
} from "@smsystem/contracts/countdown";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { randomUUID } from "node:crypto";
import { getMySqlPool } from "@/db/mysql";
import type { CountdownGridQuery } from "@/services/countdown/query";
import { _build_workday_alias } from "@/services/shared/workday-alias";
import { runBusinessTransaction, type TransactionEnv } from "@/services/transactions/business-transaction";
import { getApiEnv } from "@/config/env";

interface CountdownBoardRowPacket extends RowDataPacket {
  countdownId: string;
  carId: string;
  unitName: string;
  customerName: string | null;
  divisionId: number | null;
  divisionName: string | null;
  panelId: number | null;
  findingId?: string | null;
  panelName: string | null;
  componentName: string | null;
  sectionName: string | null;
  workDescription: string | null;
  taskCategory: string;
  prerequisiteCoreId: string | null;
  refWoId: string | null;
  picPlan: string | null;
  picName: string | null;
  requiredGrade: string | null;
  kpName: string | null;
  kdName: string | null;
  note: string | null;
  temuanAwal: string | null;
  keterangan: string | null;
  jobTypeId: string | null;
  jobTypeName: string | null;
  targetHoursInitial: number;
  timeExtensionHours: number;
  timeReductionHours: number;
  targetHoursRevised: number;
  totalActualHours: number;
  remainingHours: number;
  overrunHours: number;
  actualProgressPercent: number;
  status: string;
  extensionRequestStatus: "REQUESTED" | "MO_REVIEW" | "APPROVED" | "REJECTED" | null;
  requestedExtensionHours: number;
  requestedDeadline: string | null;
  revisionReason: string | null;
  countRevision: number;
  startDate: string | null;
  deadlineDate: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  isOverdue: number | boolean;
}

interface CountdownDetailRowPacket extends RowDataPacket {
  countdownId: string;
  carId: string;
  unitName: string;
  customerName: string | null;
  divisionId: number | null;
  divisionName: string | null;
  panelId: number | null;
  findingId?: string | null;
  panelName: string | null;
  componentName: string | null;
  sectionName: string | null;
  workDescription: string | null;
  taskCategory: string;
  prerequisiteCoreId: string | null;
  refWoId: string | null;
  picPlan: string | null;
  picName: string | null;
  requiredGrade: string | null;
  kpName: string | null;
  kdName: string | null;
  note: string | null;
  temuanAwal: string | null;
  keterangan: string | null;
  jobTypeId: string | null;
  jobTypeName: string | null;
  targetHoursInitial: number;
  timeExtensionHours: number;
  timeReductionHours: number;
  targetHoursRevised: number;
  totalActualHours: number;
  remainingHours: number;
  overrunHours: number;
  actualProgressPercent: number;
  status: string;
  extensionRequestStatus: "REQUESTED" | "MO_REVIEW" | "APPROVED" | "REJECTED" | null;
  requestedExtensionHours: number;
  requestedDeadline: string | null;
  revisionReason: string | null;
  countRevision: number;
  startDate: string | null;
  deadlineDate: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  isOverdue: number | boolean;
}

interface CountdownEntryRowPacket extends RowDataPacket {
  detailId: string;
  actualId: string | null;
  entryType: string;
  employeeId: string | null;
  employeeName: string;
  employeeRole: string | null;
  employeeGrade: string | null;
  instruction: string | null;
  planNotes: string | null;
  workDate: string;
  startTime: string;
  finishTime: string;
  billedHours: number | null;
  rawDurationHours?: number | null;
  progressPercent: number;
  taskStatus: string;
  dailyNotes: string | null;
}

interface CountdownEntryPhotoRowPacket extends RowDataPacket {
  actualId: string;
  photoId: string;
  type: "BEFORE" | "PROCESS" | "AFTER" | "DEFECT";
  url: string;
  caption: string | null;
  uploader: string | null;
  time: string;
}

interface CountdownRevisionHistoryRowPacket extends RowDataPacket,
  Omit<CountdownRevisionHistoryEntry, "oldTargetHours" | "newTargetHours" | "deltaHours"> {
  oldTargetHours: number | string | null;
  newTargetHours: number | string | null;
  deltaHours: number | string | null;
}

interface CountdownMetaRowPacket extends RowDataPacket {
  total: number;
}

interface CountdownRevisionRowPacket extends RowDataPacket {
  countdownId: string;
  carId: string;
  divisionId: number;
  status: string;
  extensionRequestStatus: string | null;
  timeExtensionHours: number;
  targetHoursInitial: number;
  targetHours: number | null;
  targetHoursRevised: number | null;
  totalActualHours: number;
  deadlineDate: string | null;
  picPlan: string | null;
  requiredGrade: string | null;
  revisionReason: string | null;
}

interface ValidationPacket extends RowDataPacket {
  id: string;
}

interface ReferenceOptionRow extends RowDataPacket {
  value: string | number;
  label: string;
  carId?: string | null;
  section?: string | null;
  category?: string | null;
  code?: string | null;
  parentId?: number | null;
  parentName?: string | null;
  parentCode?: string | null;
  divisionId?: number | null;
  divisionName?: string | null;
  divisionParentId?: number | null;
  divisionParentName?: string | null;
  divisionParentCode?: string | null;
}

interface ScopeParams {
  employeeId: string;
  scope: AuthScope;
}

interface CountdownBoardParams extends ScopeParams {
  query: CountdownGridQuery;
}

interface ImportRowInput extends CountdownTemplateRow {
  rowNumber: number;
}

export interface CountdownReferenceOptions {
  divisions: Array<{
    label: string;
    value: string;
    code?: string | null;
    parentId?: number | null;
    parentName?: string | null;
    parentCode?: string | null;
  }>;
  units: Array<{ label: string; value: string }>;
  panels: Array<{
    label: string;
    value: string;
    carId?: string | null;
    section?: string | null;
    category?: string | null;
  }>;
  sections?: Array<{ label: string; value: string }>;
  jobTypes: Array<{
    label: string;
    value: string;
    divisionId?: number | null;
    divisionName?: string | null;
    divisionParentId?: number | null;
    divisionParentName?: string | null;
    divisionParentCode?: string | null;
  }>;
  employees: Array<{
    label: string;
    value: string;
    divisionId?: number | null;
    grade?: string | null;
  }>;
  grades: Array<{ label: string; value: string }>;
  taskCategories?: Array<{ label: string; value: string }>;
}

function toBoolean(value: unknown): boolean {
  return value === 1 || value === true || value === "1";
}

function toNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).trim();
  return text || null;
}

function toStringValue(value: unknown, fallback = ""): string {
  const text = toNullableString(value);
  return text ?? fallback;
}

function buildScopeWhereClause(
  scope: AuthScope,
  employeeId: string,
  params: unknown[],
  alias = "cd",
): string {
  if (scope.canViewAllUnits) {
    return "";
  }

  const clauses: string[] = [];

  if (scope.canViewAssignedUnits) {
    clauses.push(
      `EXISTS (
        SELECT 1
        FROM car_project_assignment cpa_scope
        WHERE cpa_scope.car_id = ${alias}.car_id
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
      `(
        ${alias}.division_id IN (${scope.divisionIds.map(() => "?").join(", ")})
        OR EXISTS (
          SELECT 1
          FROM sm_divisi selected_division
          WHERE selected_division.id IN (${scope.divisionIds.map(() => "?").join(", ")})
            AND selected_division.parent_id = ${alias}.division_id
        )
      )`,
    );
    params.push(...scope.divisionIds, ...scope.divisionIds);
  }

  if (scope.unitIds.length > 0) {
    params.push(...scope.unitIds);
    clauses.push(`${alias}.car_id IN (${scope.unitIds.map(() => "?").join(", ")})`);
  }

  if (clauses.length === 0) {
    return "1 = 0";
  }

  return `(${clauses.join(" OR ")})`;
}

const NUMERIC_FILTER_OPERATORS: Partial<Record<GridFilter["operator"], string>> = {
  eq: "=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
};

const COUNTDOWN_REVISION_STATUS_SQL = `CASE
  WHEN cr.approval_status = 'REQUESTED' AND cr.reference_type = 'MO_REVIEW' THEN 'MO_REVIEW'
  ELSE cr.approval_status
END`;

const LATEST_COUNTDOWN_REVISION_STATUS_SQL = `(
  SELECT ${COUNTDOWN_REVISION_STATUS_SQL}
  FROM sm_jobdesc_countdown_revisions cr
  WHERE cr.countdown_id = cd.id
  ORDER BY cr.created_at DESC, cr.id DESC
  LIMIT 1
)`;

const COUNTDOWN_VALUE_COLUMNS: Record<string, string> = {
  unitName: "c.unit_name", componentName: "mp.component_name", panelName: "COALESCE(mp.panel_name, mp.name_part)",
  divisionName: "sd.name", jobTypeName: "COALESCE(mjt.job_name, cd.work_description)", picName: "COALESCE(pic.full_name, cd.pic_plan)",
  sectionName: "mp.panel_name", requiredGrade: "cd.required_grade", taskCategory: "cd.task_category",
  status: "COALESCE(cd.status, 'PLAN')", startDate: "DATE_FORMAT(cd.start_date, '%Y-%m-%d')", deadlineDate: "DATE_FORMAT(cd.deadline_date, '%Y-%m-%d')",
  targetHoursRevised: "ROUND(COALESCE(cd.target_hours, cd.target_hours_initial, 0), 2)", totalActualHours: "ROUND(COALESCE(cd.total_actual_hours, 0), 2)",
  remainingHours: "ROUND(GREATEST(COALESCE(cd.remaining_hours, COALESCE(cd.target_hours, cd.target_hours_initial, 0) - COALESCE(cd.total_actual_hours, 0)), 0), 2)",
  actualProgressPercent: "ROUND(COALESCE(cd.actual_progress_percent, 0), 2)",
};
const COUNTDOWN_NUMBER_VALUE_FIELDS = new Set(["targetHoursRevised", "totalActualHours", "remainingHours", "actualProgressPercent"]);
function countdownValueExpression(field: string): string {
  const column = COUNTDOWN_VALUE_COLUMNS[field];
  if (typeof column !== "string") throw new Error("INVALID_FILTER_FIELD");
  return COUNTDOWN_NUMBER_VALUE_FIELDS.has(field) ? column : `UPPER(COALESCE(CAST(${column} AS CHAR), ''))`;
}

function buildFilterClauses(query: CountdownGridQuery, params: unknown[]): string[] {
  const clauses: string[] = [];
  // Unit dan divisi bisa dikirim beberapa kali (scope KP/KD), jadi digabung sebagai OR.
  const unitIds: string[] = [];
  const divisionIds: string[] = [];
  const hourColumns: Record<string, string> = {
    targetHoursRevised: "ROUND(COALESCE(cd.target_hours, cd.target_hours_initial, 0), 2)",
    totalActualHours: "ROUND(COALESCE(cd.total_actual_hours, 0), 2)",
    remainingHours: "ROUND(GREATEST(COALESCE(cd.remaining_hours, COALESCE(cd.target_hours, cd.target_hours_initial, 0) - COALESCE(cd.total_actual_hours, 0)), 0), 2)",
  };
  const textColumns: Record<string, string> = {
    unitName: "c.unit_name",
    componentName: "COALESCE(mp.component_name, '')",
    panelName: "COALESCE(mp.panel_name, mp.name_part, '')",
    divisionName: "COALESCE(sd.name, '')",
    jobTypeName: "COALESCE(mjt.job_name, cd.work_description, '')",
    picName: "COALESCE(pic.full_name, cd.pic_plan, '')",
    requiredGrade: "COALESCE(cd.required_grade, '')",
    startDate: "DATE_FORMAT(cd.start_date, '%Y-%m-%d')",
    deadlineDate: "DATE_FORMAT(cd.deadline_date, '%Y-%m-%d')",
    status: "REPLACE(COALESCE(cd.status, ''), '_', ' ')",
  };

  if (query.search) {
    const value = `%${query.search}%`;
    const hours = Object.values(hourColumns);
    const fields = [
      ...(query.filters.some((filter) => filter.field === "unitId") ? [] : ["c.unit_name", "cd.car_id"]),
      "COALESCE(c.customer_name, '')",
      "COALESCE(cd.work_description, '')",
      "COALESCE(mp.component_name, '')",
      "COALESCE(mp.panel_name, '')",
      "COALESCE(mp.name_part, '')",
      "COALESCE(mjt.job_name, '')",
      "COALESCE(cd.temuan_awal, '')",
      "COALESCE(cd.keterangan, '')",
      "COALESCE(pic.full_name, cd.pic_plan, '')",
      "COALESCE(cd.task_category, '')",
      "COALESCE(cd.status, '')",
      "REPLACE(COALESCE(cd.status, ''), '_', ' ')",
      "COALESCE(sd.name, '')",
      "COALESCE(cd.required_grade, '')",
      "COALESCE(cd.pic_plan, '')",
      "DATE_FORMAT(cd.start_date, '%Y-%m-%d')",
      "DATE_FORMAT(cd.deadline_date, '%Y-%m-%d')",
      "CAST(COALESCE(cd.actual_progress_percent, 0) AS CHAR)",
      ...hours.map((field) => `CAST(${field} AS CHAR)`),
    ];
    const predicates = fields.map((field) => `${field} LIKE ?`);
    params.push(...fields.map(() => value));
    const duration = /^(\d+):([0-5]\d)$/u.exec(query.search);
    if (duration) {
      const minutes = Number(duration[1]) * 60 + Number(duration[2]);
      if (Number.isSafeInteger(minutes)) {
        predicates.push(...hours.map((field) => `ROUND(${field} * 60) = ?`));
        params.push(...hours.map(() => minutes));
      }
    }
    clauses.push(`(${predicates.join(" OR ")})`);
  }

  for (const filter of query.filters) {
    if (filter.operator === "in" || filter.operator === "notIn") {
      const values = JSON.parse(filter.value) as string[];
      const expression = countdownValueExpression(filter.field);
      if (values.length === 0) { clauses.push(filter.operator === "in" ? "1 = 0" : "1 = 1"); continue; }
      const selected = COUNTDOWN_NUMBER_VALUE_FIELDS.has(filter.field) ? values.map(Number) : values.map(value => value.toLocaleUpperCase("id-ID"));
      if (selected.some(value => typeof value === "number" && !Number.isFinite(value))) { clauses.push("1 = 0"); continue; }
      clauses.push(`${expression} ${filter.operator === "in" ? "IN" : "NOT IN"} (${values.map(() => "?").join(", ")})`);
      params.push(...selected);
      continue;
    }
    if (filter.field === "extensionRequestStatus") {
      const operator = filter.operator === "contains" ? "LIKE" : NUMERIC_FILTER_OPERATORS[filter.operator];
      if (operator) {
        clauses.push(`${LATEST_COUNTDOWN_REVISION_STATUS_SQL} ${operator} ?${filter.operator === "contains" ? " ESCAPE '!'" : ""}`);
        params.push(filter.operator === "contains"
          ? `%${filter.value.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_")}%`
          : filter.value);
      }
      continue;
    }
    if (filter.operator === "contains" && textColumns[filter.field]) {
      const value = filter.field === "status" ? filter.value.replaceAll("_", " ") : filter.value;
      clauses.push(`${textColumns[filter.field]} LIKE ? ESCAPE '!'`);
      params.push(`%${value.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_")}%`);
      continue;
    }
    if (hourColumns[filter.field]) {
      const duration = /^(\d+):([0-5]\d)$/u.exec(filter.value);
      const minutes = duration ? Number(duration[1]) * 60 + Number(duration[2]) : filter.value.includes(":") ? Number.NaN : Math.round(Number(filter.value) * 60);
      const operator = NUMERIC_FILTER_OPERATORS[filter.operator];
      if (operator && Number.isSafeInteger(minutes) && minutes >= 0) {
        clauses.push(`ROUND(${hourColumns[filter.field]} * 60) ${operator} ?`);
        params.push(minutes);
      } else clauses.push("1 = 0");
      continue;
    }
    if (filter.field === "status") {
      clauses.push("cd.status = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "taskCategory") {
      clauses.push("cd.task_category = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "divisionId") {
      divisionIds.push(filter.value);
      continue;
    }

    if (filter.field === "unitId") {
      unitIds.push(filter.value);
      continue;
    }

    if (filter.field === "panelId") {
      const panelId = Number.parseInt(filter.value, 10);
      if (Number.isFinite(panelId) && panelId > 0) {
        clauses.push("cd.panel_id = ?");
        params.push(panelId);
      }
      continue;
    }

    if (filter.field === "sectionName") {
      clauses.push("mp.panel_name LIKE ?");
      params.push(`%${filter.value}%`);
      continue;
    }

    if (filter.field === "jobTypeId") {
      clauses.push("cd.job_type_id = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "picPlan") {
      clauses.push("cd.pic_plan = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "requiredGrade") {
      clauses.push("cd.required_grade = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "deadlineDate") {
      const operator = NUMERIC_FILTER_OPERATORS[filter.operator];
      if (operator) {
        clauses.push(`cd.deadline_date ${operator} ?`);
        params.push(filter.value);
      }
      continue;
    }

    if (filter.field === "actualProgressPercent") {
      const operator = NUMERIC_FILTER_OPERATORS[filter.operator];
      const value = Number(filter.value);
      if (operator && Number.isFinite(value)) {
        clauses.push(`COALESCE(cd.actual_progress_percent, 0) ${operator} ?`);
        params.push(value);
      }
      continue;
    }
  }

  if (unitIds.length > 0) {
    clauses.push(`cd.car_id IN (${unitIds.map(() => "?").join(", ")})`);
    params.push(...unitIds);
  }

  if (divisionIds.length > 0) {
    clauses.push(`(${divisionIds
      .map(() => `(
        cd.division_id = ?
        OR EXISTS (
          SELECT 1
          FROM sm_divisi selected_division
          WHERE selected_division.id = ?
            AND selected_division.parent_id = cd.division_id
        )
      )`)
      .join(" OR ")})`);
    for (const divisionId of divisionIds) {
      params.push(divisionId, divisionId);
    }
  }

  return clauses;
}

function mapReferenceOption(row: ReferenceOptionRow): { label: string; value: string } {
  return {
    label: String(row.label),
    value: String(row.value),
  };
}

function mapPanelReference(row: ReferenceOptionRow): CountdownReferenceOptions["panels"][number] {
  return {
    label: String(row.label),
    value: String(row.value),
    carId: row.carId ?? null,
    section: row.section ?? null,
    category: row.category ?? null,
  };
}

function mapDivisionReference(row: ReferenceOptionRow): CountdownReferenceOptions["divisions"][number] {
  return {
    label: String(row.label),
    value: String(row.value),
    code: row.code ?? null,
    parentId: row.parentId ?? null,
    parentName: row.parentName ?? null,
    parentCode: row.parentCode ?? null,
  };
}

function mapJobTypeReference(row: ReferenceOptionRow): CountdownReferenceOptions["jobTypes"][number] {
  return {
    label: String(row.label),
    value: String(row.value),
    divisionId: row.divisionId ?? null,
    divisionName: row.divisionName ?? null,
    divisionParentId: row.divisionParentId ?? null,
    divisionParentName: row.divisionParentName ?? null,
    divisionParentCode: row.divisionParentCode ?? null,
  };
}

async function checkAllowedJobType(
  connection: Pick<PoolConnection, "query">,
  jobTypeId: string,
  divisionId: number,
): Promise<boolean> {
  const [rows] = await connection.query<ValidationPacket[]>(
    `
      SELECT mjt.id
      FROM master_job_types mjt
      LEFT JOIN sm_divisi selected_division ON selected_division.id = ?
      WHERE mjt.id = ?
        AND (
          mjt.division_id IS NULL
          OR mjt.division_id = ?
          OR mjt.division_id = selected_division.parent_id
        )
      LIMIT 1
    `,
    [divisionId, jobTypeId, divisionId],
  );

  return rows.length > 0;
}

async function resolveWorkDivisionId(
  connection: Pick<PoolConnection, "query">,
  divisionId: number,
): Promise<number> {
  const [rows] = await connection.query<Array<RowDataPacket & { workDivisionId: number }>>(
    `
      SELECT COALESCE(parent_id, id) AS workDivisionId
      FROM sm_divisi
      WHERE id = ?
      LIMIT 1
    `,
    [divisionId],
  );

  return rows[0]?.workDivisionId ?? divisionId;
}

function buildOrderBy(sortBy: CountdownGridQuery["sortBy"], direction: "asc" | "desc"): string {
  const columnMap: Record<CountdownGridQuery["sortBy"], string> = {
    updatedAt: "cd.updated_at",
    createdAt: "cd.created_at",
    unitName: "c.unit_name",
    componentName: "componentName",
    panelName: "panelName",
    jobTypeName: "jobTypeName",
    requiredGrade: "cd.required_grade",
    picName: "picName",
    targetHoursRevised: "targetHoursRevised",
    totalActualHours: "totalActualHours",
    startDate: "cd.start_date",
    divisionName: "sd.name",
    sectionName: "mp.panel_name",
    taskCategory: "cd.task_category",
    status: "cd.status",
    deadlineDate: "cd.deadline_date",
    remainingHours: "remainingHours",
    actualProgressPercent: "COALESCE(cd.actual_progress_percent, 0)",
  };

  return `${columnMap[sortBy]} ${direction.toUpperCase()}, c.unit_name ASC, cd.updated_at DESC, cd.id ASC`;
}

function countdownFromSql(): string {
  return `
    FROM sm_jobdesc_countdown cd
    JOIN cars c ON c.id = cd.car_id
    LEFT JOIN sm_divisi sd ON sd.id = cd.division_id
    LEFT JOIN master_panels mp ON mp.id = cd.panel_id AND (mp.car_id IS NULL OR mp.car_id = cd.car_id)
    LEFT JOIN master_job_types mjt ON mjt.id = cd.job_type_id
    LEFT JOIN (
      SELECT car_id, MAX(kp_id) AS kp_id, MAX(kd_id) AS kd_id
      FROM car_project_assignment
      WHERE ended_at IS NULL
      GROUP BY car_id
    ) cpa ON cpa.car_id = cd.car_id
    LEFT JOIN sm_employee kp ON kp.employee_id = cpa.kp_id
    LEFT JOIN sm_employee kd ON kd.employee_id = cpa.kd_id
    LEFT JOIN sm_employee pic ON pic.employee_id = cd.pic_plan
  `;
}

function countdownSelectSql(): string {
  return `
    SELECT
      cd.id AS countdownId,
      cd.car_id AS carId,
      c.unit_name AS unitName,
      c.customer_name AS customerName,
      cd.division_id AS divisionId,
      sd.name AS divisionName,
      cd.panel_id AS panelId,
      cd.finding_id AS findingId,
      COALESCE(NULLIF(mp.name_part, ''), mp.panel_name) AS panelName,
      NULLIF(TRIM(mp.component_name), '') AS componentName,
      mp.panel_name AS sectionName,
      cd.work_description AS workDescription,
      cd.task_category AS taskCategory,
      cd.prerequisite_core_id AS prerequisiteCoreId,
      cd.ref_taks_id AS refWoId,
      cd.pic_plan AS picPlan,
      pic.full_name AS picName,
      cd.required_grade AS requiredGrade,
      kp.full_name AS kpName,
      kd.full_name AS kdName,
      cd.keterangan AS note,
      cd.temuan_awal AS temuanAwal,
      cd.keterangan AS keterangan,
      cd.job_type_id AS jobTypeId,
      mjt.job_name AS jobTypeName,
      ROUND(COALESCE(cd.target_hours_initial, 0), 2) AS targetHoursInitial,
      ROUND(COALESCE((
        SELECT SUM(cr.delta_hours)
        FROM sm_jobdesc_countdown_revisions cr
        WHERE cr.countdown_id = cd.id
          AND cr.approval_status = 'APPROVED'
          AND cr.revision_type = 'EXTENSION'
          AND cr.delta_hours > 0
      ), 0), 2) AS timeExtensionHours,
      ROUND(COALESCE((
        SELECT SUM(ABS(cr.delta_hours))
        FROM sm_jobdesc_countdown_revisions cr
        WHERE cr.countdown_id = cd.id
          AND cr.approval_status = 'APPROVED'
          AND cr.revision_type = 'REDUCTION'
          AND cr.delta_hours < 0
      ), 0), 2) AS timeReductionHours,
      ROUND(COALESCE(cd.target_hours, cd.target_hours_initial, 0), 2) AS targetHoursRevised,
      ROUND(COALESCE(cd.total_actual_hours, 0), 2) AS totalActualHours,
      ROUND(GREATEST(COALESCE(cd.remaining_hours, COALESCE(cd.target_hours, cd.target_hours_initial, 0) - COALESCE(cd.total_actual_hours, 0)), 0), 2) AS remainingHours,
      ROUND(GREATEST(COALESCE(cd.total_actual_hours, 0) - COALESCE(cd.target_hours, cd.target_hours_initial, 0), 0), 2) AS overrunHours,
      ROUND(COALESCE(cd.actual_progress_percent, 0), 2) AS actualProgressPercent,
      COALESCE(cd.status, 'PLAN') AS status,
      ${LATEST_COUNTDOWN_REVISION_STATUS_SQL} AS extensionRequestStatus,
      ROUND(GREATEST(COALESCE((
        SELECT cr.delta_hours
        FROM sm_jobdesc_countdown_revisions cr
        WHERE cr.countdown_id = cd.id
        ORDER BY cr.created_at DESC, cr.id DESC
        LIMIT 1
      ), 0), 0), 2) AS requestedExtensionHours,
      DATE_FORMAT((
        SELECT cr.new_deadline_date
        FROM sm_jobdesc_countdown_revisions cr
        WHERE cr.countdown_id = cd.id
        ORDER BY cr.created_at DESC, cr.id DESC
        LIMIT 1
      ), '%Y-%m-%d') AS requestedDeadline,
      (
        SELECT cr.reason_detail
        FROM sm_jobdesc_countdown_revisions cr
        WHERE cr.countdown_id = cd.id
        ORDER BY cr.created_at DESC, cr.id DESC
        LIMIT 1
      ) AS revisionReason,
      (
        SELECT COUNT(*)
        FROM sm_jobdesc_countdown_revisions cr
        WHERE cr.countdown_id = cd.id
          AND cr.approval_status = 'APPROVED'
      ) AS countRevision,
      DATE_FORMAT(cd.start_date, '%Y-%m-%d') AS startDate,
      DATE_FORMAT(cd.deadline_date, '%Y-%m-%d') AS deadlineDate,
      DATE_FORMAT(cd.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
      DATE_FORMAT(cd.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt,
      CASE
        WHEN cd.deadline_date IS NOT NULL AND cd.deadline_date < CURDATE() AND COALESCE(cd.status, 'PLAN') <> 'DONE' THEN 1
        ELSE 0
      END AS isOverdue
    ${countdownFromSql()}
  `;
}

function mapCountdownBoardRow(row: CountdownBoardRowPacket): CountdownBoardRow {
  return {
    countdownId: row.countdownId,
    carId: row.carId,
    unitName: row.unitName,
    customerName: row.customerName,
    divisionId: row.divisionId,
    divisionName: row.divisionName,
    panelId: row.panelId,
    findingId: row.findingId ?? null,
    panelName: row.panelName,
    componentName: row.componentName ?? null,
    sectionName: row.sectionName,
    workDescription: row.workDescription ?? null,
    taskCategory: row.taskCategory,
    prerequisiteCoreId: row.prerequisiteCoreId,
    refWoId: row.refWoId,
    picPlan: row.picPlan,
    picName: row.picName,
    requiredGrade: row.requiredGrade,
    kpName: row.kpName,
    kdName: row.kdName,
    note: row.note,
    temuanAwal: row.temuanAwal,
    keterangan: row.keterangan,
    jobTypeId: row.jobTypeId,
    jobTypeName: row.jobTypeName,
    targetHoursInitial: Number(row.targetHoursInitial ?? 0),
    timeExtensionHours: Number(row.timeExtensionHours ?? 0),
    timeReductionHours: Number(row.timeReductionHours ?? 0),
    targetHoursRevised: Number(row.targetHoursRevised ?? 0),
    totalActualHours: Number(row.totalActualHours ?? 0),
    remainingHours: Math.max(Number(row.remainingHours ?? 0), 0),
    overrunHours: Number(row.overrunHours ?? 0),
    workdayAlias: _build_workday_alias(Math.max(Number(row.remainingHours ?? 0), 0)),
    actualProgressPercent: Number(row.actualProgressPercent ?? 0),
    status: row.status,
    extensionRequestStatus: row.extensionRequestStatus,
    requestedExtensionHours: Math.max(Number(row.requestedExtensionHours ?? 0), 0),
    requestedDeadline: row.requestedDeadline,
    revisionReason: row.revisionReason,
    countRevision: Number(row.countRevision ?? 0),
    startDate: row.startDate,
    deadlineDate: row.deadlineDate,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    isOverdue: toBoolean(row.isOverdue),
  };
}

function mapCountdownDetailRow(
  row: CountdownDetailRowPacket,
  details: CountdownEntryRowPacket[],
  photos: CountdownEntryPhotoRowPacket[],
  revisions: CountdownRevisionHistoryRowPacket[],
  workSteps: NonNullable<CountdownDetail["workSteps"]> = [],
): CountdownDetail {
  const photosByActualId = new Map<string, CountdownEntryPhotoRowPacket[]>();
  for (const photo of photos) {
    photosByActualId.set(photo.actualId, [...(photosByActualId.get(photo.actualId) ?? []), photo]);
  }
  return {
    ...mapCountdownBoardRow(row),
    workSteps,
    revisionHistory: revisions.map((revision) => ({
      ...revision,
      createdAt: revision.createdAt == null ? "" : new Date(Number(revision.createdAt)).toISOString(),
      oldTargetHours: revision.oldTargetHours == null ? null : Number(revision.oldTargetHours),
      newTargetHours: revision.newTargetHours == null ? null : Number(revision.newTargetHours),
      deltaHours: revision.deltaHours == null ? null : Number(revision.deltaHours),
    })),
    details: details.map((detail) => ({
      detailId: detail.detailId,
      actualId: detail.actualId,
      entryType: detail.entryType,
      employeeId: detail.employeeId,
      employeeName: detail.employeeName,
      employeeRole: detail.employeeGrade ?? null,
      employeeGrade: detail.employeeGrade ?? null,
      instruction: detail.instruction ?? null,
      planNotes: detail.planNotes ?? null,
      workDate: detail.workDate,
      startTime: detail.startTime,
      finishTime: detail.finishTime,
      billedHours: detail.billedHours === null || detail.billedHours === undefined ? null : Number(detail.billedHours),
      rawDurationHours: detail.rawDurationHours == null ? null : Number(detail.rawDurationHours),
      progressPercent: Number(detail.progressPercent ?? 0),
      taskStatus: detail.taskStatus,
      dailyNotes: detail.dailyNotes,
      photos: (detail.actualId ? photosByActualId.get(detail.actualId) : undefined)?.map((photo) => ({
        photoId: photo.photoId,
        type: photo.type,
        url: photo.url,
        caption: photo.caption,
        uploader: photo.uploader,
        time: photo.time,
      })) ?? [],
    })),
  };
}

async function saveCountdownWorkSteps(connection: PoolConnection, countdownId: string, steps: CountdownCreateRequest["workSteps"]) {
  if (steps === undefined) return;
  if (steps.length > 100 || steps.some(step => !step.instruction.trim() || step.instruction.length > 2000)) {
    throw new Error("COUNTDOWN_WORK_STEPS_INVALID");
  }
  await connection.execute("DELETE FROM sm_countdown_work_steps WHERE countdown_id = ?", [countdownId]);
  for (const [index, step] of steps.entries()) {
    await connection.execute("INSERT INTO sm_countdown_work_steps (countdown_id, `position`, instruction) VALUES (?, ?, ?)",
      [countdownId, index + 1, step.instruction.trim()]);
  }
}

function mapImportIssue(rowNumber: number, field: string, message: string, value: unknown) {
  return {
    rowNumber,
    field,
    message,
    value: toNullableString(value),
  };
}

function toIsoDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    const excelEpoch = new Date(Date.UTC(1899, 11, 30));
    const millis = Math.round(value * 24 * 60 * 60 * 1000);
    return new Date(excelEpoch.getTime() + millis).toISOString().slice(0, 10);
  }

  const text = String(value).trim();
  if (!text) {
    return null;
  }

  const normalized = text.replaceAll("/", "-");
  const parsed = new Date(normalized);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  if (/^\d{4}-\d{2}-\d{2}$/u.test(normalized)) {
    return normalized;
  }

  return null;
}

async function checkExists(
  connection: PoolConnection,
  sql: string,
  params: unknown[],
): Promise<boolean> {
  const [rows] = await connection.query<ValidationPacket[]>(sql, params);
  return rows.length > 0;
}

async function hasImportScopeAccess(
  connection: PoolConnection,
  scope: AuthScope,
  employeeId: string,
  carId: string,
  divisionId: number,
): Promise<boolean> {
  if (scope.canViewAllUnits) {
    return true;
  }

  if (scope.unitIds.includes(carId)) {
    return true;
  }

  if (scope.divisionIds.includes(divisionId)) {
    return true;
  }

  if (scope.divisionIds.length > 0) {
    const [rows] = await connection.query<ValidationPacket[]>(
      `SELECT id FROM sm_divisi
       WHERE id IN (${scope.divisionIds.map(() => "?").join(", ")})
         AND parent_id = ?
       LIMIT 1`,
      [...scope.divisionIds, divisionId],
    );
    if (rows.length > 0) {
      return true;
    }
  }

  if (!scope.canViewAssignedUnits) {
    return false;
  }

  const [rows] = await connection.query<ValidationPacket[]>(
    `
      SELECT cpa_scope.car_id AS id
      FROM car_project_assignment cpa_scope
      WHERE cpa_scope.car_id = ?
        AND cpa_scope.ended_at IS NULL
        AND (
          cpa_scope.kp_id = ?
          OR cpa_scope.advisor_id = ?
          OR cpa_scope.kd_id = ?
        )
      LIMIT 1
    `,
    [carId, employeeId, employeeId, employeeId],
  );

  return rows.length > 0;
}

interface NormalizedCountdownMutationInput {
  carId: string;
  divisionId: number;
  panelId: number | null;
  findingId?: string | null;
  taskCategory: "MAIN" | "ADDITIONAL" | "WO" | "WOV";
  workDescription: string | null;
  jobTypeId: string | null;
  targetHoursInitial: number;
  startDate: string | null;
  deadlineDate: string;
  prerequisiteCoreId: string | null;
  refWoId: string | null;
  picPlan: string | null;
  requiredGrade: string | null;
  note: string | null;
  temuanAwal: string | null;
  keterangan: string | null;
  status: "PLAN" | "PROSES" | "QC_READY" | "DONE";
}

const ALLOWED_TASK_CATEGORIES = ["MAIN", "ADDITIONAL", "WO", "WOV"] as const;
const ALLOWED_STATUSES = ["PLAN", "PROSES", "QC_READY", "DONE"] as const;
const COUNTDOWN_CORRECTION_REASONS = new Set(["INPUT_ERROR", "WRONG_TARGET", "WRONG_PIC", "WRONG_DEADLINE", "SYSTEM_CORRECTION"]);
const COUNTDOWN_ALLOWED_REVISION_REASONS = new Set([
  "TARGET_NOT_ACHIEVED",
  "ADDITIONAL_DAMAGE",
  "SCOPE_CHANGE",
  "TECHNICAL_CONSTRAINT",
  "WAITING_SUPPORT",
  "PIC_CHANGE",
  "QC_REWORK",
  "FINISHED_EARLY",
  "SCOPE_REDUCED",
  "WORK_SIMPLIFIED",
  "INPUT_ERROR",
  "WRONG_TARGET",
  "WRONG_PIC",
  "WRONG_DEADLINE",
  "SYSTEM_CORRECTION",
  "OTHER",
]);

function normalizeCountdownRevisionReason(reason: string | null | undefined): string {
  const code = String(reason ?? "").trim().toUpperCase();
  return COUNTDOWN_ALLOWED_REVISION_REASONS.has(code) ? code : "OTHER";
}

function classifyCountdownRevision(
  oldTarget: number | null,
  newTarget: number | null,
  reasonCode: string,
): "EXTENSION" | "REDUCTION" | "CORRECTION" {
  if (COUNTDOWN_CORRECTION_REASONS.has(reasonCode)) return "CORRECTION";
  if (oldTarget !== null && newTarget !== null) {
    if (newTarget > oldTarget) return "EXTENSION";
    if (newTarget < oldTarget) return "REDUCTION";
  }
  return "CORRECTION";
}

function currentCountdownTarget(row: {
  targetHours?: number | null;
  targetHoursInitial?: number | null;
}): number | null {
  const candidates = [
    row.targetHours,
    row.targetHoursInitial,
  ];
  const value = candidates.find((candidate) => candidate !== null && candidate !== undefined && Number.isFinite(Number(candidate)));
  return value === undefined ? null : Number(value);
}

async function insertCountdownRevision(
  connection: PoolConnection,
  params: {
    countdownId: string;
    oldTargetHours: number | null;
    newTargetHours: number | null;
    oldDeadlineDate: string | null;
    newDeadlineDate: string | null;
    oldPicPlan: string | null;
    newPicPlan: string | null;
    oldRequiredGrade: string | null;
    newRequiredGrade: string | null;
    reasonCode: string;
    reasonDetail: string | null;
    referenceType: string | null;
    referenceId: string | null;
    changedBy: string;
    approvalStatus?: "REQUESTED" | "APPROVED" | "REJECTED";
  },
): Promise<void> {
  const delta = params.oldTargetHours !== null && params.newTargetHours !== null
    ? params.newTargetHours - params.oldTargetHours
    : null;
  await connection.execute(
    `INSERT INTO sm_jobdesc_countdown_revisions (
       countdown_id, revision_type, reason_code,
       old_target_hours, new_target_hours, delta_hours,
       old_deadline_date, new_deadline_date,
       old_pic_plan, new_pic_plan,
       old_required_grade, new_required_grade,
       reference_type, reference_id, reason_detail, changed_by, approval_status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.countdownId,
      classifyCountdownRevision(params.oldTargetHours, params.newTargetHours, params.reasonCode),
      params.reasonCode,
      params.oldTargetHours,
      params.newTargetHours,
      delta,
      params.oldDeadlineDate,
      params.newDeadlineDate,
      params.oldPicPlan,
      params.newPicPlan,
      params.oldRequiredGrade,
      params.newRequiredGrade,
      params.referenceType,
      params.referenceId,
      params.reasonDetail,
      params.changedBy,
      params.approvalStatus ?? "APPROVED",
    ],
  );
}

async function normalizeAndValidateCountdownMutation(
  connection: PoolConnection,
  params: ScopeParams,
  input: CountdownCreateRequest,
): Promise<NormalizedCountdownMutationInput> {
  const carId = toStringValue(input.carId).trim();
  const divisionId = toNumber(input.divisionId, Number.NaN);
  const panelIdRaw = input.panelId;
  const panelId = panelIdRaw === undefined || panelIdRaw === null
    ? null
    : toNumber(panelIdRaw, Number.NaN);
  const taskCategory = toStringValue(
    input.taskCategory ?? "ADDITIONAL",
  ).toUpperCase();
  const workDescription = input.workDescription === undefined ? null : (input.workDescription?.trim() ?? null);
  const jobTypeId = toNullableString(input.jobTypeId);
  const targetHoursInitial = toNumber(
    input.targetHoursInitial,
    Number.NaN,
  );
  const startDate = toIsoDate(input.startDate ?? null);
  const deadlineDate = toIsoDate(input.deadlineDate ?? null);
  const prerequisiteCoreId = toNullableString(input.prerequisiteCoreId);
  const refWoId = toNullableString(input.refWoId);
  const picPlan = toNullableString(input.picPlan);
  const requiredGrade = toNullableString(input.requiredGrade);
  const note = toNullableString(input.note);
  const temuanAwal = toNullableString(input.temuanAwal);
  // Legacy note is an alias for member notes, never the work description.
  const keterangan = toNullableString(input.keterangan) ?? note;
  const status = toStringValue(input.status ?? "PLAN").toUpperCase();

  if (!carId) {
    throw new Error("COUNTDOWN_CAR_REQUIRED");
  }

  if (!Number.isFinite(divisionId) || divisionId <= 0) {
    throw new Error("COUNTDOWN_DIVISION_REQUIRED");
  }


  if (!Number.isFinite(targetHoursInitial) || targetHoursInitial < 0) {
    throw new Error("COUNTDOWN_TARGET_HOURS_INVALID");
  }

  if (!deadlineDate) {
    throw new Error("COUNTDOWN_DEADLINE_INVALID");
  }

  if (!ALLOWED_TASK_CATEGORIES.includes(taskCategory as (typeof ALLOWED_TASK_CATEGORIES)[number])) {
    throw new Error("COUNTDOWN_TASK_CATEGORY_INVALID");
  }

  if (!ALLOWED_STATUSES.includes(status as (typeof ALLOWED_STATUSES)[number])) {
    throw new Error("COUNTDOWN_STATUS_INVALID");
  }

  if (panelId !== null && (!Number.isFinite(panelId) || panelId <= 0)) {
    throw new Error("COUNTDOWN_PANEL_INVALID");
  }

  const validUnit = await checkExists(
    connection,
    "SELECT id FROM cars WHERE id = ? LIMIT 1",
    [carId],
  );
  if (!validUnit) {
    throw new Error("COUNTDOWN_CAR_NOT_FOUND");
  }

  const validDivision = await checkExists(
    connection,
    "SELECT id FROM sm_divisi WHERE id = ? LIMIT 1",
    [divisionId],
  );
  if (!validDivision) {
    throw new Error("COUNTDOWN_DIVISION_NOT_FOUND");
  }

  const scoped = await hasImportScopeAccess(
    connection,
    params.scope,
    params.employeeId,
    carId,
    divisionId,
  );
  if (!scoped) {
    throw new Error("SCOPE_FORBIDDEN");
  }

  if (panelId !== null) {
    const validPanel = await checkExists(
      connection,
      "SELECT id FROM master_panels WHERE id = ? AND (car_id IS NULL OR car_id = ?) LIMIT 1",
      [panelId, carId],
    );
    if (!validPanel) {
      throw new Error("COUNTDOWN_PANEL_NOT_FOUND");
    }
  }

  if (jobTypeId) {
    const validJobType = await checkAllowedJobType(connection, jobTypeId, divisionId);
    if (!validJobType) {
      throw new Error("COUNTDOWN_JOB_TYPE_NOT_FOUND");
    }
  }

  const workDivisionId = await resolveWorkDivisionId(connection, divisionId);
  if (input.findingId) {
    const [findings] = await connection.query<RowDataPacket[]>(
      "SELECT f.id FROM sm_panel_findings f LEFT JOIN sm_divisi d ON d.id=f.division_id WHERE f.id=? AND f.master_panel_id=? AND (f.division_id IS NULL OR COALESCE(d.parent_id,d.id)=?) LIMIT 1",
      [input.findingId, panelId, workDivisionId]);
    if (!findings.length) throw new Error("COUNTDOWN_FINDING_INVALID");
  }


  if (prerequisiteCoreId) {
    const prerequisiteExists = await checkExists(
      connection,
      "SELECT id FROM sm_jobdesc_countdown WHERE id = ? LIMIT 1",
      [prerequisiteCoreId],
    );
    if (!prerequisiteExists) {
      throw new Error("COUNTDOWN_PREREQUISITE_NOT_FOUND");
    }
  }

  if (refWoId) {
    const refWoExists = await checkExists(
      connection,
      "SELECT id FROM sm_jobdesc_wo WHERE id = ? LIMIT 1",
      [refWoId],
    );
    if (!refWoExists) {
      throw new Error("COUNTDOWN_REF_WO_NOT_FOUND");
    }
  }

  return {
    carId,
    divisionId: workDivisionId,
    panelId,
    findingId: input.findingId ?? null,
    taskCategory: taskCategory as NormalizedCountdownMutationInput["taskCategory"],
    workDescription,
    jobTypeId,
    targetHoursInitial,
    startDate,
    deadlineDate,
    prerequisiteCoreId,
    refWoId,
    picPlan,
    requiredGrade,
    note,
    temuanAwal,
    keterangan,
    status: status as NormalizedCountdownMutationInput["status"],
  };
}

export interface CountdownBoardListPayload {
  rows: CountdownBoardRow[];
  total: number;
}

export interface CountdownRevisionResult {
  countdownId: string;
  status: "REQUESTED" | "MO_REVIEW" | "APPROVED" | "REJECTED";
  carId: string;
  divisionId: number;
}

export interface CountdownDownloadQuery {
  unitId: string;
  divisionId?: string;
  status?: string;
  taskCategory?: string;
}

export class CountdownRepository {
  constructor(
    private readonly poolFactory: () => Pool = getMySqlPool,
    private readonly transactionEnv?: TransactionEnv,
  ) {}

  async findCountdownFilterValues(params: CountdownBoardParams & { field: string; valueSearch: string }): Promise<{ values: Array<{ value: string; label: string }> }> {
    const expression = countdownValueExpression(params.field);
    const whereParams: unknown[] = [];
    const clauses = [buildScopeWhereClause(params.scope, params.employeeId, whereParams), ...buildFilterClauses(params.query, whereParams)].filter(Boolean);
    if (params.valueSearch) {
      const duration = params.field !== "actualProgressPercent" && COUNTDOWN_NUMBER_VALUE_FIELDS.has(params.field) && /^(\d+):([0-5]\d)$/u.exec(params.valueSearch);
      const search = duration ? String(Number(duration[1]) + Number(duration[2]) / 60) : params.valueSearch;
      const searchExpression = params.field === "status" ? `REPLACE(${expression}, '_', ' ')` : expression;
      clauses.push(`CAST(${searchExpression} AS CHAR) LIKE ? ESCAPE '!'`);
      whereParams.push(`%${search.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_")}%`);
    }
    const [rows] = await this.poolFactory().query<Array<RowDataPacket & { value: string | number }>>(`SELECT DISTINCT ${expression} AS value ${countdownFromSql()} ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY value`, whereParams);
    return { values: rows.map(row => {
      const value = COUNTDOWN_NUMBER_VALUE_FIELDS.has(params.field) ? String(Number(row.value)) : String(row.value ?? "");
      return { value, label: value || "(Kosong)" };
    }) };
  }

  async findCountdownBoard(params: CountdownBoardParams): Promise<CountdownBoardListPayload> {
    const pool = this.poolFactory();
    const whereParams: unknown[] = [];
    const whereClauses: string[] = [];

    const scopeClause = buildScopeWhereClause(params.scope, params.employeeId, whereParams);
    if (scopeClause) {
      whereClauses.push(scopeClause);
    }

    whereClauses.push(...buildFilterClauses(params.query, whereParams));

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

    const [countRows] = await pool.query<CountdownMetaRowPacket[]>(
      `
        SELECT COUNT(*) AS total
        ${countdownFromSql()}
        ${whereSql}
      `,
      whereParams,
    );

    const offset = (params.query.page - 1) * params.query.limit;
    const dataParams = [...whereParams, params.query.limit, offset];
    const [rows] = await pool.query<CountdownBoardRowPacket[]>(
      `
        ${countdownSelectSql()}
        ${whereSql}
        ORDER BY ${buildOrderBy(params.query.sortBy, params.query.sortDirection)}
        LIMIT ? OFFSET ?
      `,
      dataParams,
    );

    return {
      rows: rows.map(mapCountdownBoardRow),
      total: Number(countRows[0]?.total ?? 0),
    };
  }

  async findCountdownDownload(
    params: ScopeParams & { query: CountdownDownloadQuery },
  ): Promise<CountdownBoardRow[]> {
    const pool = this.poolFactory();
    const whereParams: unknown[] = [];
    const query: CountdownGridQuery = {
      page: 1,
      limit: 100,
      search: "",
      sortBy: "updatedAt",
      sortDirection: "desc",
      view: null,
      filters: [
        { field: "unitId", operator: "eq", value: params.query.unitId },
        ...(params.query.divisionId
          ? [{ field: "divisionId" as const, operator: "eq" as const, value: params.query.divisionId }]
          : []),
        ...(params.query.status
          ? [{ field: "status" as const, operator: "eq" as const, value: params.query.status }]
          : []),
        ...(params.query.taskCategory
          ? [{ field: "taskCategory" as const, operator: "eq" as const, value: params.query.taskCategory }]
          : []),
      ],
    };
    const clauses = [
      buildScopeWhereClause(params.scope, params.employeeId, whereParams),
      ...buildFilterClauses(query, whereParams),
    ].filter(Boolean);
    const [rows] = await pool.query<CountdownBoardRowPacket[]>(
      `
        ${countdownSelectSql()}
        WHERE ${clauses.join(" AND ")}
        ORDER BY ${buildOrderBy(query.sortBy, query.sortDirection)}
      `,
      whereParams,
    );

    return rows.map(mapCountdownBoardRow);
  }

  async findCountdownDetail(
    params: ScopeParams & { countdownId: string },
  ): Promise<CountdownDetail | null> {
    const pool = this.poolFactory();
    const whereParams: unknown[] = [];
    const whereClauses: string[] = ["cd.id = ?"];
    whereParams.push(params.countdownId);

    const scopeClause = buildScopeWhereClause(params.scope, params.employeeId, whereParams);
    if (scopeClause) {
      whereClauses.push(scopeClause);
    }

    const [rows] = await pool.query<CountdownDetailRowPacket[]>(
      `
        ${countdownSelectSql()}
        WHERE ${whereClauses.join(" AND ")}
        LIMIT 1
      `,
      whereParams,
    );

    const summary = rows[0];
    if (!summary) {
      return null;
    }

    const [detailRows] = await pool.query<CountdownEntryRowPacket[]>(
      `
        SELECT
          detail.id AS detailId,
          detail.ref_actual_id AS actualId,
          detail.entry_type AS entryType,
          detail.employee_id AS employeeId,
          detail.employee_name AS employeeName,
          NULLIF(TRIM(employee.grade), '') AS employeeRole,
          NULLIF(TRIM(employee.grade), '') AS employeeGrade,
          NULLIF(TRIM(plan.jobdescription), '') AS instruction,
          NULLIF(TRIM(plan.note), '') AS planNotes,
          DATE_FORMAT(detail.work_date, '%Y-%m-%d') AS workDate,
          TIME_FORMAT(detail.start_time, '%H:%i') AS startTime,
          TIME_FORMAT(detail.finish_time, '%H:%i') AS finishTime,
          ROUND(detail.billed_hours, 2) AS billedHours,
          COALESCE(actual.duration_hours, detail.raw_duration_hours) AS rawDurationHours,
          ROUND(COALESCE(detail.progress_percent, 0), 2) AS progressPercent,
          detail.task_status AS taskStatus,
          NULLIF(TRIM(actual.daily_notes), '') AS dailyNotes
        FROM sm_jobdesc_countdown_detail detail
        LEFT JOIN sm_jobdesc_actual actual ON actual.id = detail.ref_actual_id
        LEFT JOIN sm_jobdesc_plan plan ON plan.id = actual.plandaily_id
        LEFT JOIN sm_employee employee ON employee.employee_id = COALESCE(detail.employee_id, plan.assigned_user_id)
        WHERE detail.countdown_id = ?
        ORDER BY detail.work_date DESC, detail.start_time DESC
      `,
      [params.countdownId],
    );

    const [photoRows] = await pool.query<CountdownEntryPhotoRowPacket[]>(
      `
        SELECT
          photos.actualId,
          photos.photoId,
          photos.type,
          photos.url,
          photos.caption,
          photos.uploader,
          photos.time
        FROM (
          SELECT
            tp.actual_id AS actualId,
            tp.id AS photoId,
            tp.photo_type AS type,
            tp.photo_url AS url,
            tp.caption,
            uploader.full_name AS uploader,
            DATE_FORMAT(COALESCE(tp.uploaded_at, CURRENT_TIMESTAMP), '%Y-%m-%d %H:%i:%s') AS time
          FROM sm_work_photos_temp tp
          JOIN sm_jobdesc_actual actual ON actual.id = tp.actual_id
          JOIN sm_jobdesc_plan plan ON plan.id = actual.plandaily_id
          LEFT JOIN sm_employee uploader ON uploader.employee_id = tp.uploaded_by
          WHERE plan.core_id = ?

          UNION ALL

          SELECT
            ledger.actual_id AS actualId,
            lp.id AS photoId,
            lp.photo_type AS type,
            lp.photo_url AS url,
            lp.caption,
            COALESCE(lp.taken_by_name, uploader.full_name) AS uploader,
            DATE_FORMAT(COALESCE(lp.taken_at, lp.created_at), '%Y-%m-%d %H:%i:%s') AS time
          FROM sm_work_ledger_photos lp
          JOIN sm_work_ledger ledger ON ledger.id = lp.ledger_id
          LEFT JOIN sm_employee uploader ON uploader.employee_id = lp.taken_by
          WHERE ledger.countdown_id = ?
            AND ledger.actual_id IS NOT NULL
        ) photos
        ORDER BY photos.time DESC
      `,
      [params.countdownId, params.countdownId],
    );

    const [revisionRows] = await pool.query<CountdownRevisionHistoryRowPacket[]>(
      `
        SELECT
          CAST(cr.id AS CHAR) AS revisionId,
          cr.countdown_id AS countdownId,
          cr.revision_type AS revisionType,
          cr.reason_code AS reasonCode,
          cr.old_target_hours AS oldTargetHours,
          cr.new_target_hours AS newTargetHours,
          cr.delta_hours AS deltaHours,
          DATE_FORMAT(cr.old_deadline_date, '%Y-%m-%d') AS oldDeadlineDate,
          DATE_FORMAT(cr.new_deadline_date, '%Y-%m-%d') AS newDeadlineDate,
          cr.reason_detail AS reasonDetail,
          cr.changed_by AS changedBy,
          employee.full_name AS employeeName,
          CAST(UNIX_TIMESTAMP(cr.created_at) * 1000 AS CHAR) AS createdAt,
          cr.reference_type AS referenceType,
          cr.reference_id AS referenceId,
          cr.approval_status AS approvalStatus,
          ${COUNTDOWN_REVISION_STATUS_SQL} AS status
        FROM sm_jobdesc_countdown_revisions cr
        LEFT JOIN sm_employee employee ON employee.employee_id = cr.changed_by
        WHERE cr.countdown_id = ?
        ORDER BY cr.created_at ASC, cr.id ASC
      `,
      [params.countdownId],
    );

    const [stepRows] = await pool.query<Array<RowDataPacket & { stepId: string; position: number; instruction: string }>>(
      "SELECT CAST(id AS CHAR) AS stepId, `position`, instruction FROM sm_countdown_work_steps WHERE countdown_id = ? ORDER BY `position`, id",
      [params.countdownId],
    );
    return mapCountdownDetailRow(summary, detailRows, photoRows, revisionRows, stepRows.map(step => ({
      stepId: String(step.stepId), position: Number(step.position), instruction: step.instruction,
    })));
  }

  async requestCountdownRevision(
    params: ScopeParams & { countdownId: string; input: CountdownRevisionRequest },
  ): Promise<CountdownRevisionResult> {
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      const revision = await this.lockRevision(connection, params);
      if (revision.status !== "PLAN" && revision.status !== "PROSES") {
        throw new Error("COUNTDOWN_REVISION_STATUS_INVALID");
      }
      if (revision.extensionRequestStatus === "REQUESTED" || revision.extensionRequestStatus === "MO_REVIEW") {
        throw new Error("COUNTDOWN_REVISION_ALREADY_REQUESTED");
      }
      const oldTarget = currentCountdownTarget(revision);
      if (params.input.sourceType?.toUpperCase() === "MONITORING") {
        if (!["PROSES", "OP", "ON_PROGRESS"].includes(revision.status.toUpperCase())) {
          throw new Error("COUNTDOWN_MONITORING_NOT_IN_PROGRESS");
        }
        const [plans] = await connection.query<ValidationPacket[]>(
          "SELECT id FROM sm_jobdesc_plan WHERE id = ? AND core_id = ? LIMIT 1",
          [params.input.referenceId, params.countdownId]);
        if (plans.length === 0) throw new Error("COUNTDOWN_MONITORING_CONTEXT_INVALID");
      }
      await insertCountdownRevision(connection, {
        countdownId: params.countdownId,
        oldTargetHours: oldTarget,
        newTargetHours: Number(oldTarget ?? 0) + params.input.requestedHours,
        oldDeadlineDate: revision.deadlineDate,
        newDeadlineDate: params.input.requestedDeadline,
        oldPicPlan: revision.picPlan,
        newPicPlan: revision.picPlan,
        oldRequiredGrade: revision.requiredGrade,
        newRequiredGrade: revision.requiredGrade,
        reasonCode: normalizeCountdownRevisionReason(params.input.reason),
        reasonDetail: params.input.reason,
        referenceType: params.input.sourceType?.toUpperCase() === "MONITORING" ? "MONITORING_REQUEST" : "COUNTDOWN_REVISION_REQUEST",
        referenceId: params.input.referenceId ?? params.countdownId,
        changedBy: params.employeeId,
        approvalStatus: "REQUESTED",
      });
      await connection.commit();
      return { countdownId: params.countdownId, status: "REQUESTED", carId: revision.carId, divisionId: revision.divisionId };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async decideCountdownRevision(
    params: ScopeParams & { countdownId: string; input: CountdownRevisionDecision; isMo: boolean },
  ): Promise<CountdownRevisionResult> {
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      const revision = await this.lockRevision(connection, params);
      if (revision.extensionRequestStatus !== "REQUESTED" && !(params.isMo && revision.extensionRequestStatus === "MO_REVIEW")) {
        throw new Error("COUNTDOWN_REVISION_STATUS_INVALID");
      }
      if (params.isMo && !params.scope.canViewAllUnits) {
        throw new Error("COUNTDOWN_REVISION_FORBIDDEN");
      }

      let nextStatus: CountdownRevisionResult["status"] = params.input.isApproved ? "APPROVED" : "REJECTED";
      if (params.input.isApproved) {
        const target = Number(currentCountdownTarget(revision) ?? 0) + params.input.approvedHours;
        if (!params.isMo) {
          const [budgetRows] = await connection.query<Array<RowDataPacket & { allocatedHours: number | null }>>(
            `SELECT pm_allocated_hours AS allocatedHours FROM sm_unit_budgets
             WHERE car_id = ? AND division_id = ? LIMIT 1 FOR UPDATE`,
            [revision.carId, revision.divisionId],
          );
          const [usageRows] = await connection.query<Array<RowDataPacket & { totalUsed: number }>>(
            `SELECT COALESCE(SUM(target_hours), 0) AS totalUsed
             FROM sm_jobdesc_countdown WHERE car_id = ? AND division_id = ? AND id <> ?`,
            [revision.carId, revision.divisionId, params.countdownId],
          );
          const budget = budgetRows[0]?.allocatedHours;
          if (!budgetRows[0] || (budget !== null && budget !== undefined && Number(usageRows[0]?.totalUsed ?? 0) + target > Number(budget))) {
            nextStatus = "MO_REVIEW";
          }
        }

        if (nextStatus === "MO_REVIEW") {
          await insertCountdownRevision(connection, {
            countdownId: params.countdownId,
            oldTargetHours: currentCountdownTarget(revision), newTargetHours: target,
            oldDeadlineDate: revision.deadlineDate, newDeadlineDate: params.input.approvedDeadline,
            oldPicPlan: revision.picPlan, newPicPlan: revision.picPlan,
            oldRequiredGrade: revision.requiredGrade, newRequiredGrade: revision.requiredGrade,
            reasonCode: normalizeCountdownRevisionReason(revision.revisionReason), reasonDetail: revision.revisionReason,
            referenceType: "MO_REVIEW", referenceId: params.countdownId,
            changedBy: params.employeeId, approvalStatus: "REQUESTED",
          });
        } else {
          if (params.isMo) {
            const [budgetUpdate] = await connection.execute<ResultSetHeader>(
              `UPDATE sm_unit_budgets
               SET pm_allocated_hours = pm_allocated_hours + ?, kd_allocated_hours = kd_allocated_hours + ?
               WHERE car_id = ? AND division_id = ?`,
              [params.input.approvedHours, params.input.approvedHours, revision.carId, revision.divisionId],
            );
            if (budgetUpdate.affectedRows !== 1) {
              throw new Error("COUNTDOWN_UNIT_BUDGET_NOT_FOUND");
            }
          }
          await connection.execute(
            `UPDATE sm_jobdesc_countdown
             SET target_hours = ?,
                 remaining_hours = GREATEST(? - COALESCE(total_actual_hours, 0), 0),
                 deadline_date = ?,
                 user_update = ?,
                 updated_at = NOW()
             WHERE id = ?`,
            [target, target, params.input.approvedDeadline, params.employeeId, params.countdownId],
          );
          await insertCountdownRevision(connection, {
            countdownId: params.countdownId,
            oldTargetHours: currentCountdownTarget(revision),
            newTargetHours: target,
            oldDeadlineDate: revision.deadlineDate,
            newDeadlineDate: params.input.approvedDeadline,
            oldPicPlan: revision.picPlan,
            newPicPlan: revision.picPlan,
            oldRequiredGrade: revision.requiredGrade,
            newRequiredGrade: revision.requiredGrade,
            reasonCode: normalizeCountdownRevisionReason(revision.revisionReason),
            reasonDetail: revision.revisionReason,
            referenceType: params.isMo ? "MO_APPROVAL" : "KP_APPROVAL",
            referenceId: params.countdownId,
            changedBy: params.employeeId,
            approvalStatus: "APPROVED",
          });
        }
      } else {
        await insertCountdownRevision(connection, {
          countdownId: params.countdownId,
          oldTargetHours: currentCountdownTarget(revision),
          newTargetHours: currentCountdownTarget(revision),
          oldDeadlineDate: revision.deadlineDate,
          newDeadlineDate: revision.deadlineDate,
          oldPicPlan: revision.picPlan,
          newPicPlan: revision.picPlan,
          oldRequiredGrade: revision.requiredGrade,
          newRequiredGrade: revision.requiredGrade,
          reasonCode: normalizeCountdownRevisionReason(revision.revisionReason),
          reasonDetail: revision.revisionReason,
          referenceType: params.isMo ? "MO_REJECTION" : "KP_REJECTION",
          referenceId: params.countdownId,
          changedBy: params.employeeId,
          approvalStatus: "REJECTED",
        });
      }
      await connection.commit();
      return { countdownId: params.countdownId, status: nextStatus, carId: revision.carId, divisionId: revision.divisionId };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async reduceCountdownTarget(params: ScopeParams & {
    countdownId: string;
    input: CountdownTargetReduction;
    beforeWrite?: () => Promise<number | void>;
  }): Promise<CountdownTargetReductionResult> {
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      const current = await this.lockRevision(connection, params);
      const { input } = params;
      const referenceType = input.plan ? "JOB_PLAN_TARGET_REDUCTION" : "COUNTDOWN_TARGET_REDUCTION";
      const target = (input.expectedActualMinutes + input.remainingMinutes) / 60;
      const [events] = await connection.query<Array<RowDataPacket & {
        oldTarget: number; newTarget: number; actor: string; reason: string; referenceType: string;
      }>>(`SELECT old_target_hours AS oldTarget, new_target_hours AS newTarget,
                 changed_by AS actor, reason_detail AS reason, reference_type AS referenceType
          FROM sm_jobdesc_countdown_revisions
          WHERE countdown_id = ? AND reference_id = ?
            AND reference_type IN ('COUNTDOWN_TARGET_REDUCTION', 'JOB_PLAN_TARGET_REDUCTION')
          ORDER BY id DESC LIMIT 1`, [params.countdownId, input.commandId]);
      if (events[0]) {
        const event = events[0];
        if (event.actor !== params.employeeId || event.reason !== input.reason || event.referenceType !== referenceType
          || Math.round(Number(event.oldTarget) * 60) !== input.expectedTargetMinutes
          || Math.round(Number(event.newTarget) * 60) !== input.expectedActualMinutes + input.remainingMinutes) throw new Error("COUNTDOWN_COMMAND_CONFLICT");
        const planVersion = await params.beforeWrite?.();
        await connection.commit();
        const currentTarget = Number(currentCountdownTarget(current) ?? 0);
        return { countdownId: params.countdownId, targetHours: currentTarget,
          remainingHours: Math.max(0, currentTarget - Number(current.totalActualHours)),
          ...(typeof planVersion === "number" ? { planVersion } : {}), reused: true };
      }
      if (!["PLAN", "PROSES"].includes(current.status)) throw new Error("COUNTDOWN_REVISION_STATUS_INVALID");
      if (["REQUESTED", "MO_REVIEW"].includes(current.extensionRequestStatus ?? "")) throw new Error("COUNTDOWN_REVISION_ALREADY_REQUESTED");
      const oldTarget = Number(currentCountdownTarget(current) ?? 0);
      if (Math.round(oldTarget * 60) !== input.expectedTargetMinutes || Math.round(Number(current.totalActualHours) * 60) !== input.expectedActualMinutes) throw new Error("COUNTDOWN_STALE_TARGET");
      if (target < Number(current.totalActualHours) - 0.005 || target >= oldTarget) throw new Error("COUNTDOWN_REDUCTION_INVALID");
      const planVersion = await params.beforeWrite?.();
      await connection.execute(`UPDATE sm_jobdesc_countdown
        SET target_hours = ?, remaining_hours = GREATEST(? - COALESCE(total_actual_hours, 0), 0),
            user_update = ?, updated_at = NOW() WHERE id = ?`, [target, target, params.employeeId, params.countdownId]);
      await insertCountdownRevision(connection, {
        countdownId: params.countdownId, oldTargetHours: oldTarget, newTargetHours: target,
        oldDeadlineDate: current.deadlineDate, newDeadlineDate: current.deadlineDate,
        oldPicPlan: current.picPlan, newPicPlan: current.picPlan,
        oldRequiredGrade: current.requiredGrade, newRequiredGrade: current.requiredGrade,
        reasonCode: "SCOPE_REDUCED", reasonDetail: input.reason, referenceType,
        referenceId: input.commandId, changedBy: params.employeeId,
      });
      await connection.commit();
      return { countdownId: params.countdownId, targetHours: target,
        remainingHours: Math.max(0, target - Number(current.totalActualHours)),
        ...(typeof planVersion === "number" ? { planVersion } : {}), reused: false };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  private async lockRevision(
    connection: PoolConnection,
    params: ScopeParams & { countdownId: string },
  ): Promise<CountdownRevisionRowPacket> {
    const [rows] = await connection.query<CountdownRevisionRowPacket[]>(
      `SELECT id AS countdownId, car_id AS carId, division_id AS divisionId, status,
              COALESCE(target_hours_initial, 0) AS targetHoursInitial,
              target_hours AS targetHours,
              COALESCE(total_actual_hours, 0) AS totalActualHours,
              DATE_FORMAT(deadline_date, '%Y-%m-%d') AS deadlineDate,
              pic_plan AS picPlan,
              required_grade AS requiredGrade,
              (
                SELECT CASE WHEN cr.approval_status = 'REQUESTED' AND cr.reference_type = 'MO_REVIEW'
                            THEN 'MO_REVIEW' ELSE cr.approval_status END
                FROM sm_jobdesc_countdown_revisions cr
                WHERE cr.countdown_id = sm_jobdesc_countdown.id
                ORDER BY cr.created_at DESC, cr.id DESC
                LIMIT 1
              ) AS extensionRequestStatus,
              (
                SELECT cr.reason_detail
                FROM sm_jobdesc_countdown_revisions cr
                WHERE cr.countdown_id = sm_jobdesc_countdown.id
                ORDER BY cr.created_at DESC, cr.id DESC
                LIMIT 1
              ) AS revisionReason
       FROM sm_jobdesc_countdown WHERE id = ? FOR UPDATE`,
      [params.countdownId],
    );
    const revision = rows[0];
    if (!revision) throw new Error("COUNTDOWN_NOT_FOUND");
    if (!await hasImportScopeAccess(connection, params.scope, params.employeeId, revision.carId, Number(revision.divisionId))) {
      throw new Error("SCOPE_FORBIDDEN");
    }
    return revision;
  }

  async listFilterReferences(params: ScopeParams): Promise<CountdownReferenceOptions> {
    const pool = this.poolFactory();

    // Scope for Divisions
    const divisionWhereParams: unknown[] = [];
    let divisionWhere = "";
    if (!params.scope.canViewAllUnits && params.scope.divisionIds.length > 0) {
      divisionWhere = `WHERE d.id IN (${params.scope.divisionIds.map(() => "?").join(", ")})`;
      divisionWhereParams.push(...params.scope.divisionIds);
    }

    // Scope for Units
    const unitWhereParams: unknown[] = [];
    const unitClauses: string[] = [];
    if (!params.scope.canViewAllUnits) {
      if (params.scope.unitIds.length > 0) {
        unitClauses.push(`id IN (${params.scope.unitIds.map(() => "?").join(", ")})`);
        unitWhereParams.push(...params.scope.unitIds);
      }
      if (params.scope.canViewAssignedUnits) {
        unitClauses.push(`EXISTS (
          SELECT 1 FROM car_project_assignment cpa 
          WHERE cpa.car_id = cars.id 
            AND cpa.ended_at IS NULL 
            AND (cpa.kp_id = ? OR cpa.advisor_id = ? OR cpa.kd_id = ?)
        )`);
        unitWhereParams.push(params.employeeId, params.employeeId, params.employeeId);
      }
    }
    const unitWhere = unitClauses.length > 0 
      ? `WHERE ${unitClauses.join(" OR ")}` 
      : (params.scope.canViewAllUnits ? "" : "WHERE 1 = 0");

    const [divisionRows, unitRows, panelRows, sectionRows, jobTypeRows, employeeRows] = await Promise.all([
      pool.query<ReferenceOptionRow[]>(
        `
          SELECT
            d.id AS value,
            d.name AS label,
            d.code AS code,
            d.parent_id AS parentId,
            parent.name AS parentName,
            parent.code AS parentCode
          FROM sm_divisi d
          LEFT JOIN sm_divisi parent ON parent.id = d.parent_id
          ${divisionWhere}
          ORDER BY d.name ASC
        `,
        divisionWhereParams,
      ),
      pool.query<ReferenceOptionRow[]>(
        `
          SELECT id AS value, unit_name AS label
          FROM cars
          ${unitWhere}
          ORDER BY unit_name ASC
        `,
        unitWhereParams,
      ),
      pool.query<ReferenceOptionRow[]>(
        `
          SELECT
            id AS value,
            COALESCE(NULLIF(TRIM(panel_name), ''), NULLIF(TRIM(name_part), ''), CONCAT('MP-', id)) AS label,
            car_id AS carId,
            panel_name AS section,
            component_name AS category
          FROM master_panels
          ORDER BY component_name ASC, panel_name ASC, name_part ASC
        `,
      ),
      pool.query<ReferenceOptionRow[]>(
        `
          SELECT DISTINCT panel_name AS value, panel_name AS label
          FROM master_panels
          WHERE panel_name IS NOT NULL
            AND TRIM(panel_name) <> ''
          ORDER BY panel_name ASC
        `,
      ),
      pool.query<ReferenceOptionRow[]>(
        `
          SELECT
            mjt.id AS value,
            mjt.job_name AS label,
            mjt.division_id AS divisionId,
            division.name AS divisionName,
            division.parent_id AS divisionParentId,
            parent.name AS divisionParentName,
            parent.code AS divisionParentCode
          FROM master_job_types mjt
          LEFT JOIN sm_divisi division ON division.id = mjt.division_id
          LEFT JOIN sm_divisi parent ON parent.id = division.parent_id
          WHERE mjt.job_name IS NOT NULL
          ORDER BY mjt.job_name ASC
        `,
      ),
      pool.query<ReferenceOptionRow[]>(
        `
          SELECT
            e.employee_id AS value,
            e.full_name AS label,
            e.division_id AS divisionId,
            NULLIF(TRIM(COALESCE(e.grade, '')), '') AS grade
          FROM sm_employee e
          WHERE e.is_active = 1
          ORDER BY e.full_name ASC
        `,
      ),
    ]);

    return {
      divisions: divisionRows[0].map(mapDivisionReference),
      units: unitRows[0].map(mapReferenceOption),
      panels: panelRows[0].map(mapPanelReference),
      sections: sectionRows[0].map(mapReferenceOption),
      jobTypes: jobTypeRows[0].map(mapJobTypeReference),
      employees: employeeRows[0].map((row) => ({
        label: row.label,
        value: String(row.value),
        divisionId: row.divisionId ?? null,
        grade: row.grade ?? null,
      })),
      // Grade tidak punya tabel master: daftar diambil dari grade karyawan yang sudah dipakai.
      grades: [...new Set(employeeRows[0].map((row) => row.grade).filter((grade): grade is string => Boolean(grade)))]
        .sort((left, right) => left.localeCompare(right))
        .map((grade) => ({ label: grade, value: grade })),
      taskCategories: [
        { label: "Main", value: "MAIN" },
        { label: "Additional", value: "ADDITIONAL" },
      ],
    };
  }

  private async insertCountdown(
    connection: PoolConnection,
    params: ScopeParams,
    input: CountdownCreateRequest,
  ): Promise<string> {
      await assertUnitAcceptsNewWork(connection, input.carId);
      const normalized = await normalizeAndValidateCountdownMutation(connection, params, input);
      const countdownId = randomUUID();
      const now = new Date();
      const targetHoursRevised = normalized.targetHoursInitial;
      const remainingHours = Math.max(targetHoursRevised, 0);

      await connection.execute(
        `
          INSERT INTO sm_jobdesc_countdown (
            id,
            car_id,
            division_id,
            task_category,
            ref_taks_id,
            prerequisite_core_id,
            panel_id,
            finding_id,
            work_description,
            job_type_id,
            target_hours_initial,
            target_hours,
            total_actual_hours,
            remaining_hours,
            actual_progress_percent,
            status,
            pic_plan,
            required_grade,
            qc_last_status,
            created_at,
            start_date,
            deadline_date,
            latest_qc_id,
            ref_rework_qc_id,
            updated_at,
            user_update,
            temuan_awal,
            keterangan,
            last_qc_level
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, NULL)
        `,
        [
          countdownId,
          normalized.carId,
          normalized.divisionId,
          normalized.taskCategory,
          normalized.refWoId,
          normalized.prerequisiteCoreId,
          normalized.panelId,
          normalized.findingId ?? null,
          normalized.workDescription,
          normalized.jobTypeId,
          normalized.targetHoursInitial,
          targetHoursRevised,
          remainingHours,
          normalized.status,
          normalized.picPlan,
          normalized.requiredGrade,
          now,
          normalized.startDate,
          normalized.deadlineDate,
          now,
          params.employeeId,
          normalized.temuanAwal,
          normalized.keterangan,
        ],
      );

      await saveCountdownWorkSteps(connection, countdownId, input.workSteps);
      return countdownId;
  }

  async createCountdown(params: ScopeParams, input: CountdownCreateRequest): Promise<CountdownDetail> {
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      const countdownId = await this.insertCountdown(connection, params, input);
      await connection.commit();
      const created = await this.findCountdownDetail({
        employeeId: params.employeeId,
        scope: params.scope,
        countdownId,
      });
      if (!created) {
        throw new Error("COUNTDOWN_NOT_FOUND");
      }

      return created;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async createCountdownBatch(params: ScopeParams, input: CountdownBatchCreateRequest): Promise<string[]> {
    return runBusinessTransaction(this.poolFactory(), this.transactionEnv ?? getApiEnv(), {
      operationKey: input.operationKey,
      businessEventKey: `countdown:batch:${params.employeeId}:${input.operationKey}`,
      operationType: "countdown.create_batch", actorId: params.employeeId, request: { items: input.items },
    }, async connection => {
      const ids: string[] = [];
      for (const item of input.items) ids.push(await this.insertCountdown(connection, params, item));
      return ids;
    });
  }

  async updateCountdown(
    params: ScopeParams,
    countdownId: string,
    input: CountdownCreateRequest,
  ): Promise<CountdownDetail | null> {
    const connection = await this.poolFactory().getConnection();

    try {
      await connection.beginTransaction();

      const [existingRows] = await connection.query<CountdownDetailRowPacket[]>(
        `
          ${countdownSelectSql()}
          WHERE cd.id = ?
          LIMIT 1
        `,
        [countdownId],
      );

      const existing = existingRows[0];
      if (!existing) {
        await connection.rollback();
        return null;
      }

      const existingScoped = await hasImportScopeAccess(
        connection,
        params.scope,
        params.employeeId,
        existing.carId,
        Number(existing.divisionId ?? 0),
      );
      if (!existingScoped) {
        throw new Error("SCOPE_FORBIDDEN");
      }

      const [lockedRows] = await connection.query<Array<RowDataPacket & {
        targetHours: number | null;
        targetHoursInitial: number | null;
        deadlineDate: string | null;
        picPlan: string | null;
        requiredGrade: string | null;
      }>>(
        `SELECT target_hours AS targetHours,
                target_hours_initial AS targetHoursInitial,
                DATE_FORMAT(deadline_date, '%Y-%m-%d') AS deadlineDate,
                pic_plan AS picPlan, required_grade AS requiredGrade
         FROM sm_jobdesc_countdown WHERE id = ? FOR UPDATE`,
        [countdownId],
      );

      const scopeParams: ScopeParams = params;
      const normalized = await normalizeAndValidateCountdownMutation(connection, scopeParams, { ...input, workDescription: input.workDescription === undefined ? existing.workDescription : input.workDescription });
      const totalActualHours = Number(existing.totalActualHours ?? 0);
      const lockedTarget = lockedRows[0];
      if (lockedTarget && Number(lockedTarget.targetHoursInitial) !== normalized.targetHoursInitial) {
        throw new Error("COUNTDOWN_REVISION_REQUIRED");
      }
      const targetHoursRevised = Number(currentCountdownTarget(lockedTarget ?? { targetHoursInitial: normalized.targetHoursInitial }));
      const remainingHours = Math.max(targetHoursRevised - totalActualHours, 0);
      const actualProgressPercent =
        targetHoursRevised > 0
          ? Math.min((totalActualHours / targetHoursRevised) * 100, 100)
          : 0;

      await connection.execute(
        `
          UPDATE sm_jobdesc_countdown
          SET
            car_id = ?,
            division_id = ?,
            task_category = ?,
            ref_taks_id = ?,
            prerequisite_core_id = ?,
            panel_id = ?,
            finding_id = ?,
            work_description = ?,
            job_type_id = ?,
            target_hours_initial = ?,
            target_hours = ?,
            remaining_hours = ?,
            actual_progress_percent = ?,
            status = ?,
            pic_plan = ?,
            required_grade = ?,
            start_date = ?,
            deadline_date = ?,
            updated_at = ?,
            user_update = ?,
            temuan_awal = ?,
            keterangan = ?
          WHERE id = ?
        `,
        [
          normalized.carId,
          normalized.divisionId,
          normalized.taskCategory,
          normalized.refWoId,
          normalized.prerequisiteCoreId,
          normalized.panelId,
          normalized.findingId ?? null,
          normalized.workDescription,
          normalized.jobTypeId,
          normalized.targetHoursInitial,
          targetHoursRevised,
          remainingHours,
          actualProgressPercent,
          normalized.status,
          normalized.picPlan,
          normalized.requiredGrade,
          normalized.startDate,
          normalized.deadlineDate,
          new Date(),
          params.employeeId,
          normalized.temuanAwal,
          normalized.keterangan,
          countdownId,
        ],
      );

      const locked = lockedRows[0];
      if (locked) {
        const oldTarget = currentCountdownTarget(locked);
        const targetChanged = oldTarget !== targetHoursRevised;
        const deadlineChanged = locked.deadlineDate !== normalized.deadlineDate;
        const picChanged = locked.picPlan !== normalized.picPlan;
        if (targetChanged || deadlineChanged || picChanged) {
          await insertCountdownRevision(connection, {
            countdownId,
            oldTargetHours: oldTarget,
            newTargetHours: targetHoursRevised,
            oldDeadlineDate: locked.deadlineDate,
            newDeadlineDate: normalized.deadlineDate,
            oldPicPlan: locked.picPlan,
            newPicPlan: normalized.picPlan,
            oldRequiredGrade: locked.requiredGrade,
            newRequiredGrade: locked.requiredGrade,
            reasonCode: "SYSTEM_CORRECTION",
            reasonDetail: normalized.note,
            referenceType: "COUNTDOWN_EDIT",
            referenceId: countdownId,
            changedBy: params.employeeId,
          });
        }
      }

      await saveCountdownWorkSteps(connection, countdownId, input.workSteps);
      await connection.commit();
      const updated = await this.findCountdownDetail({
        employeeId: params.employeeId,
        scope: params.scope,
        countdownId,
      });

      return updated;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async deleteCountdown(
    params: ScopeParams,
    countdownId: string,
  ): Promise<boolean> {
    const connection = await this.poolFactory().getConnection();

    try {
      await connection.beginTransaction();
      const [existingRows] = await connection.query<CountdownDetailRowPacket[]>(
        `
          ${countdownSelectSql()}
          WHERE cd.id = ?
          LIMIT 1
        `,
        [countdownId],
      );

      const existing = existingRows[0];
      if (!existing) {
        await connection.rollback();
        return false;
      }

      const existingScoped = await hasImportScopeAccess(
        connection,
        params.scope,
        params.employeeId,
        existing.carId,
        Number(existing.divisionId ?? 0),
      );
      if (!existingScoped) {
        throw new Error("SCOPE_FORBIDDEN");
      }

      await connection.execute(
        "DELETE FROM sm_jobdesc_countdown_detail WHERE countdown_id = ?",
        [countdownId],
      );
      await connection.execute(
        "DELETE FROM sm_jobdesc_countdown WHERE id = ?",
        [countdownId],
      );

      await connection.commit();
      return true;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async createCountdownImports(
    params: ScopeParams,
    rows: ImportRowInput[],
  ): Promise<CountdownImportResult> {
    const connection = await this.poolFactory().getConnection();
    const issues: Array<{ rowNumber: number; field: string; message: string; value: string | null }> = [];
    let inserted = 0;
    const updated = 0;
    let rejected = 0;

    try {
      await connection.beginTransaction();

      for (const row of rows) {
        const taskCategory = row.taskCategory.toUpperCase();
        const carId = toStringValue(row.carId).trim();
        const divisionId = toNumber(row.divisionId);
        const panelId = row.panelId ? toNumber(row.panelId) : null;
        const jobTypeId = row.jobTypeId ? toStringValue(row.jobTypeId) : null;
        const workDescription = toNullableString(row.workDescription);
        const targetHoursInitial = toNumber(row.targetHoursInitial, NaN);
        const startDate = toIsoDate(row.startDate);
        const deadlineDate = toIsoDate(row.deadlineDate);
        const prerequisiteCoreId = toNullableString(row.prerequisiteCoreId);
        const refWoId = toNullableString(row.refWoId);
        const note = toNullableString(row.note);
        const temuanAwal = toNullableString(row.temuanAwal);
        // Member notes remain separate from the work description.
        const keterangan = toNullableString(row.keterangan) ?? note;

        if (!carId) {
          issues.push(mapImportIssue(row.rowNumber, "carId", "carId wajib diisi.", row.carId));
          rejected += 1;
          continue;
        }

        if (!Number.isFinite(divisionId) || divisionId <= 0) {
          issues.push(mapImportIssue(row.rowNumber, "divisionId", "divisionId wajib diisi.", row.divisionId));
          rejected += 1;
          continue;
        }



        if (!Number.isFinite(targetHoursInitial) || targetHoursInitial < 0) {
          issues.push(mapImportIssue(row.rowNumber, "targetHoursInitial", "targetHoursInitial tidak valid.", row.targetHoursInitial));
          rejected += 1;
          continue;
        }

        if (!deadlineDate) {
          issues.push(mapImportIssue(row.rowNumber, "deadlineDate", "deadlineDate wajib berformat YYYY-MM-DD.", row.deadlineDate));
          rejected += 1;
          continue;
        }

        const isAllowedTaskCategory = ["MAIN", "ADDITIONAL", "WO", "WOV"].includes(taskCategory);
        if (!isAllowedTaskCategory) {
          issues.push(mapImportIssue(row.rowNumber, "taskCategory", "taskCategory harus MAIN, ADDITIONAL, WO, atau WOV.", row.taskCategory));
          rejected += 1;
          continue;
        }

        const validUnit = await checkExists(
          connection,
          "SELECT id FROM cars WHERE id = ? LIMIT 1",
          [carId],
        );
        if (!validUnit) {
          issues.push(mapImportIssue(row.rowNumber, "carId", "carId tidak ditemukan di master unit.", row.carId));
          rejected += 1;
          continue;
        }

        try {
          await assertUnitAcceptsNewWork(connection, carId);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "UNIT_ON_HOLD") throw error;
          issues.push(mapImportIssue(row.rowNumber, "carId", "Unit sedang HOLD. Jobdesc baru tidak dapat dibuat.", row.carId));
          rejected += 1;
          continue;
        }

        const validDivision = await checkExists(
          connection,
          "SELECT id FROM sm_divisi WHERE id = ? LIMIT 1",
          [divisionId],
        );
        if (!validDivision) {
          issues.push(mapImportIssue(row.rowNumber, "divisionId", "divisionId tidak ditemukan.", row.divisionId));
          rejected += 1;
          continue;
        }

        const scoped = await hasImportScopeAccess(
          connection,
          params.scope,
          params.employeeId,
          carId,
          divisionId,
        );
        if (!scoped) {
          issues.push(
            mapImportIssue(
              row.rowNumber,
              "scope",
              "Row di luar scope unit/divisi user aktif.",
              `${carId}:${divisionId}`,
            ),
          );
          rejected += 1;
          continue;
        }

        if (panelId !== null) {
          const validPanel = await checkExists(
            connection,
            "SELECT id FROM master_panels WHERE id = ? AND (car_id IS NULL OR car_id = ?) LIMIT 1",
            [panelId, carId],
          );
          if (!validPanel) {
            issues.push(mapImportIssue(row.rowNumber, "panelId", "panelId tidak ditemukan atau tidak cocok dengan unit.", row.panelId));
            rejected += 1;
            continue;
          }
        }

        if (jobTypeId) {
          const validJobType = await checkAllowedJobType(connection, jobTypeId, divisionId);
          if (!validJobType) {
            issues.push(mapImportIssue(row.rowNumber, "jobTypeId", "jobTypeId tidak ditemukan atau tidak cocok dengan divisi.", row.jobTypeId));
            rejected += 1;
            continue;
          }
        }

        if (prerequisiteCoreId) {
          const prerequisiteExists = await checkExists(
            connection,
            "SELECT id FROM sm_jobdesc_countdown WHERE id = ? LIMIT 1",
            [prerequisiteCoreId],
          );
          if (!prerequisiteExists) {
            issues.push(mapImportIssue(row.rowNumber, "prerequisiteCoreId", "prerequisiteCoreId tidak ditemukan.", row.prerequisiteCoreId));
            rejected += 1;
            continue;
          }
        }

        if (refWoId) {
          const refWoExists = await checkExists(
            connection,
            "SELECT id FROM sm_jobdesc_wo WHERE id = ? LIMIT 1",
            [refWoId],
          );
          if (!refWoExists) {
            issues.push(mapImportIssue(row.rowNumber, "refWoId", "refWoId tidak ditemukan.", row.refWoId));
            rejected += 1;
            continue;
          }
        }

        const countdownId = randomUUID();
        const targetHoursRevised = targetHoursInitial;
        const now = new Date();

        await connection.execute(
          `
            INSERT INTO sm_jobdesc_countdown (
              id,
              car_id,
              division_id,
              task_category,
              ref_taks_id,
              prerequisite_core_id,
              panel_id,
              work_description,
              job_type_id,
              target_hours_initial,
              target_hours,
              total_actual_hours,
              remaining_hours,
              actual_progress_percent,
              status,
              qc_last_status,
              created_at,
              start_date,
              deadline_date,
              latest_qc_id,
              ref_rework_qc_id,
              updated_at,
              user_update,
              temuan_awal,
              keterangan,
              last_qc_level
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 'PLAN', NULL, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, NULL)
          `,
          [
            countdownId,
            carId,
            divisionId,
            taskCategory,
            refWoId,
            prerequisiteCoreId,
            panelId,
            workDescription,
            jobTypeId,
            targetHoursInitial,
            targetHoursRevised,
            now,
            startDate,
            deadlineDate,
            now,
            params.employeeId,
            temuanAwal,
            keterangan,
          ],
        );

        inserted += 1;
      }

      await connection.commit();
      return {
        inserted,
        updated,
        rejected,
        issues,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}
