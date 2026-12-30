import type { Pool, RowDataPacket } from "mysql2/promise";
import type { AuthScope } from "@smsystem/contracts/auth";
import type { UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import { qualifyTable } from "@/db/identifier";

export async function findPartMaterials(pool: Pick<Pool, "query">, warehouseDb: string, params: {
  unitId: string; panelId: number; scope: AuthScope; canViewMaterials?: boolean;
}): Promise<Pick<UnitPanelDetail, "materials" | "warnings">> {
  if (!params.canViewMaterials) return {};
  const values: unknown[] = [params.unitId, params.panelId];
  let division = "";
  if (!params.scope.canViewAllUnits && !params.scope.unitIds.includes(params.unitId)) {
    const divisions = [...new Set([...params.scope.divisionIds, ...params.scope.managedDivisionIds])];
    if (!divisions.length) return {};
    division = ` AND u.division_id IN (${divisions.map(() => "?").join(",")})`;
    values.push(...divisions);
  }
  const wh = (table: string) => qualifyTable(warehouseDb, table);
  let recorded: RowDataPacket[] = [];
  const map = (row: RowDataPacket) => ({ id: String(row.id), countdownId: String(row.countdownId), itemName: String(row.itemName), uom: String(row.uom), consumedQuantity: String(row.consumedQuantity), reversedQuantity: row.reversedQuantity == null ? null : String(row.reversedQuantity), netQuantity: row.netQuantity == null ? null : String(row.netQuantity), employeeName: String(row.employeeName), usageDate: String(row.usageDate) });
  try {
    [recorded] = await pool.query<RowDataPacket[]>(`
      SELECT u.id,u.countdown_id AS countdownId,u.item_name AS itemName,u.uom,
        CAST(u.qty AS CHAR) AS consumedQuantity,NULL AS reversedQuantity,NULL AS netQuantity,
        COALESCE(u.employee_name,'-') AS employeeName,DATE_FORMAT(u.usage_date,'%Y-%m-%d') AS usageDate
      FROM ${wh("wh_material_usage")} u
      JOIN sm_jobdesc_countdown cd ON cd.id=u.countdown_id AND cd.car_id=u.car_id
      WHERE u.car_id=? AND cd.panel_id=?${division}
      ORDER BY u.usage_date DESC,u.id`, values);
    if (!recorded.length) return { materials: [] };
    const [rows] = await pool.query<RowDataPacket[]>(`
      SELECT u.id, u.countdown_id AS countdownId, m.item_name AS itemName, m.uom,
        CAST(SUM(CASE WHEN h.movement_type='CONSUMPTION' THEN i.base_qty ELSE 0 END) AS CHAR) AS consumedQuantity,
        CAST(SUM(CASE WHEN h.movement_type='REVERSAL' THEN i.base_qty ELSE 0 END) AS CHAR) AS reversedQuantity,
        CAST(SUM(CASE WHEN i.source_balance_id IS NOT NULL THEN i.base_qty ELSE -i.base_qty END) AS CHAR) AS netQuantity,
        COALESCE(u.employee_name,'-') AS employeeName, DATE_FORMAT(u.usage_date,'%Y-%m-%d') AS usageDate
      FROM ${wh("wh_material_usage")} u
      JOIN sm_jobdesc_countdown cd ON cd.id=u.countdown_id AND cd.car_id=u.car_id
      JOIN ${wh("wh_inventory_movement_items")} i ON i.material_usage_id=u.id
      JOIN ${wh("wh_item_master")} m ON m.id=i.item_id
      JOIN ${wh("wh_inventory_movements")} h ON h.id=i.movement_id AND h.movement_status='POSTED'
      LEFT JOIN ${wh("wh_inventory_movements")} original ON original.id=h.reverses_movement_id
      WHERE u.car_id=? AND cd.panel_id=?${division}
        AND (h.movement_type='CONSUMPTION' OR (h.movement_type='REVERSAL' AND original.movement_type='CONSUMPTION'))
      GROUP BY u.id,u.countdown_id,m.item_name,m.uom,u.employee_name,u.usage_date
      ORDER BY u.usage_date DESC,u.id`, values);
    const posted = new Map(rows.map(row => [String(row.id), row]));
    return {
      materials: recorded.map(row => map(posted.get(String(row.id)) ?? row)),
      ...(recorded.some(row => !posted.has(String(row.id))) ? { warnings: ["Sebagian bahan memakai catatan penggunaan lama. Jumlah pengembalian dan pemakaian bersih belum tersedia."] } : {}),
    };
  } catch (error) {
    if (!["ER_NO_SUCH_TABLE", "ER_BAD_FIELD_ERROR", "ER_TABLEACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR"].includes((error as { code?: string }).code ?? "")) throw error;
    return { materials: recorded.map(map), warnings: [recorded.length ? "Bahan ditampilkan dari catatan penggunaan. Jumlah pengembalian dan pemakaian bersih belum tersedia." : "Data penggunaan bahan belum tersedia. Pekerjaan dan dokumen tetap dapat dilihat."] };
  }
}
