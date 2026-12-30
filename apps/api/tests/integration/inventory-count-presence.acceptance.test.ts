import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { ApprovalCoordinator, type ApprovalRedis } from "@/services/approval/approval.service";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { documentHash } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { executeInventory, fixtureBalances } from "../../../../tools/acceptance/inventory-fixture";
import { commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse", PURCHASE_DB_NAME: "sms_purchase", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
const permissions = ["WAREHOUSE_STOCK_OPNAME_CREATE", "INVENTORY_ADJUST", "INVENTORY_POST"];
async function rows(pool: Pool, sql: string, values: unknown[] = []) { return (await pool.query<RowDataPacket[]>(sql, values))[0]; }

async function assertCountCompletion(pool: Pool, countId: string, businessEventKey: string) {
  const completion = await rows(pool, `SELECT i.verification_status,o.operation_type,JSON_UNQUOTE(JSON_EXTRACT(o.result_json,'$.id')) result_id,
    h.started_at,o.completed_at,o.completed_at>=h.started_at chronology_valid
    FROM sms_warehouse.wh_stock_opname_items i JOIN sms_warehouse.wh_stock_opnames h ON h.id=i.opname_id
    JOIN sms_db.sm_transaction_operations o ON o.business_event_key=? WHERE i.id=?`, [businessEventKey, countId]);
  expect(completion.length).toBe(1);
  expect(completion[0]).toMatchObject({ verification_status: "RECONCILED", operation_type: "inventory.adjust_count", result_id: countId });
  expect(String(completion[0].chronology_valid)).toBe("1");
  expect(completion[0].started_at).not.toBeNull();expect(completion[0].completed_at).not.toBeNull();
}

async function approveCount(service: DefaultInventoryService, pool: Pool, redis: ApprovalRedis, maker: AuthUser, checker: AuthUser, countId: string) {
  const count = (await rows(pool, "SELECT adjustment_id FROM sms_warehouse.wh_stock_opname_items WHERE id=?", [countId]))[0];
  const adapter = service.approvalAdapters().STOCK_ADJUSTMENT!;
  const policy = { version: "synthetic-presence-count-checker", makerChecker: true, stages: [{ code: "SYNTHETIC_COUNT_CHECK", permission: "WAREHOUSE_APPROVE", roleIds: [], employeeIds: [checker.employeeId], requiredCount: 1 }] };
  adapter.policy = async () => ({ ...policy, hash: documentHash(policy) });
  const coordinator = new ApprovalCoordinator({ STOCK_ADJUSTMENT: adapter }, pool, async () => redis, env);
  const run = await coordinator.start({ subjectType: "STOCK_ADJUSTMENT", subjectId: String(count.adjustment_id) }, maker);
  await coordinator.decide(run.runKey, checker, "APPROVED");
  return String(count.adjustment_id);
}

actual("CHECK2634: empty container presence-only counts reconcile with one zero-quantity movement per approved count", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createOperationalFixture(pool, permissions), service = new DefaultInventoryService(pool, env), physicalId = randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items(id,item_id,item_type,serial_number) VALUES (?,?,'CONTAINER',?)", [physicalId, f.inventory.itemId, `Synthetic counted container ${physicalId}`]);
    const opening = await executeInventory(pool, { businessEventKey: keys().businessEventKey, movementType: "OPENING_BALANCE", items: [{ itemId: f.inventory.itemId, quantity: "0", presenceMove: true, destination: { ...f.inventory.first, inventoryItemId: physicalId } }] });
    const balanceId = opening.items[0].destinationBalanceId!;
    for (const presence of [false, true]) {
      const before = (await fixtureBalances(pool, f.inventory)).find(row => row.id === balanceId)!;
      const count = await service.execute({ ...keys(), action: "COUNT", balanceId, quantity: "0", presence, countedAt: new Date().toISOString(), expectedVersion: before.row_version }, f.actors.OP);
      const adjustmentId = await approveCount(service, pool, redis, f.actors.OP, f.actors.KD, count.id);
      const command = { ...keys(), action: "ADJUST_COUNT", countId: count.id, reason: presence ? "Synthetic empty container found during count" : "Synthetic empty container missing during count" };
      const result = await service.execute(command, f.actors.KD);
      expect(result.status).toBe("RECONCILED");
      expect(typeof result.movementId).toBe("string");
      expect(await service.execute(command, f.actors.KD)).toEqual(result);
      await assertCountCompletion(pool, count.id, command.businessEventKey);
      await rejects(service.execute({ ...command, ...keys() }, f.actors.KD), /INVENTORY_COUNT_NOT_ADJUSTABLE/u);
      const after = (await fixtureBalances(pool, f.inventory)).find(row => row.id === balanceId)!;
      expect(after.qty).toBe("0.000000");
      expect(Number(after.presence_active)).toBe(presence ? 1 : 0);
      expect(after.row_version).toBe((BigInt(before.row_version) + 1n).toString());
      const countRow = (await rows(pool, "SELECT verification_status,CAST(variance_qty AS CHAR) variance_qty,reference_presence,physical_presence,adjustment_movement_id FROM sms_warehouse.wh_stock_opname_items WHERE id=?", [count.id]))[0];
      expect(countRow).toMatchObject({ verification_status: "RECONCILED", variance_qty: "0.000000", reference_presence: presence ? 0 : 1, physical_presence: presence ? 1 : 0, adjustment_movement_id: result.movementId });
      const movement = await rows(pool, "SELECT h.movement_type,i.base_qty,i.presence_move,i.source_balance_id,i.destination_balance_id FROM sms_warehouse.wh_inventory_movements h JOIN sms_warehouse.wh_inventory_movement_items i ON i.movement_id=h.id WHERE h.id=?", [result.movementId]);
      expect(movement.length).toBe(1);
      expect(movement[0]).toMatchObject({ movement_type: "ADJUSTMENT", base_qty: "0.000000", presence_move: 1, source_balance_id: presence ? null : balanceId, destination_balance_id: presence ? balanceId : null });
      expect((await rows(pool, "SELECT document_status FROM sms_warehouse.wh_stock_adjustments WHERE id=?", [adjustmentId]))[0].document_status).toBe("POSTED");
      expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1", [physicalId]))[0].n)).toBe(presence ? 1 : 0);
    }
  });
});

actual("CHECK2634: unchanged stock count closes its approved adjustment without creating a ledger movement", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createOperationalFixture(pool, permissions), service = new DefaultInventoryService(pool, env);
    const balance = (await fixtureBalances(pool, f.inventory)).find(row => row.id === f.inventory.firstBalanceId)!;
    const count = await service.execute({ ...keys(), action: "COUNT", balanceId: balance.id, quantity: balance.qty, presence: false, countedAt: new Date().toISOString(), expectedVersion: balance.row_version }, f.actors.OP);
    const adjustmentId = await approveCount(service, pool, redis, f.actors.OP, f.actors.KD, count.id);
    const before = Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE source_balance_id=? OR destination_balance_id=?", [balance.id, balance.id]))[0].n);
    const command = { ...keys(), action: "ADJUST_COUNT", countId: count.id, reason: "Synthetic unchanged quantity and presence verified" };
    const result = await service.execute(command, f.actors.KD);
    expect(result).toEqual({ id: count.id, status: "RECONCILED" });
    expect(await service.execute(command, f.actors.KD)).toEqual(result);
    await assertCountCompletion(pool, count.id, command.businessEventKey);
    await rejects(service.execute({ ...command, ...keys() }, f.actors.KD), /INVENTORY_COUNT_NOT_ADJUSTABLE/u);
    const countRow = (await rows(pool, "SELECT verification_status,adjustment_movement_id FROM sms_warehouse.wh_stock_opname_items WHERE id=?", [count.id]))[0];
    expect(countRow).toMatchObject({ verification_status: "RECONCILED", adjustment_movement_id: null });
    const after = (await fixtureBalances(pool, f.inventory)).find(row => row.id === balance.id)!;
    expect(after).toMatchObject({ qty: balance.qty, presence_active: balance.presence_active, row_version: balance.row_version });
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE source_balance_id=? OR destination_balance_id=?", [balance.id, balance.id]))[0].n)).toBe(before);
    expect((await rows(pool, "SELECT document_status FROM sms_warehouse.wh_stock_adjustments WHERE id=?", [adjustmentId]))[0].document_status).toBe("POSTED");
  });
});
