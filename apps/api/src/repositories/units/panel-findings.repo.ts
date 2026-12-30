import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PanelFinding, PanelFindingInput } from "@smsystem/contracts/panel-finding";
import { createHash, randomUUID } from "node:crypto";

type FindingRow = Omit<PanelFinding, "photos" | "canEdit"> & RowDataPacket;
export interface FindingAccess { actorId: string; allowedDivisionIds: number[] | null }
export const canWriteFinding = (access: FindingAccess, divisionId: number | null) =>
  access.allowedDivisionIds === null || (divisionId !== null && access.allowedDivisionIds.includes(divisionId));

export async function recordLegacyPanelFinding(connection: PoolConnection, panelId: number, actorId: string,
  notes: string | null | undefined, source: string, createIfMissing = true) {
  if (!notes?.trim()) return;
  const marker = /(?:^|\r?\n)[ \t]*Langkah perbaikan:[ \t]*(?:\r?\n)?/iu.exec(notes);
  const finding = marker ? notes.slice(0, marker.index).trim() : notes.trim();
  const description = marker ? notes.slice(marker.index + marker[0].length).trim() : null;
  const sourceKey = `${source}:${createHash("sha256").update(JSON.stringify([actorId, finding, description])).digest("hex").slice(0, 32)}`;
  await connection.query("SELECT id FROM master_panels WHERE id=? FOR UPDATE", [panelId]);
  const [authors] = await connection.query<Array<RowDataPacket & { divisionId: number | null }>>(
    `SELECT CASE WHEN COALESCE(parent.isteknis,d.isteknis)=1 THEN COALESCE(d.parent_id,d.id) ELSE NULL END divisionId
     FROM sm_employee e LEFT JOIN sm_divisi d ON d.id=e.division_id LEFT JOIN sm_divisi parent ON parent.id=d.parent_id WHERE e.employee_id=?`, [actorId]);
  const [existing] = await connection.query<Array<RowDataPacket & { id: string }>>("SELECT id FROM sm_panel_findings WHERE legacy_source_key=?", [sourceKey]);
  if (existing.length) return existing[0].id;
  if (!createIfMissing) return;
  const id = randomUUID();
  await connection.execute("INSERT INTO sm_panel_findings(id,master_panel_id,division_id,initial_finding,work_description,created_by,updated_by,legacy_source_key) VALUES(?,?,?,?,?,?,?,?)",
    [id, panelId, authors[0]?.divisionId ?? null, finding, description || null, actorId, actorId, sourceKey]);
  return id;
}

export class PanelFindingsRepository {
  constructor(private readonly poolFactory: () => Pool) {}

  async list(unitId: string, panelId: number, access: FindingAccess) {
    const pool = this.poolFactory();
    const [rows] = await pool.query<FindingRow[]>(`SELECT f.id, f.master_panel_id panelId, f.division_id divisionId,
      d.name divisionName, f.initial_finding initialFinding, f.work_description workDescription,
      f.created_by createdBy, e.full_name createdByName, f.version, f.legacy_source_key legacySourceKey,
      DATE_FORMAT(f.created_at,'%Y-%m-%d %H:%i:%s') createdAt, DATE_FORMAT(f.updated_at,'%Y-%m-%d %H:%i:%s') updatedAt
      FROM sm_panel_findings f JOIN master_panels mp ON mp.id=f.master_panel_id
      LEFT JOIN sm_divisi d ON d.id=f.division_id LEFT JOIN sm_employee e ON e.employee_id=f.created_by
      WHERE mp.car_id=? AND mp.id=? ORDER BY f.created_at DESC,f.id`, [unitId, panelId]);
    const [photos] = await pool.query<Array<RowDataPacket & { findingId: string; id: string; url: string; caption: string | null }>>(
      `SELECT fp.finding_id findingId,CAST(i.id AS CHAR) id,i.url_image url,i.caption
       FROM sm_panel_finding_photos fp JOIN sm_panel_findings f ON f.id=fp.finding_id
       JOIN masterpanel_images i ON i.id=fp.image_id JOIN master_panels mp ON mp.id=f.master_panel_id
       WHERE mp.car_id=? AND mp.id=? AND i.part_id=mp.id ORDER BY i.sort_order,i.id`, [unitId, panelId]);
    const [divisions] = await pool.query<Array<RowDataPacket & { value: number; label: string }>>(
      "SELECT id value,name label FROM sm_divisi ORDER BY name,id");
    return { findings: rows.map(row => ({ ...row, panelId: Number(row.panelId), divisionId: row.divisionId === null ? null : Number(row.divisionId), version: Number(row.version),
      canEdit: canWriteFinding(access, row.divisionId), photos: photos.filter(photo => photo.findingId === row.id).map(({ id, url, caption }) => ({ id, url, caption })) })),
      divisions: divisions.map(row => ({ value: Number(row.value), label: row.label, canWrite: canWriteFinding(access, Number(row.value)) })) };
  }

  async save(unitId: string, panelId: number, input: PanelFindingInput, access: FindingAccess) {
    if (!canWriteFinding(access, input.divisionId)) throw Error("PANEL_FINDING_FORBIDDEN");
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      const [panels] = await connection.query<RowDataPacket[]>("SELECT id FROM master_panels WHERE id=? AND car_id=? FOR UPDATE", [panelId, unitId]);
      if (!panels.length) throw Error("UNIT_PANEL_NOT_FOUND");
      const [divisions] = await connection.query<RowDataPacket[]>("SELECT id FROM sm_divisi WHERE id=?", [input.divisionId]);
      if (!divisions.length) throw Error("PANEL_FINDING_DIVISION_INVALID");
      const [existing] = await connection.query<Array<RowDataPacket & { master_panel_id: number; division_id: number | null; version: number; initial_finding: string; work_description: string | null; updated_by: string | null }>>(
        "SELECT master_panel_id,division_id,version,initial_finding,work_description,updated_by FROM sm_panel_findings WHERE id=? FOR UPDATE", [input.id]);
      const before = existing[0];
      if (before && (Number(before.master_panel_id) !== panelId || !canWriteFinding(access, before.division_id))) throw Error("PANEL_FINDING_FORBIDDEN");
      if (before && (input.expectedVersion === undefined || (Number(before.version) === input.expectedVersion + 1 && before.updated_by === access.actorId))) {
        const [links] = await connection.query<Array<RowDataPacket & { id: string }>>("SELECT CAST(image_id AS CHAR) id FROM sm_panel_finding_photos WHERE finding_id=? ORDER BY image_id", [input.id]);
        if (Number(before.division_id) !== input.divisionId || before.initial_finding !== input.initialFinding || before.work_description !== input.workDescription || JSON.stringify(links.map(x => x.id).sort()) !== JSON.stringify([...input.photoIds].sort())) throw Error("PANEL_FINDING_CONFLICT");
        await connection.commit();
        return { id: input.id, reused: true };
      }
      if (before && Number(before.version) !== input.expectedVersion) throw Error("PANEL_FINDING_CONFLICT");
      if (!before && input.expectedVersion !== undefined) throw Error("PANEL_FINDING_CONFLICT");
      await this.validatePhotos(connection, panelId, input);
      if (before) {
        await connection.execute("UPDATE sm_panel_findings SET division_id=?,initial_finding=?,work_description=?,updated_by=?,version=version+1 WHERE id=?", [input.divisionId, input.initialFinding, input.workDescription, access.actorId, input.id]);
      } else {
        await connection.execute("INSERT INTO sm_panel_findings(id,master_panel_id,division_id,initial_finding,work_description,created_by,updated_by) VALUES(?,?,?,?,?,?,?)", [input.id, panelId, input.divisionId, input.initialFinding, input.workDescription, access.actorId, access.actorId]);
      }
      await connection.execute("DELETE FROM sm_panel_finding_photos WHERE finding_id=?", [input.id]);
      for (const imageId of input.photoIds) await connection.execute("INSERT INTO sm_panel_finding_photos(finding_id,image_id) VALUES(?,?)", [input.id, imageId]);
      await connection.commit();
      return { id: input.id, reused: false };
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }

  private async validatePhotos(connection: PoolConnection, panelId: number, input: PanelFindingInput) {
    for (const imageId of [...input.photoIds].sort()) {
      const [images] = await connection.query<RowDataPacket[]>("SELECT id FROM masterpanel_images WHERE id=? AND part_id=? FOR UPDATE", [imageId, panelId]);
      if (!images.length) throw Error("PANEL_FINDING_PHOTO_INVALID");
      const [links] = await connection.query<RowDataPacket[]>("SELECT finding_id FROM sm_panel_finding_photos WHERE image_id=? AND finding_id<>?", [imageId, input.id]);
      if (links.length) throw Error("PANEL_FINDING_PHOTO_ASSIGNED");
    }
  }
}
