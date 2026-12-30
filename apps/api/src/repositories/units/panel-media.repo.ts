import { randomUUID } from "node:crypto";
import type { AuthScope } from "@smsystem/contracts/auth";
import type { PanelMediaDestination, PanelMediaRecord } from "@smsystem/contracts/panel-media";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { getMySqlPool } from "@/db/mysql";
import { UnitsRepository } from "./units.repo";
import { MySqlAuthContextRepository } from "@/repositories/auth-context/auth-context.repo";
import { documentHash, runBusinessTransaction } from "@/services/transactions/business-transaction";
import { validateUploadTicketForPublicUrl } from "@/security/upload-ticket";

export interface PanelMediaContext {
  unitId: string;
  panelId: number;
  panelName: string;
}
export interface PanelMediaScope extends PanelMediaContext {
  employeeId: string;
  scope: AuthScope;
}
export type VendorMediaContext = Omit<PanelMediaContext, "panelId"> & { panelId: number | null };
type VendorMediaScope = VendorMediaContext & { employeeId: string; scope: AuthScope; vendorId: string };
export interface PanelMediaSourceRows {
  media: PanelMediaRecord[];
  destinations: PanelMediaDestination[];
}
export interface PanelMediaRepository {
  findPanel(unitId: string, panelId: number, employeeId: string, scope: AuthScope): Promise<PanelMediaContext | null>;
  listInitial(params: PanelMediaScope): Promise<PanelMediaSourceRows>;
  listCatalog?(params: PanelMediaScope): Promise<PanelMediaSourceRows>;
  listJobs(params: PanelMediaScope): Promise<PanelMediaSourceRows>;
  listSpf(params: PanelMediaScope): Promise<PanelMediaSourceRows>;
  listVendor(params: PanelMediaScope | VendorMediaScope): Promise<PanelMediaSourceRows>;
  findVendorPanel(wovId: string, employeeId: string, scope: AuthScope): Promise<VendorMediaContext | null>;
  createInitial(params: PanelMediaContext & { url: string; caption: string | null }): Promise<{ id: string }>;
  createVendor(params: VendorMediaContext & { sourceId: string; url: string; caption: string | null; mediaType: "PHOTO" | "VIDEO"; employeeId: string }): Promise<{ id: string }>;
}

function scopeSql(params: Pick<PanelMediaScope, "employeeId" | "scope">, values: unknown[], vendor = false): string {
  if (params.scope.canViewAllUnits) return "1 = 1";
  const conditions: string[] = [];
  const car = vendor ? "w.car_id" : "cd.car_id";
  if (vendor) { conditions.push("w.requested_by = ?"); values.push(params.employeeId); }
  if (params.scope.unitIds.length) {
    conditions.push(`${car} IN (${params.scope.unitIds.map(() => "?").join(",")})`);
    values.push(...params.scope.unitIds);
  }
  if (params.scope.divisionIds.length) {
    conditions.push(`${vendor ? "req" : "cd"}.division_id IN (${params.scope.divisionIds.map(() => "?").join(",")})`);
    values.push(...params.scope.divisionIds);
  }
  if (params.scope.canViewAssignedUnits) {
    conditions.push(`EXISTS (SELECT 1 FROM car_project_assignment assignment WHERE assignment.car_id = ${car}
      AND assignment.ended_at IS NULL AND (assignment.kp_id = ? OR assignment.advisor_id = ? OR assignment.kd_id = ?))`);
    values.push(params.employeeId, params.employeeId, params.employeeId);
  }
  return conditions.length ? `(${conditions.join(" OR ")})` : "1 = 0";
}

export class MySqlPanelMediaRepository implements PanelMediaRepository {
  constructor(
    private readonly env: ApiEnv = getApiEnv(),
    private readonly poolFactory: () => Pool = () => getMySqlPool(env),
    private readonly units: Pick<UnitsRepository, "findUnitSummary"> = new UnitsRepository(poolFactory, env),
  ) {}

  private async vendorRelation() {
    const [columns] = await this.poolFactory().query<Array<RowDataPacket & { tableName: string; columnName: string }>>(
      "SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('vnd_wo_vendor','pur_pr_header','vnd_wo_vendor_media')",
      [this.env.PURCHASE_DB_NAME],
    );
    const hasColumn = (table: string, column: string) => columns.some((row) => row.tableName === table && row.columnName === column);
    const panelColumns = [
      hasColumn("vnd_wo_vendor", "master_panel_id") ? "w.master_panel_id" : null,
      hasColumn("pur_pr_header", "master_panel_id") ? "pr.master_panel_id" : null,
      hasColumn("pur_pr_header", "panel_id") ? "pr.panel_id" : null,
      "cd.panel_id",
    ].filter(Boolean);
    return { panel: panelColumns.length === 1 ? panelColumns[0]! : `COALESCE(${panelColumns.join(",")})`, mediaReady: hasColumn("vnd_wo_vendor_media", "wov_id") };
  }

  async findPanel(unitId: string, panelId: number, employeeId: string, scope: AuthScope) {
    const unit = await this.units.findUnitSummary({ unitId, employeeId, scope });
    if (!unit || unit.unitType === "VIRTUAL") return null;
    const [rows] = await this.poolFactory().query<Array<RowDataPacket & { panelName: string }>>(
      "SELECT COALESCE(NULLIF(name_part, ''), NULLIF(panel_name, ''), 'Panel / part') AS panelName FROM master_panels WHERE id = ? AND car_id = ? LIMIT 1",
      [panelId, unitId],
    );
    return rows[0] ? { unitId, panelId, panelName: rows[0].panelName } : null;
  }

  async listCatalog(params: PanelMediaScope): Promise<PanelMediaSourceRows> {
    const [rows] = await this.poolFactory().query<Array<RowDataPacket & { id: string; sourceId: string; url: string; caption: string | null; date: string | null }>>(
      `SELECT CAST(img.id AS CHAR) AS id, CAST(img.panel_id AS CHAR) AS sourceId,
        img.url_image AS url, img.caption, DATE_FORMAT(img.created_at, '%Y-%m-%d %H:%i:%s') AS date
       FROM master_panels panel
       JOIN catalog_panel_images img ON img.panel_id=panel.panel_id
       WHERE panel.car_id=? AND panel.id=? ORDER BY img.sort_order,img.id`, [params.unitId, params.panelId],
    );
    return { media: rows.map(row => ({ ...row, id: `CATALOG:${row.id}`, source: "CATALOG", label: "Referensi catalog", photoType: null, processUrl: `/units/${encodeURIComponent(params.unitId)}?tab=catalog`, canDownload: false, mediaType: "PHOTO" })), destinations: [] };
  }

  async listInitial(params: PanelMediaScope): Promise<PanelMediaSourceRows> {
    const [rows] = await this.poolFactory().query<Array<RowDataPacket & { id: string; url: string; caption: string | null; date: string | null }>>(
      `SELECT CAST(img.id AS CHAR) AS id, img.url_image AS url, img.caption,
        DATE_FORMAT(img.created_at, '%Y-%m-%d %H:%i:%s') AS date
       FROM masterpanel_images img JOIN master_panels panel ON panel.id = img.part_id
       WHERE panel.car_id = ? AND panel.id = ? ORDER BY img.sort_order, img.id`,
      [params.unitId, params.panelId],
    );
    return {
      media: rows.map((row) => ({ ...row, id: `INITIAL:${row.id}`, source: "INITIAL", sourceId: String(params.panelId), label: "Pendataan awal", photoType: null, processUrl: null, canDownload: false, mediaType: /\.mp4(?:\?|$)/iu.test(row.url) ? "VIDEO" : "PHOTO" })),
      destinations: [{ id: `INITIAL:${params.panelId}`, source: "INITIAL", sourceId: String(params.panelId), label: "Pendataan awal", date: null, processUrl: null, canUpload: true, reason: null, jobName: "Pendataan", panelName: params.panelName }],
    };
  }

  async listJobs(params: PanelMediaScope): Promise<PanelMediaSourceRows> {
    const values: unknown[] = [params.unitId, params.panelId];
    const scope = scopeSql(params, values);
    const [jobs] = await this.poolFactory().query<Array<RowDataPacket & { actualId: string; jobName: string; description: string; employeeName: string; workDate: string | null; submitted: number }>>(
      `SELECT a.id AS actualId, COALESCE(NULLIF(jt.job_name, ''), NULLIF(cd.work_description, ''), 'Jobdesc') AS jobName,
         COALESCE(p.jobdescription, '') AS description, COALESCE(e.full_name, p.assigned_user_id, '') AS employeeName,
         DATE_FORMAT(COALESCE(DATE(a.start_time), p.task_date, DATE(a.created_at)), '%Y-%m-%d') AS workDate,
         COALESCE(a.submitted_to_ledger, 0) AS submitted
       FROM sm_jobdesc_actual a JOIN sm_jobdesc_plan p ON p.id = a.plandaily_id
       JOIN sm_jobdesc_countdown cd ON cd.id = p.core_id
       LEFT JOIN master_job_types jt ON jt.id = cd.job_type_id
       LEFT JOIN sm_employee e ON e.employee_id = p.assigned_user_id
       WHERE cd.car_id = ? AND cd.panel_id = ? AND ${scope}
       ORDER BY COALESCE(p.task_date, DATE(a.created_at)) DESC, a.id`, values,
    );
    if (!jobs.length) return { media: [], destinations: [] };
    const destinations: PanelMediaDestination[] = jobs.map((job) => ({
      id: `JOBDESC:${job.actualId}`, source: "JOBDESC", sourceId: job.actualId,
      label: [job.jobName, job.description, job.employeeName].filter(Boolean).join(" · "), date: job.workDate,
      processUrl: `/gallery?${new URLSearchParams({ date: job.workDate ?? "", unitId: params.unitId, panelId: String(params.panelId), actualId: job.actualId })}`, canUpload: !Number(job.submitted),
      reason: Number(job.submitted) ? "Aktual sudah masuk rekapan." : null,
      jobName: job.jobName, panelName: params.panelName,
    }));
    const ids = jobs.map((job) => job.actualId);
    const placeholders = ids.map(() => "?").join(",");
    const [photos] = await this.poolFactory().query<Array<RowDataPacket & { id: string; sourceId: string; url: string; caption: string | null; date: string | null; photoType: string }>>(
      `SELECT CONCAT('TEMP:', photo.id) AS id, photo.actual_id AS sourceId, photo.photo_url AS url,
         photo.caption, DATE_FORMAT(photo.uploaded_at, '%Y-%m-%d %H:%i:%s') AS date, UPPER(TRIM(photo.photo_type)) AS photoType
       FROM sm_work_photos_temp photo WHERE photo.actual_id IN (${placeholders})
       UNION ALL
       SELECT CONCAT('LEDGER:', photo.id) AS id, ledger.actual_id AS sourceId, photo.photo_url AS url,
         photo.caption, DATE_FORMAT(COALESCE(photo.taken_at, photo.created_at), '%Y-%m-%d %H:%i:%s') AS date, UPPER(TRIM(photo.photo_type)) AS photoType
       FROM sm_work_ledger_photos photo JOIN sm_work_ledger ledger ON ledger.id = photo.ledger_id
       WHERE ledger.actual_id IN (${placeholders})`, [...ids, ...ids],
    );
    const byActual = new Map(destinations.map((item) => [item.sourceId, item]));
    const media: PanelMediaRecord[] = photos.map((photo) => ({
      ...photo, id: `JOBDESC:${photo.id}`, source: "JOBDESC", label: byActual.get(photo.sourceId)!.label,
      photoType: ["BEFORE", "PROCESS", "AFTER", "DEFECT"].includes(photo.photoType) ? photo.photoType as PanelMediaRecord["photoType"] : null,
      processUrl: byActual.get(photo.sourceId)!.processUrl, canDownload: false, mediaType: /\.mp4(?:\?|$)/iu.test(photo.url) ? "VIDEO" : "PHOTO",
    }));
    return { media, destinations };
  }

  async listSpf(params: PanelMediaScope): Promise<PanelMediaSourceRows> {
    const items = qualifyTable(this.env.CLIENT_DB_NAME, "sm_progress_items");
    const periods = qualifyTable(this.env.CLIENT_DB_NAME, "sm_progress_periods");
    const mediaTable = qualifyTable(this.env.CLIENT_DB_NAME, "sm_progress_media");
    const values: unknown[] = [params.unitId, params.panelId];
    let scope = "1 = 1";
    if (!params.scope.canViewAllUnits && !params.scope.unitIds.includes(params.unitId)) {
      const divisions = [...new Set([...params.scope.divisionIds, ...params.scope.managedDivisionIds])];
      scope = divisions.length ? `i.source_type IN ('SMS_DB','SYSTEM') AND EXISTS (SELECT 1 FROM sm_work_ledger l WHERE l.id COLLATE utf8mb4_unicode_ci = i.source_id COLLATE utf8mb4_unicode_ci AND l.division_id IN (${divisions.map(() => "?").join(",")}))` : "1 = 0";
      values.push(...divisions);
    }
    const [rows] = await this.poolFactory().query<Array<RowDataPacket & { id: string; label: string; date: string | null; editable: number }>>(
      `SELECT i.id, COALESCE(NULLIF(i.customer_description, ''), NULLIF(i.original_description, ''), 'SPF') AS label,
         DATE_FORMAT(COALESCE(i.work_date, i.created_at), '%Y-%m-%d') AS date,
         (i.period_id IS NULL OR period.workflow_status IN ('DRAFT', 'REJECTED')) AS editable
       FROM ${items} i LEFT JOIN ${periods} period ON period.id = i.period_id
       WHERE i.car_id = ? AND COALESCE(i.master_panel_id, i.panel_id) = ? AND (${scope})
       ORDER BY i.created_at DESC, i.id`, values,
    );
    const destinations: PanelMediaDestination[] = rows.map((row) => ({
      id: `SPF:${row.id}`, source: "SPF", sourceId: row.id, label: row.label, date: row.date,
      processUrl: `/spf/items/${encodeURIComponent(row.id)}`, canUpload: Boolean(Number(row.editable)), reason: Number(row.editable) ? null : "Periode SPF sudah diajukan atau diterbitkan.", jobName: row.label, panelName: params.panelName,
    }));
    if (!rows.length) return { media: [], destinations };
    const ids = rows.map((row) => row.id);
    const [photos] = await this.poolFactory().query<Array<RowDataPacket & { id: string; sourceId: string; url: string; caption: string | null; date: string | null; mediaType: string }>>(
      `SELECT m.id, m.item_id AS sourceId, COALESCE(NULLIF(m.media_url, ''), m.storage_key) AS url, m.caption, m.media_type AS mediaType,
         DATE_FORMAT(m.created_at, '%Y-%m-%d %H:%i:%s') AS date
       FROM ${mediaTable} m WHERE m.item_id IN (${ids.map(() => "?").join(",")}) ORDER BY m.created_at DESC, m.id`, ids,
    );
    const labels = new Map(destinations.map((item) => [item.sourceId, item.label]));
    return { destinations, media: photos.map((photo) => ({ ...photo, id: `SPF:${photo.id}`, url: /^https?:\/\//iu.test(photo.url) ? photo.url : `${this.env.R2_PUBLIC_URL?.replace(/\/$/u, "") ?? ""}/${photo.url.replace(/^\//u, "")}`, source: "SPF", label: labels.get(photo.sourceId)!, photoType: null, processUrl: `/spf/items/${encodeURIComponent(photo.sourceId)}`, canDownload: false, mediaType: photo.mediaType?.trim().toUpperCase() === "VIDEO" || /\.mp4(?:\?|$)/iu.test(photo.url) ? "VIDEO" : "PHOTO" })) };
  }

  async listVendor(params: PanelMediaScope | VendorMediaScope): Promise<PanelMediaSourceRows> {
    const vendor = qualifyTable(this.env.PURCHASE_DB_NAME, "vnd_wo_vendor");
    const pr = qualifyTable(this.env.PURCHASE_DB_NAME, "pur_pr_header");
    const prItems = qualifyTable(this.env.PURCHASE_DB_NAME, "pur_pr_items");
    const relation = await this.vendorRelation();
    const direct = "vendorId" in params;
    const values: unknown[] = [params.unitId, params.unitId, params.unitId, direct ? params.vendorId : params.panelId];
    const scope = scopeSql(params, values, true);
    const [rows] = await this.poolFactory().query<Array<RowDataPacket & { id: string; label: string; date: string | null; photoId: string | null; photoUrl: string | null }>>(
      `SELECT w.id, CONCAT(COALESCE(w.wov_number, 'WOV'), ' · ', COALESCE(w.vendor_name, ''), ' · ', COALESCE(w.item_name, '')) AS label,
        DATE_FORMAT(COALESCE(w.updated_at, w.created_at), '%Y-%m-%d %H:%i:%s') AS date,
        CAST(item.id AS CHAR) AS photoId, item.photo_url AS photoUrl
       FROM ${vendor} w LEFT JOIN ${pr} pr ON pr.id = w.pr_id AND pr.car_id = ?
       LEFT JOIN sm_jobdesc_countdown cd ON cd.id = w.core_id AND cd.car_id = ?
       LEFT JOIN sm_employee req ON req.employee_id = w.requested_by
       LEFT JOIN ${prItems} item ON item.pr_id = pr.id
       WHERE w.car_id = ? AND ${direct ? "w.id" : relation.panel} = ? AND ${scope}
       ORDER BY w.created_at DESC, w.id`, values,
    );
    const vendorMediaReady = relation.mediaReady;
    const destinations = [...new Map(rows.map((row) => [row.id, {
      id: `VENDOR:${row.id}`, source: "VENDOR" as const, sourceId: row.id, label: row.label, date: row.date,
      processUrl: `/vendor/${encodeURIComponent(row.id)}`, canUpload: vendorMediaReady,
      reason: vendorMediaReady ? null : "Lampiran vendor belum diaktifkan.", jobName: row.label, panelName: params.panelName,
    }])).values()];
    const media: PanelMediaRecord[] = rows.filter((row) => row.photoUrl).map((row) => ({
      id: `VENDOR:PR:${row.id}:${row.photoId}`, source: "VENDOR", sourceId: row.id,
      url: row.photoUrl!, caption: null, label: `Lampiran PR · ${row.label}`, date: row.date,
      photoType: null, processUrl: `/vendor/${encodeURIComponent(row.id)}`, canDownload: false, mediaType: /\.mp4(?:\?|$)/iu.test(row.photoUrl!) ? "VIDEO" : "PHOTO",
    }));
    if (vendorMediaReady && destinations.length) {
      const ids = destinations.map((item) => item.sourceId);
      const [photos] = await this.poolFactory().query<Array<RowDataPacket & { id: string; sourceId: string; url: string; caption: string | null; date: string | null; mediaType: "PHOTO" | "VIDEO" }>>(
        `SELECT m.id, m.wov_id AS sourceId, m.media_url AS url, m.media_type AS mediaType, m.caption,
          DATE_FORMAT(m.created_at, '%Y-%m-%d %H:%i:%s') AS date
         FROM ${qualifyTable(this.env.PURCHASE_DB_NAME, "vnd_wo_vendor_media")} m
         WHERE m.wov_id IN (${ids.map(() => "?").join(",")}) ORDER BY m.created_at DESC, m.id`, ids,
      );
      const labels = new Map(destinations.map((item) => [item.sourceId, item.label]));
      media.push(...photos.map((photo): PanelMediaRecord => ({ ...photo, id: `VENDOR:${photo.id}`, source: "VENDOR", label: labels.get(photo.sourceId)!, photoType: null, processUrl: `/vendor/${encodeURIComponent(photo.sourceId)}`, canDownload: false })));
    }
    return {
      destinations, media,
    };
  }

  async createInitial(params: PanelMediaContext & { url: string; caption: string | null }) {
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      const [panels] = await connection.query<RowDataPacket[]>(
        "SELECT id FROM master_panels WHERE id = ? AND car_id = ? FOR UPDATE", [params.panelId, params.unitId],
      );
      if (!panels.length) throw new Error("PANEL_MEDIA_NOT_FOUND");
      const [ids] = await connection.query<Array<RowDataPacket & { nextId: string; sortOrder: number }>>(
        `SELECT CAST(COALESCE(MAX(id), 0) + 1 AS CHAR) AS nextId,
          COALESCE(MAX(CASE WHEN part_id = ? THEN sort_order END), -1) + 1 AS sortOrder
         FROM masterpanel_images FOR UPDATE`, [params.panelId],
      );
      const { nextId, sortOrder } = ids[0]!;
      await connection.execute(
        "INSERT INTO masterpanel_images (id, part_id, url_image, caption, sort_order) VALUES (?, ?, ?, ?, ?)",
        [nextId, params.panelId, params.url, params.caption, sortOrder],
      );
      await connection.commit();
      return { id: `INITIAL:${nextId}` };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally { connection.release(); }
  }

  async findVendorPanel(wovId: string, employeeId: string, scope: AuthScope) {
    const current = await new MySqlAuthContextRepository(() => this.poolFactory()).findByEmployeeId(employeeId);
    if (!current || !current.permissions.includes("VENDOR_VIEW")) throw new Error("FORBIDDEN");
    scope = current.scope;
    const relation = await this.vendorRelation();
    const values: unknown[] = [wovId];
    const allowed = scopeSql({ employeeId, scope }, values, true);
    const [rows] = await this.poolFactory().query<Array<RowDataPacket & { unitId: string; panelId: number | null; panelName: string | null }>>(
      `SELECT w.car_id AS unitId, ${relation.panel} AS panelId,
        COALESCE(NULLIF(w.wov_number,''),'WOV') AS panelName
       FROM ${qualifyTable(this.env.PURCHASE_DB_NAME, "vnd_wo_vendor")} w
       LEFT JOIN ${qualifyTable(this.env.PURCHASE_DB_NAME, "pur_pr_header")} pr ON pr.id = w.pr_id AND pr.car_id = w.car_id
       LEFT JOIN sm_jobdesc_countdown cd ON cd.id = w.core_id AND cd.car_id = w.car_id
       LEFT JOIN sm_employee req ON req.employee_id=w.requested_by
       WHERE w.id = ? AND ${allowed} LIMIT 1`, values,
    );
    const row = rows[0];
    return row?.unitId ? { unitId: row.unitId, panelId: row.panelId == null ? null : Number(row.panelId), panelName: row.panelName || "WOV" } : null;
  }

  async createVendor(params: VendorMediaContext & { sourceId: string; url: string; caption: string | null; mediaType: "PHOTO" | "VIDEO"; employeeId: string }) {
    const relation = await this.vendorRelation();
    if (!relation.mediaReady) throw new Error("PANEL_MEDIA_NOT_READY");
    const pool = this.poolFactory();
    const current = async (database: Pick<Pool, "query">) => {
      const actor = await new MySqlAuthContextRepository(() => database).findByEmployeeId(params.employeeId);
      if (!actor || !actor.permissions.includes("VENDOR_VIEW") || !["VENDOR_CREATE", "VENDOR_UPDATE_STATUS", "VENDOR_RECEIVE"].some(permission => actor.permissions.includes(permission))) throw new Error("FORBIDDEN");
      return actor;
    };
    const actor = await current(pool);
    const context = await this.findVendorPanel(params.sourceId, actor.employeeId, actor.scope);
    if (!context || context.unitId !== params.unitId || context.panelId !== params.panelId) throw new Error("PANEL_MEDIA_NOT_FOUND");
    const request = { wovId: params.sourceId, unitId: params.unitId, panelId: params.panelId, url: params.url, caption: params.caption, mediaType: params.mediaType };
    const identity = `wov-media:${documentHash({ ...request, actor: params.employeeId })}`;
    return runBusinessTransaction(pool, this.env, { operationKey: identity, businessEventKey: identity, operationType: "vendor.media.create", actorId: params.employeeId, request }, async connection => {
      const actor = await current(connection);
      const values: unknown[] = [params.sourceId, params.unitId, params.panelId];
      const allowed = scopeSql({ employeeId: actor.employeeId, scope: actor.scope }, values, true);
      const [parents] = await connection.query<RowDataPacket[]>(`SELECT w.id FROM ${qualifyTable(this.env.PURCHASE_DB_NAME, "vnd_wo_vendor")} w
        LEFT JOIN ${qualifyTable(this.env.PURCHASE_DB_NAME, "pur_pr_header")} pr ON pr.id=w.pr_id AND pr.car_id=w.car_id
        LEFT JOIN sm_jobdesc_countdown cd ON cd.id=w.core_id AND cd.car_id=w.car_id
        LEFT JOIN sm_employee req ON req.employee_id=w.requested_by
        WHERE w.id=? AND w.car_id=? AND (${relation.panel} <=> ?) AND ${allowed} FOR UPDATE`, values);
      if (!parents.length) throw new Error("PANEL_MEDIA_NOT_FOUND");
      const url = new URL(params.url);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("INVALID_EXTERNAL_MEDIA_URL");
      if (!["drive.google.com", "docs.google.com"].includes(url.hostname.toLowerCase())) await validateUploadTicketForPublicUrl({ employeeId: actor.employeeId, publicUrl: params.url });
      const id = randomUUID();
      await connection.execute(`INSERT INTO ${qualifyTable(this.env.PURCHASE_DB_NAME, "vnd_wo_vendor_media")}
        (id,wov_id,media_url,media_type,caption,created_by) VALUES (?,?,?,?,?,?)`, [id, params.sourceId, params.url, params.mediaType, params.caption, actor.employeeId]);
      return { id: `VENDOR:${id}` };
    });
  }
}
