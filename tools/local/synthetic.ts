import type { Pool, RowDataPacket } from "mysql2/promise";
import { SYSTEM_SUPERADMIN_EMPLOYEE_ID } from "../../packages/contracts/src/auth/auth";

export const syntheticFixture = Object.freeze({
  companyPartyId: "00000000-0000-4000-8000-000000000001",
  custodianPartyId: "00000000-0000-4000-8000-000000000002",
  itemId: "00000000-0000-4000-8000-000000000003",
  virtualUnitId: "00000000-0000-4000-8000-000000000004",
  warehouseId: 900001,
  locationId: 900001,
  actorId: SYSTEM_SUPERADMIN_EMPLOYEE_ID,
});

export async function seedSyntheticReferences(pool: Pool): Promise<void> {
  const connection = await pool.getConnection();
  try {
    const [markers] = await connection.query<RowDataPacket[]>("SELECT project_name,environment FROM sms_local_setup.installation WHERE id=1");
    if (markers[0]?.project_name !== "smsystem-local" || markers[0]?.environment !== "development") throw new Error("LOCAL_SEED_IDENTITY_MISMATCH");
    await connection.beginTransaction();
    await connection.execute("INSERT IGNORE INTO sms_db.cars (id,unit_name,unit_type,status) VALUES (?,'SYNTHETIC OFFICE','VIRTUAL','PLAN')", [syntheticFixture.virtualUnitId]);
    await connection.execute("INSERT IGNORE INTO sms_warehouse.wh_warehouses (id,code,name,type,is_active) VALUES (?,'SYNTHETIC','Synthetic warehouse','STOCK',1)", [syntheticFixture.warehouseId]);
    await connection.execute("INSERT IGNORE INTO sms_warehouse.wh_storage_locations (id,location_type,label,location_code,warehouse_id) VALUES (?,'GUDANG','Synthetic development rack','SYN-01',?)", [syntheticFixture.locationId, syntheticFixture.warehouseId]);
    await connection.execute("INSERT IGNORE INTO sms_warehouse.wh_inventory_parties (id,party_type,name) VALUES (?,'COMPANY','Synthetic company')", [syntheticFixture.companyPartyId]);
    await connection.execute("INSERT IGNORE INTO sms_warehouse.wh_inventory_parties (id,party_type,employee_id,name) VALUES (?,'EMPLOYEE',?,'Synthetic custodian')", [syntheticFixture.custodianPartyId, syntheticFixture.actorId]);
    await connection.execute("INSERT IGNORE INTO sms_warehouse.wh_item_master (id,item_code,item_name,item_category,uom,tracking_policy,created_by) VALUES (?,'SYN-ITEM','Synthetic quantity item','SPARE_PART','PCS','QUANTITY',?)", [syntheticFixture.itemId, syntheticFixture.actorId]);
    for (const code of ["GOOD", "DAMAGED", "SCRAP"]) await connection.execute("INSERT IGNORE INTO sms_warehouse.wh_item_conditions (code,name) VALUES (?,?)", [code, code]);
    for (const code of ["SPAREPART", "WOV", "BAHAN", "TOOLS", "IMPORT", "ADMINISTRATION"]) await connection.execute("INSERT IGNORE INTO sms_purchase.pur_responsibility_scopes (code,name) VALUES (?,?)", [code, code]);
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}
