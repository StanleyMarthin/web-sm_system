import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { postInventory } from "@/services/inventory/inventory-engine";
import { getBusinessOperationId, runBusinessTransaction } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { acceptanceActorId, acceptanceTransactionEnv as env, createInventoryFixture } from "../../../../tools/acceptance/inventory-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const keys = () => ({ operationKey: `lineage:${randomUUID()}`, businessEventKey: `lineage:${randomUUID()}` });

actual("movement operation: multiple children share one exact parent; replay, foreign parent and orphan writes cannot steal provenance", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createInventoryFixture(pool, "10"), identity = keys();
    const command = { businessEventKey: `child:${randomUUID()}`, movementType: "TRANSFER" as const,
      items: [{ itemId: f.itemId, quantity: "1", sourceBalanceId: f.firstBalanceId, destination: f.second }] };
    let captured: PoolConnection | undefined;
    const operation = { ...identity, operationType: "acceptance.lineage", actorId: acceptanceActorId, request: command };
    const run = () => runBusinessTransaction(pool, env, operation, async connection => {
      captured = connection;
      const first = await postInventory(connection, command, acceptanceActorId);
      expect(await postInventory(connection, command, acceptanceActorId)).toEqual(first);
      const second = await postInventory(connection, { ...command, businessEventKey: `child:${randomUUID()}` }, acceptanceActorId);
      return { id: first.movementId, secondId: second.movementId, operationId: getBusinessOperationId(connection)! };
    });
    const result = await run();
    expect(await run()).toEqual(result);
    expect(getBusinessOperationId(captured!)).toBe(undefined);
    const [children] = await pool.query<RowDataPacket[]>(`SELECT m.id,CAST(m.operation_id AS CHAR) operationId,o.actor_employee_id actor
      FROM sms_warehouse.wh_inventory_movements m JOIN sms_db.sm_transaction_operations o ON o.id=m.operation_id
      WHERE m.id IN (?,?) ORDER BY m.id`, [result.id, result.secondId]);
    expect(children.length).toBe(2);
    expect(children.every(row => row.operationId === result.operationId && row.actor === acceptanceActorId)).toBe(true);
    const foreign = { ...operation, ...keys() };
    await rejects(runBusinessTransaction(pool, env, foreign, connection => postInventory(connection, command, acceptanceActorId)), /INVENTORY_EVENT_CONFLICT/u);
    const [rolledBack] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?", [foreign.operationKey]);
    expect(rolledBack).toEqual([]);
    const rollbackIdentity = keys(), rollbackEvent = `rollback:${randomUUID()}`;
    await rejects(runBusinessTransaction(pool, env, { ...operation, ...rollbackIdentity }, async connection => {
      await postInventory(connection, { ...command, businessEventKey: rollbackEvent }, acceptanceActorId);
      throw Error("SYNTHETIC_POSTING_ROLLBACK");
    }), /SYNTHETIC_POSTING_ROLLBACK/u);
    const [aborted] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?", [rollbackEvent]);
    expect(aborted).toEqual([]);
    await rejects(pool.execute("DELETE FROM sms_db.sm_transaction_operations WHERE id=?", [result.operationId]), /foreign key constraint fails/u);
    await rejects(pool.execute("UPDATE sms_warehouse.wh_inventory_movements SET operation_id=18446744073709551615 WHERE id=?", [result.id]), /foreign key constraint fails/u);
    const bare = await pool.getConnection();
    try { await rejects(postInventory(bare, { ...command, businessEventKey: `bare:${randomUUID()}` }, acceptanceActorId), /INVENTORY_OPERATION_REQUIRED/u); }
    finally { bare.release(); }
    const [balances] = await pool.query<RowDataPacket[]>("SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.firstBalanceId]);
    expect(balances[0]!.qty).toBe("8.000000");
  });
});
