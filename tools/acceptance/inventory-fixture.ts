import { randomUUID } from "node:crypto";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { InventoryPosition, InventoryPostCommand } from "../../packages/contracts/src/inventory/inventory";
import { postInventory } from "../../apps/api/src/services/inventory/inventory-engine";
import { runBusinessTransaction } from "../../apps/api/src/services/transactions/business-transaction";

export const acceptanceActorId = "SM-03.004";
export const acceptanceTransactionEnv = { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" };

export interface InventoryFixture {
  itemId: string;
  ownerPartyId: string;
  first: InventoryPosition;
  second: InventoryPosition;
  firstBalanceId: string;
  secondBalanceId: string;
}

export async function executeInventory(pool: Pool, command: InventoryPostCommand) {
  return runBusinessTransaction(pool, acceptanceTransactionEnv, {
    operationKey: `acceptance:${randomUUID()}`, businessEventKey: command.businessEventKey,
    operationType: "acceptance.inventory", actorId: acceptanceActorId, request: command,
  }, connection => postInventory(connection, command, acceptanceActorId));
}

export async function createInventoryFixture(pool: Pool, quantity = "1000.000001"): Promise<InventoryFixture> {
  const itemId = randomUUID();
  const [parties] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_inventory_parties WHERE is_active=1 AND party_type='COMPANY' ORDER BY id LIMIT 1");
  if (!parties[0]) throw new Error("SYNTHETIC_INVENTORY_PARTY_REQUIRED");
  const ownerPartyId = String(parties[0].id);
  const connection = await pool.getConnection();
  let firstLocationId: number;
  let secondLocationId: number;
  try {
    await connection.beginTransaction();
    await connection.execute(`INSERT INTO sms_warehouse.wh_uom (id,code,name,dimension,decimal_allowed,is_active,created_by)
      VALUES (?,'pcs','Synthetic acceptance pieces','COUNT',1,1,?) ON DUPLICATE KEY UPDATE id=id`, [randomUUID(),acceptanceActorId]);
    const [units]=await connection.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_uom WHERE code='pcs' AND is_active=1 AND decimal_allowed=1 FOR SHARE");
    if(!units[0])throw new Error("SYNTHETIC_DECIMAL_PCS_UOM_REQUIRED");
    await connection.execute(`INSERT INTO sms_warehouse.wh_item_master
      (id,item_code,item_name,item_category,uom,is_active,tracking_policy,qc_required)
      VALUES (?,?,?,'SPARE_PART','pcs',1,'QUANTITY',0)`, [itemId, `QA-${itemId}`, "Synthetic inventory acceptance item"]);
    const [first] = await connection.execute<ResultSetHeader>(`INSERT INTO sms_warehouse.wh_storage_locations
      (location_type,label,is_active) VALUES ('GUDANG',?,1)`, [`Synthetic acceptance A ${itemId}`]);
    const [second] = await connection.execute<ResultSetHeader>(`INSERT INTO sms_warehouse.wh_storage_locations
      (location_type,label,is_active) VALUES ('GUDANG',?,1)`, [`Synthetic acceptance B ${itemId}`]);
    firstLocationId = first.insertId;
    secondLocationId = second.insertId;
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
  const first: InventoryPosition = { locationId: firstLocationId!, ownerPartyId, conditionCode: "GOOD", availabilityState: "AVAILABLE" };
  const second: InventoryPosition = { ...first, locationId: secondLocationId! };
  const opening = await executeInventory(pool, { businessEventKey: `acceptance:${randomUUID()}`, movementType: "OPENING_BALANCE",
    items: [{ itemId, quantity, destination: first }, { itemId, quantity, destination: second }] });
  const firstBalanceId = opening.items[0]?.destinationBalanceId;
  const secondBalanceId = opening.items[1]?.destinationBalanceId;
  if (!firstBalanceId || !secondBalanceId) throw new Error("SYNTHETIC_INVENTORY_BALANCE_REQUIRED");
  return { itemId, ownerPartyId, first, second, firstBalanceId, secondBalanceId };
}

export async function fixtureBalances(pool: Pool, fixture: InventoryFixture) {
  const [rows] = await pool.query<Array<RowDataPacket & { id: string; qty: string; presence_active: number; row_version: string }>>(`
    SELECT id,qty,presence_active,CAST(row_version AS CHAR) AS row_version FROM sms_warehouse.wh_inventory_balances
    WHERE item_id=? ORDER BY id`, [fixture.itemId]);
  return rows;
}
