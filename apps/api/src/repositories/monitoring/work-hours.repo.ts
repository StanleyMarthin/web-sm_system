import type { WorkHoursControl, SaveWorkHoursControl, MonitoringHistoryEntry } from "@smsystem/contracts/monitoring";
import type { Pool, PoolConnection, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { randomUUID } from "node:crypto";
import { getMySqlPool } from "@/db/mysql";
import type { WebSession } from "@/services/auth/session.service";

export class WorkHoursError extends Error {
  constructor(public code: string, public status: number, message: string) { super(message); }
}

export interface WorkHoursEmployee {
  employeeId: string;
  employeeName: string;
  divisionId: number | null;
  divisionName: string;
  approvalRank: number | null;
  controlScopeAllowed?: boolean;
}

export interface WorkHoursRepository {
  listEmployees(session: WebSession, start: string, end: string): Promise<WorkHoursEmployee[]>;
  listUnits(session: WebSession): Promise<Array<{ value: string; label: string }>>;
  listControls(session: WebSession, start: string, end: string): Promise<{ controls: WorkHoursControl[]; storageAvailable: boolean }>;
  listMonitoring(session: WebSession, options: { start?: string; end?: string; planId?: string }): Promise<MonitoringHistoryEntry[]>;
  saveControl(session: WebSession, input: SaveWorkHoursControl): Promise<WorkHoursControl>;
  deleteControl(session: WebSession, id: string, expectedVersion: number): Promise<void>;
}

export function canManageWorkHours(session: WebSession) {
  const profile = session.user.roleProfile;
  return profile?.webEnabled === true && (profile.approvalRank ?? 0) >= 1 && session.user.permissions.includes("TASK_CHECKPOINT");
}

export function canManageEmployeeHours(session: WebSession, employee: WorkHoursEmployee) {
  return employee.controlScopeAllowed !== false && canManageWorkHours(session) && (employee.approvalRank ?? 0) >= 1 &&
    (employee.employeeId === session.user.employeeId || (employee.approvalRank ?? 0) <= (session.user.roleProfile?.approvalRank ?? 0));
}

function unitScope(session: WebSession, car: string, params: unknown[]): string {
  const scope = session.user.scope;
  if (scope.canViewAllUnits) return "1 = 1";
  if (session.user.roleProfile?.scopeBasis === "SELF_ONLY" && !scope.canViewAssignedUnits) {
    params.push(session.user.employeeId);
    return `EXISTS (SELECT 1 FROM sm_jobdesc_plan own_plan JOIN sm_jobdesc_countdown own_countdown ON own_countdown.id = own_plan.core_id WHERE own_plan.assigned_user_id = ? AND own_countdown.car_id = ${car})`;
  }
  const clauses: string[] = [];
  const divisions = [...new Set([...scope.divisionIds, ...scope.managedDivisionIds])];
  if (divisions.length) {
    clauses.push(`EXISTS (SELECT 1 FROM sm_jobdesc_countdown scoped_cd WHERE scoped_cd.car_id = ${car} AND scoped_cd.division_id IN (${divisions.map(() => "?").join(",")}))`);
    params.push(...divisions);
  }
  if (scope.unitIds.length) {
    clauses.push(`${car} IN (${scope.unitIds.map(() => "?").join(",")})`);
    params.push(...scope.unitIds);
  }
  if (scope.canViewAssignedUnits) {
    clauses.push(`EXISTS (SELECT 1 FROM car_project_assignment scoped_assignment WHERE scoped_assignment.car_id = ${car} AND scoped_assignment.ended_at IS NULL AND (scoped_assignment.kp_id = ? OR scoped_assignment.advisor_id = ? OR scoped_assignment.kd_id = ?))`);
    params.push(session.user.employeeId, session.user.employeeId, session.user.employeeId);
  }
  return clauses.length ? `(${clauses.join(" OR ")})` : "1 = 0";
}

function employeeScope(session: WebSession, params: unknown[]): string {
  const scope = session.user.scope;
  if (scope.canViewAllUnits) return "1 = 1";
  const clauses = ["e.employee_id = ?"];
  params.push(session.user.employeeId);
  if (session.user.roleProfile?.scopeBasis === "SELF_ONLY" && !scope.canViewAssignedUnits) return clauses[0]!;
  const divisions = [...new Set([...scope.divisionIds, ...scope.managedDivisionIds])];
  if (divisions.length) {
    clauses.push(`e.division_id IN (${divisions.map(() => "?").join(",")})`);
    params.push(...divisions);
  }
  if (scope.unitIds.length || scope.canViewAssignedUnits) {
    clauses.push(`EXISTS (SELECT 1 FROM car_project_assignment member_assignment WHERE member_assignment.ended_at IS NULL AND (member_assignment.kp_id = e.employee_id OR member_assignment.advisor_id = e.employee_id OR member_assignment.kd_id = e.employee_id) AND ${unitScope(session, "member_assignment.car_id", params)})`);
  }
  return `(${clauses.join(" OR ")})`;
}

const employeeColumns = `e.employee_id AS employeeId, e.full_name AS employeeName, e.division_id AS divisionId,
  COALESCE(d.name, '') AS divisionName, rp.approval_rank AS approvalRank`;
const employeeJoins = `FROM sm_employee e LEFT JOIN sm_divisi d ON d.id = e.division_id LEFT JOIN sm_role r ON r.id = e.role_id
  LEFT JOIN sys_role_profiles rp ON rp.role_id = e.role_id`;
const reportEmployee = `(d.isteknis = 1 OR UPPER(TRIM(d.code)) = 'WRH' OR LOWER(TRIM(r.role_name)) IN
  ('kd','ketua_divisi','kepala_divisi','kp','kepala_produksi','qa','pm','mp','manager_produksi','kepala_gudang','gudang_tools','gudang_sparepart','gudang_bahan'))`;
const controlColumns = `h.id, h.employee_id AS employeeId, DATE_FORMAT(h.work_date, '%Y-%m-%d') AS workDate,
  h.normal_minutes AS normalMinutes, h.overtime_minutes AS overtimeMinutes, h.note, h.version,
  h.updated_by AS updatedBy, DATE_FORMAT(h.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt`;

function employeeRecord(row: RowDataPacket): WorkHoursEmployee {
  return { employeeId: String(row.employeeId), employeeName: String(row.employeeName), divisionId: row.divisionId == null ? null : Number(row.divisionId), divisionName: String(row.divisionName ?? ""), approvalRank: row.approvalRank == null ? null : Number(row.approvalRank), controlScopeAllowed: row.controlScopeAllowed == null ? true : Boolean(Number(row.controlScopeAllowed)) };
}

function controlRecord(row: RowDataPacket): WorkHoursControl {
  return { id: String(row.id), employeeId: String(row.employeeId), workDate: String(row.workDate), normalMinutes: Number(row.normalMinutes), overtimeMinutes: Number(row.overtimeMinutes), note: String(row.note), version: Number(row.version), updatedBy: String(row.updatedBy), updatedAt: String(row.updatedAt) };
}

function utcTimestamp(value: unknown): string | null {
  if (value == null || value === "") return null;
  const text = String(value);
  const time = new Date(/(?:Z|[+-]\d\d:\d\d)$/u.test(text) ? text : `${text.replace(" ", "T")}Z`);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

function monitoringRecord(row: RowDataPacket, sequence: number): MonitoringHistoryEntry {
  let metadata: Record<string, unknown> = {};
  try { const parsed: unknown = JSON.parse(String(row.note ?? "")); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>; } catch {}
  const finishedAt = utcTimestamp(metadata.reportedAt) ?? utcTimestamp(row.checkpointAt)!;
  const progress = metadata.progressPercent ?? row.progressFinal ?? row.progressSeen;
  return { id: String(row.id), planId: String(row.planId), reviewerId: row.reviewerId == null ? null : String(row.reviewerId),
    reviewerName: String(row.reviewerName ?? "Pemeriksa tidak tercatat"), reviewerRole: row.reviewerRole == null ? null : String(row.reviewerRole), sequence,
    workDate: new Date(new Date(finishedAt).getTime() + 7 * 3600_000).toISOString().slice(0, 10),
    startedAt: null, finishedAt, workedMinutes: null,
    status: String(metadata.actualStatus ?? row.status ?? "").trim().toLowerCase() || null,
    progress: progress != null && Number.isFinite(Number(progress)) ? Math.max(0, Math.min(100, Number(progress))) : null,
    note: typeof metadata.note === "string" ? metadata.note : Object.keys(metadata).length ? null : row.note == null ? null : String(row.note) };
}

function reviewDateBounds(start: string, end: string): string[] {
  return [start, end].map((date, index) => new Date(new Date(`${date}T00:00:00Z`).getTime() - 7 * 3600_000 + index * 24 * 3600_000).toISOString().slice(0, 19).replace("T", " "));
}

function monitoringScope(session: WebSession, params: unknown[]) {
  if (session.user.scope.canViewAllUnits) return "1 = 1";
  if (session.user.roleProfile?.scopeBasis === "SELF_ONLY" && !session.user.scope.canViewAssignedUnits) {
    params.push(session.user.employeeId); return "p.assigned_user_id = ?";
  }
  if (["OWN_DIVISION", "ASSIGNED_DIVISIONS"].includes(session.user.roleProfile?.scopeBasis ?? "")) {
    const ids = [...new Set([...session.user.scope.divisionIds, ...session.user.scope.managedDivisionIds])];
    if (!ids.length) return "1 = 0";
    const unit = unitScope(session, "cd.car_id", params);
    params.push(...ids); return `(${unit} AND cd.division_id IN (${ids.map(() => "?").join(",")}))`;
  }
  return unitScope(session, "cd.car_id", params);
}

function storageError(error: unknown): never {
  if (typeof error === "object" && error !== null && "code" in error) {
    if (error.code === "ER_NO_SUCH_TABLE") throw new WorkHoursError("WORK_HOURS_STORAGE_UNAVAILABLE", 503, "Penyimpanan jam kontrol belum tersedia. Hubungi admin.");
    if (error.code === "ER_DUP_ENTRY") throw new WorkHoursError("WORK_HOURS_CONFLICT", 409, "Data jam sudah berubah. Muat ulang sebelum menyimpan.");
  }
  throw error;
}

export class MySqlWorkHoursRepository implements WorkHoursRepository {
  constructor(private readonly poolFactory: () => Pick<Pool, "query" | "getConnection"> = getMySqlPool) {}

  async listEmployees(session: WebSession, start: string, end: string) {
    const params: unknown[] = [];
    const controlScope = employeeScope(session, params);
    const scope = employeeScope(session, params);
    const actualParams: unknown[] = [start, end];
    const actualScope = unitScope(session, "scoped_countdown.car_id", actualParams);
    const actualMember = `EXISTS (SELECT 1 FROM sm_jobdesc_plan scoped_plan JOIN sm_jobdesc_countdown scoped_countdown ON scoped_countdown.id = scoped_plan.core_id WHERE scoped_plan.assigned_user_id = e.employee_id AND scoped_plan.task_date BETWEEN ? AND ? AND ${actualScope})`;
    const reviewParams: unknown[] = reviewDateBounds(start, end);
    const reviewScope = unitScope(session, "review_countdown.car_id", reviewParams);
    const reviewMember = `EXISTS (SELECT 1 FROM sm_jobdesc_validation review_row JOIN sm_jobdesc_plan review_plan ON review_plan.id = review_row.plandaily_id JOIN sm_jobdesc_countdown review_countdown ON review_countdown.id = review_plan.core_id WHERE review_row.validated_by_user_id = e.employee_id AND COALESCE(review_row.checkpoint_time, review_row.created_at) >= ? AND COALESCE(review_row.checkpoint_time, review_row.created_at) < ? AND ${reviewScope})`;
    const onlySelf = session.user.roleProfile?.scopeBasis === "SELF_ONLY" && !session.user.scope.canViewAllUnits && !session.user.scope.canViewAssignedUnits;
    const [rows] = await this.poolFactory().query<RowDataPacket[]>(`SELECT ${employeeColumns}, (${controlScope}) AS controlScopeAllowed ${employeeJoins} WHERE e.is_active = 1 AND ${reportEmployee} AND (${scope}${onlySelf ? "" : ` OR ${actualMember} OR ${reviewMember}`}) ORDER BY e.full_name, e.employee_id`, onlySelf ? params : [...params, ...actualParams, ...reviewParams]);
    return rows.map(employeeRecord);
  }

  async listUnits(session: WebSession) {
    const params: unknown[] = [];
    const scope = unitScope(session, "c.id", params);
    const [rows] = await this.poolFactory().query<RowDataPacket[]>(`SELECT c.id AS value, COALESCE(c.unit_name, c.id) AS label FROM cars c WHERE ${scope} ORDER BY c.unit_name, c.id`, params);
    return rows.map((row) => ({ value: String(row.value), label: String(row.label) }));
  }

  async listControls(session: WebSession, start: string, end: string) {
    const params: unknown[] = [start, end];
    const scope = employeeScope(session, params);
    try {
      const [rows] = await this.poolFactory().query<RowDataPacket[]>(`SELECT ${controlColumns} FROM sm_employee_control_hours h JOIN sm_employee e ON e.employee_id = h.employee_id LEFT JOIN sm_divisi d ON d.id = e.division_id LEFT JOIN sm_role r ON r.id = e.role_id WHERE h.work_date BETWEEN ? AND ? AND h.deleted_at IS NULL AND e.is_active = 1 AND ${reportEmployee} AND ${scope} ORDER BY h.work_date, h.employee_id`, params);
      return { controls: rows.map(controlRecord), storageAvailable: true };
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ER_NO_SUCH_TABLE") return { controls: [], storageAvailable: false };
      throw error;
    }
  }

  async listMonitoring(session: WebSession, options: { start?: string; end?: string; planId?: string }) {
    const params: unknown[] = [];
    const clauses = [monitoringScope(session, params)];
    if (options.planId) { clauses.push("v.plandaily_id = ?"); params.push(options.planId); }
    if (options.start && options.end) {
      clauses.push("COALESCE(v.checkpoint_time, v.created_at) >= ? AND COALESCE(v.checkpoint_time, v.created_at) < ? AND rp.approval_rank >= 1");
      params.push(...reviewDateBounds(options.start, options.end));
    }
    const [rows] = await this.poolFactory().query<RowDataPacket[]>(`SELECT v.id, v.plandaily_id AS planId, v.validated_by_user_id AS reviewerId,
      e.full_name AS reviewerName, r.role_name AS reviewerRole, v.status, v.progress_seen AS progressSeen, v.progress_final AS progressFinal, v.note,
      DATE_FORMAT(COALESCE(v.checkpoint_time, v.created_at), '%Y-%m-%d %H:%i:%s') AS checkpointAt
      FROM sm_jobdesc_validation v JOIN sm_jobdesc_plan p ON p.id = v.plandaily_id JOIN sm_jobdesc_countdown cd ON cd.id = p.core_id
      LEFT JOIN sm_employee e ON e.employee_id = v.validated_by_user_id LEFT JOIN sm_role r ON r.id = e.role_id
      LEFT JOIN sys_role_profiles rp ON rp.role_id = e.role_id
      WHERE ${clauses.join(" AND ")} ORDER BY COALESCE(v.checkpoint_time, v.created_at), v.created_at, v.id`, params);
    const counts = new Map<string, number>();
    return rows.map((row) => { const key = `${row.planId}|${row.reviewerId ?? ""}`; const sequence = (counts.get(key) ?? 0) + 1; counts.set(key, sequence); return monitoringRecord(row, sequence); });
  }

  private async lockedEmployee(connection: PoolConnection, session: WebSession, employeeId: string) {
    const params: unknown[] = [employeeId];
    const scope = employeeScope(session, params);
    const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${employeeColumns} ${employeeJoins} WHERE e.employee_id = ? AND e.is_active = 1 AND ${reportEmployee} AND ${scope} FOR UPDATE`, params);
    if (!rows[0] || !canManageEmployeeHours(session, employeeRecord(rows[0]))) throw new WorkHoursError("WORK_HOURS_FORBIDDEN", 403, "Anda tidak memiliki akses mengubah jam karyawan ini.");
  }

  async saveControl(session: WebSession, input: SaveWorkHoursControl) {
    if (!canManageWorkHours(session)) throw new WorkHoursError("WORK_HOURS_FORBIDDEN", 403, "Anda tidak memiliki akses mengubah jam kontrol.");
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      await this.lockedEmployee(connection, session, input.employeeId);
      const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${controlColumns} FROM sm_employee_control_hours h WHERE h.employee_id = ? AND h.work_date = ? AND h.deleted_at IS NULL FOR UPDATE`, [input.employeeId, input.workDate]);
      const previous = rows[0];
      if ((previous && Number(previous.version) !== input.expectedVersion) || (!previous && input.expectedVersion !== null)) throw new WorkHoursError("WORK_HOURS_CONFLICT", 409, "Data jam sudah berubah. Muat ulang sebelum menyimpan.");
      const id = previous ? String(previous.id) : randomUUID();
      if (previous) {
        const snapshot = JSON.stringify({ ...controlRecord(previous), changedBy: session.user.employeeId });
        const [result] = await connection.query<ResultSetHeader>(`UPDATE sm_employee_control_hours SET history = JSON_ARRAY_APPEND(COALESCE(history, JSON_ARRAY()), '$', CAST(? AS JSON)), normal_minutes = ?, overtime_minutes = ?, note = ?, version = version + 1, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND version = ? AND deleted_at IS NULL`, [snapshot, input.normalMinutes, input.overtimeMinutes, input.note, session.user.employeeId, id, input.expectedVersion]);
        if (result.affectedRows !== 1) throw new WorkHoursError("WORK_HOURS_CONFLICT", 409, "Data jam sudah berubah. Muat ulang sebelum menyimpan.");
      } else {
        await connection.query(`INSERT INTO sm_employee_control_hours (id, employee_id, work_date, normal_minutes, overtime_minutes, note, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, input.employeeId, input.workDate, input.normalMinutes, input.overtimeMinutes, input.note, session.user.employeeId, session.user.employeeId]);
      }
      const [saved] = await connection.query<RowDataPacket[]>(`SELECT ${controlColumns} FROM sm_employee_control_hours h WHERE h.id = ?`, [id]);
      if (!saved[0]) throw new Error("WORK_HOURS_SAVE_FAILED");
      await connection.commit();
      return controlRecord(saved[0]);
    } catch (error) { await connection.rollback(); return storageError(error); }
    finally { connection.release(); }
  }

  async deleteControl(session: WebSession, id: string, expectedVersion: number) {
    if (!canManageWorkHours(session)) throw new WorkHoursError("WORK_HOURS_FORBIDDEN", 403, "Anda tidak memiliki akses menghapus jam kontrol.");
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      const [identity] = await connection.query<RowDataPacket[]>(`SELECT h.employee_id AS employeeId FROM sm_employee_control_hours h WHERE h.id = ? AND h.deleted_at IS NULL`, [id]);
      if (!identity[0]) throw new WorkHoursError("WORK_HOURS_NOT_FOUND", 404, "Data jam kontrol tidak ditemukan.");
      await this.lockedEmployee(connection, session, String(identity[0].employeeId));
      const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${controlColumns} FROM sm_employee_control_hours h WHERE h.id = ? AND h.deleted_at IS NULL FOR UPDATE`, [id]);
      const row = rows[0];
      if (!row) throw new WorkHoursError("WORK_HOURS_NOT_FOUND", 404, "Data jam kontrol tidak ditemukan.");
      if (Number(row.version) !== expectedVersion) throw new WorkHoursError("WORK_HOURS_CONFLICT", 409, "Data jam sudah berubah. Muat ulang sebelum menghapus.");
      const [result] = await connection.query<ResultSetHeader>(`UPDATE sm_employee_control_hours SET deleted_at = CURRENT_TIMESTAMP, deleted_by = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP, version = version + 1 WHERE id = ? AND version = ? AND deleted_at IS NULL`, [session.user.employeeId, session.user.employeeId, id, expectedVersion]);
      if (result.affectedRows !== 1) throw new WorkHoursError("WORK_HOURS_CONFLICT", 409, "Data jam sudah berubah. Muat ulang sebelum menghapus.");
      await connection.commit();
    } catch (error) { await connection.rollback(); storageError(error); }
    finally { connection.release(); }
  }
}
