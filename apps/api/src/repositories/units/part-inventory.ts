import type { Pool, RowDataPacket } from "mysql2/promise";
import type { UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import { qualifyTable } from "@/db/identifier";
import { uppercaseOperationalData } from "@/lib/operational-display";

export async function findPartInventory(pool: Pick<Pool, "query">, warehouseDb: string, params: {
  unitId: string; panelId: number; canViewInventory?: boolean;
}): Promise<Pick<UnitPanelDetail, "inventory" | "warnings">> {
  if (!params.canViewInventory) return {};
  const wh = (table: string) => qualifyTable(warehouseDb, table);
  const displayName = (value: string | null | undefined) => value == null ? null : uppercaseOperationalData({ name: value }).name;
  let positions: NonNullable<UnitPanelDetail["inventory"]>["positions"] = [];
  try {
    const [rows] = await pool.query<RowDataPacket[]>(`
      WITH links AS (
        SELECT a.balance_id balanceId,a.qty FROM ${wh("wh_part_allocations")} a
        JOIN master_panels p ON p.id=a.master_panel_id
        WHERE p.car_id=? AND p.id=? AND a.ended_at IS NULL
        UNION ALL
        SELECT b.id,b.qty FROM ${wh("wh_stock_card_items")} ci
        JOIN master_panels p ON p.id=ci.master_panel_id
        JOIN ${wh("wh_inventory_balances")} b ON b.stock_card_item_id=ci.id
        WHERE p.car_id=? AND p.id=? AND NOT EXISTS (
          SELECT 1 FROM ${wh("wh_part_allocations")} a WHERE a.balance_id=b.id AND a.ended_at IS NULL)
      )
      SELECT b.id,CAST(links.qty AS CHAR) quantity,m.uom,sl.label location,
        custodian.name custodian,b.condition_code AS \`condition\`
      FROM links JOIN ${wh("wh_inventory_balances")} b ON b.id=links.balanceId
      JOIN ${wh("wh_item_master")} m ON m.id=b.item_id
      LEFT JOIN ${wh("wh_inventory_items")} physical ON physical.id=b.inventory_item_id
      LEFT JOIN ${wh("wh_stock_card_items")} ci ON ci.id=b.stock_card_item_id
      LEFT JOIN ${wh("wh_stock_card")} sc ON sc.id=ci.stock_card_id
      LEFT JOIN ${wh("wh_storage_locations")} sl ON sl.id=b.location_id
      LEFT JOIN ${wh("wh_inventory_parties")} custodian ON custodian.id=b.custodian_party_id
      WHERE (b.qty>0 OR b.presence_active=1)
        AND (COALESCE(physical.current_car_id,sc.car_id) IS NULL OR COALESCE(physical.current_car_id,sc.car_id)=?)
      ORDER BY sl.label,custodian.name,b.id`, [params.unitId, params.panelId, params.unitId, params.panelId, params.unitId]);
    positions = rows.map(row => ({ id: String(row.id), quantity: String(row.quantity), uom: String(row.uom), location: displayName(row.location), custodian: displayName(row.custodian), condition: row.condition ?? null }));
    const [history] = await pool.query<RowDataPacket[]>(`
      SELECT i.id,h.movement_type type,DATE_FORMAT(h.occurred_at,'%Y-%m-%dT%H:%i:%s.%fZ') occurredAt,
        DATE_FORMAT(h.posted_at,'%Y-%m-%dT%H:%i:%s.%fZ') recordedAt,
        CAST(i.base_qty AS CHAR) quantity,m.uom,actor.full_name actor,
        src_location.label fromLocation,dst_location.label toLocation,
        src_party.name fromCustodian,dst_party.name toCustodian,h.reverses_movement_id reversalOf
      FROM ${wh("wh_inventory_movement_items")} i
      JOIN ${wh("wh_inventory_movements")} h ON h.id=i.movement_id AND h.movement_status='POSTED'
      JOIN ${wh("wh_item_master")} m ON m.id=i.item_id
      LEFT JOIN sm_employee actor ON actor.employee_id=h.actor_id
      LEFT JOIN ${wh("wh_inventory_balances")} src ON src.id=i.source_balance_id
      LEFT JOIN ${wh("wh_inventory_balances")} dst ON dst.id=i.destination_balance_id
      LEFT JOIN ${wh("wh_storage_locations")} src_location ON src_location.id=src.location_id
      LEFT JOIN ${wh("wh_storage_locations")} dst_location ON dst_location.id=dst.location_id
      LEFT JOIN ${wh("wh_inventory_parties")} src_party ON src_party.id=src.custodian_party_id
      LEFT JOIN ${wh("wh_inventory_parties")} dst_party ON dst_party.id=dst.custodian_party_id
      WHERE EXISTS (
        SELECT 1 FROM ${wh("wh_part_allocations")} a JOIN master_panels p ON p.id=a.master_panel_id
        WHERE p.car_id=? AND p.id=? AND (i.id=a.movement_item_id OR i.id=a.closed_movement_item_id
          OR (a.balance_id IN (i.source_balance_id,i.destination_balance_id)
            AND h.posted_at>=a.started_at AND (a.ended_at IS NULL OR h.posted_at<=a.ended_at)))
      ) OR EXISTS (
        SELECT 1 FROM ${wh("wh_stock_card_items")} ci JOIN master_panels p ON p.id=ci.master_panel_id
        JOIN ${wh("wh_inventory_balances")} b ON b.stock_card_item_id=ci.id
        WHERE p.car_id=? AND p.id=? AND b.id IN (i.source_balance_id,i.destination_balance_id)
          AND NOT EXISTS (SELECT 1 FROM ${wh("wh_part_allocations")} a WHERE a.balance_id=b.id AND a.started_at<=h.posted_at)
      ) OR EXISTS (
        SELECT 1 FROM ${wh("wh_transaction_items")} ti JOIN ${wh("wh_transactions")} t ON t.id=ti.transaction_id
        WHERE ti.id=i.transaction_item_id AND ti.master_panel_id=? AND t.car_id=?
      )
      ORDER BY h.occurred_at DESC,h.posted_at DESC,i.id`, [params.unitId, params.panelId, params.unitId, params.panelId, params.panelId, params.unitId]);
    return { inventory: { positions, history: history.map(row => ({
      id: String(row.id), type: String(row.type), occurredAt: String(row.occurredAt), recordedAt: String(row.recordedAt),
      quantity: String(row.quantity), uom: String(row.uom), actor: displayName(row.actor),
      fromLocation: displayName(row.fromLocation), toLocation: displayName(row.toLocation),
      fromCustodian: displayName(row.fromCustodian), toCustodian: displayName(row.toCustodian), reversalOf: row.reversalOf ?? null,
    })) } };
  } catch (error) {
    if (!["ER_NO_SUCH_TABLE", "ER_BAD_FIELD_ERROR", "ER_TABLEACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR"].includes((error as { code?: string }).code ?? "")) throw error;
    return { ...(positions.length ? { inventory: { positions, history: [], historyAvailable: false } } : {}), warnings: ["Posisi atau riwayat gudang belum dapat ditampilkan. Data pendataan dan pekerjaan tetap tersedia."] };
  }
}
