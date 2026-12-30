import { handleInventoryRoute } from "../../src/routes/inventory/inventory.routes";
import type { AuthService } from "../../src/services/auth/auth.service";
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { emitTransactionEvent, runBusinessTransaction, type BusinessOperation } from "../../src/services/transactions/business-transaction";
import { postInventory, reverseInventory } from "../../src/services/inventory/inventory-engine";
import { createInventoryFixture, executeInventory, fixtureBalances } from "../../../../tools/acceptance/inventory-fixture";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createApprovalFixture } from "../../../../tools/acceptance/approval-fixture";
import { ApprovalCoordinator, type ApprovalRedis } from "../../src/services/approval/approval.service";
import { insertAuditLog } from "../../src/repositories/audit/audit.repo";
import { deliverOutboxBatch } from "../../src/services/transactions/outbox.service";
import { commandIdentity, createWarehouseFixture } from "../../../../tools/acceptance/warehouse-fixture";
import { createMySqlPool } from "../../src/db/mysql";
import type { ApiEnv } from "../../src/config/env";

const enabled = process.env.SMS_LOCAL_ACCEPTANCE === "1";
const localTest = enabled ? test : test.skip;
const env = { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" };
const actorId = "SM-03.004";

localTest("approval version: corrupt zero document version cannot create runtime or a durable final decision",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createApprovalFixture(pool,redis);
  await pool.execute("UPDATE sms_purchase.pur_pr_header SET document_version=0 WHERE id=?",[f.prId]);
  try{
   await rejects(f.coordinator.start(f.reference,f.maker), /APPROVAL_DOCUMENT_VERSION_INVALID/u);
   expect(await redis.get(`approval:subject:PR:${f.prId}:0`)).toBe(null);
   const [final]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_approval_results WHERE pr_id=?",[f.prId]);
   expect(final.length).toBe(0);
  }finally{await pool.execute("UPDATE sms_purchase.pur_pr_header SET document_version=1 WHERE id=?",[f.prId]);}
 });
});

async function withLocal<T>(action: (pool: Pool) => Promise<T>): Promise<T> {
  if (!enabled) throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
  const { loadVerifiedLocalPool } = await import("../../../../tools/schema/runner");
  const { pool } = await loadVerifiedLocalPool();
  try { return await action(pool); } finally { await pool.end(); }
}

function operation(request: unknown = { fixture: "synthetic" }): BusinessOperation {
  return { operationKey: `acceptance:${randomUUID()}`, businessEventKey: `acceptance:${randomUUID()}`,
    operationType: "acceptance.synthetic", actorId, request };
}

async function count(pool: Pool, sql: string, parameters: unknown[]): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(sql, parameters);
  return Number(rows[0]!.total);
}

async function insertSyntheticItem(connection: PoolConnection, id: string): Promise<void> {
  await connection.execute(`INSERT INTO sms_warehouse.wh_item_master
    (id,item_code,item_name,item_category,uom,is_active) VALUES (?,?,?,'SPARE_PART','pcs',1)`,
  [id, `QA-${id}`, "Synthetic acceptance item"]);
}

describe("isolated MySQL Warehouse/Purchase transaction acceptance", () => {
  localTest("APP-11: the application mysql2 factory preserves large identifiers and UTC timestamps", async () => {
    const { readLocalConfig, assertLocalDatabase } = await import("../../../../tools/schema/runner");
    const config = await readLocalConfig();
    const runtimePool = createMySqlPool({ DB_HOST: "127.0.0.1", DB_PORT: config.mysqlPort, DB_USER: "root",
      DB_PASS: config.rootPassword, DB_NAME: "sms_db", DB_POOL_LIMIT: 2, DB_SOCKET_PATH: "" } as ApiEnv);
    try {
      const connection = await runtimePool.getConnection();
      try {
        await assertLocalDatabase(connection, config);
        const [rows] = await connection.query<RowDataPacket[]>(`SELECT CAST('9007199254740993' AS UNSIGNED) AS identifier,
          CAST('2026-11-28 01:02:03.123' AS DATETIME(3)) AS occurredAt`);
        expect(rows[0]!.identifier).toBe("9007199254740993");
        expect((rows[0]!.occurredAt as Date).toISOString()).toBe("2026-11-28T01:02:03.123Z");
      } finally { connection.release(); }
    } finally { await runtimePool.end(); }
  });

  localTest("APP-05: 25 concurrent retries retain one reason/time audit, operation, cross-schema effect and outbox event", async () => {
    await withLocal(async pool => {
      const itemId = randomUUID();
      const occurredAt = "2026-01-01T01:02:03.000Z";
      const input = operation({ itemId, reason: "Catatan terlambat; Bearer synthetic-audit-private", occurredAt,
        password: "synthetic-audit-private-password" });
      let actions = 0;
      const execute = () => runBusinessTransaction(pool, env, input, async connection => {
        actions += 1;
        await insertSyntheticItem(connection, itemId);
        return { itemId, quantity: "0.100001" };
      });
      const results = await Promise.all(Array.from({ length: 25 }, execute));
      expect(results.every(result => result.itemId === itemId && result.quantity === "0.100001")).toBe(true);
      expect(actions).toBe(1);
      const alternateReplay = await runBusinessTransaction(pool, env, { ...input, operationKey: `acceptance:${randomUUID()}` }, async () => {
        throw new Error("ALTERNATE_OPERATION_KEY_MUST_NOT_REPEAT_ACTION");
      });
      expect(alternateReplay).toEqual(results[0]);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [input.businessEventKey])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [itemId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=? AND event_type='operation.committed'", [input.businessEventKey])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_log.log_audit_trails WHERE JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.businessEventKey'))=?", [input.businessEventKey])).toBe(1);
      const [audits] = await pool.query<RowDataPacket[]>("SELECT new_data FROM sms_log.log_audit_trails WHERE table_name='business_operations' AND JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.businessEventKey'))=?", [input.businessEventKey]);
      const audit = typeof audits[0]!.new_data === "string" ? JSON.parse(audits[0]!.new_data) : audits[0]!.new_data;
      expect(audit.reason).toBe("Catatan terlambat; Bearer [redacted]");
      expect(audit.occurredAt).toBe(occurredAt);
      expect(audit.result).toEqual(results[0]);
      expect(Object.hasOwn(audit, "password")).toBe(false);
      expect(Object.hasOwn(audit, "request")).toBe(false);
    });
  });

  localTest("APP-10: failure after the reason audit rolls back the movement, balances, operation and outbox", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool, "10.000000"), before = await fixtureBalances(pool, fixture);
      const reason = "Pencatatan transfer terlambat", occurredAt = "2026-01-01T01:02:03.000Z";
      const command = { businessEventKey: `acceptance:${randomUUID()}`, movementType: "TRANSFER" as const, occurredAt,
        items: [{ itemId: fixture.itemId, quantity: "0.000001", sourceBalanceId: fixture.firstBalanceId, destination: fixture.second }] };
      const input = { ...operation({ ...command, reason }), businessEventKey: command.businessEventKey, operationType: "inventory.post" };
      let auditedBeforeRollback = false;
      const transport = {
        async getConnection(): Promise<PoolConnection> {
          const connection = await pool.getConnection();
          return new Proxy(connection, {
            get(target, property) {
              if (property === "commit") return async () => {
                const [audits] = await target.query<RowDataPacket[]>("SELECT JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.reason')) reason,JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.occurredAt')) occurredAt FROM sms_log.log_audit_trails WHERE table_name='business_operations' AND JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.businessEventKey'))=?", [input.businessEventKey]);
                auditedBeforeRollback = audits.length === 1 && audits[0]!.reason === reason && audits[0]!.occurredAt === occurredAt;
                throw new Error("SYNTHETIC_AFTER_AUDIT_BEFORE_COMMIT");
              };
              const member = Reflect.get(target, property);
              return typeof member === "function" ? member.bind(target) : member;
            },
          });
        },
      };
      await rejects(runBusinessTransaction(transport, env, input, connection => postInventory(connection, command, actorId)), /SYNTHETIC_AFTER_AUDIT_BEFORE_COMMIT/u);
      expect(auditedBeforeRollback).toBe(true);
      expect(await fixtureBalances(pool, fixture)).toEqual(before);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?", [input.businessEventKey])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [input.businessEventKey])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=?", [input.businessEventKey])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_log.log_audit_trails WHERE JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.businessEventKey'))=?", [input.businessEventKey])).toBe(0);
    });
  });

  localTest("APP-05/APP-10: a failing action rolls back operation, Warehouse write and outbox together", async () => {
    await withLocal(async pool => {
      const itemId = randomUUID();
      const input = operation({ itemId });
      let error = "";
      try {
        await runBusinessTransaction(pool, env, input, async connection => {
          await insertSyntheticItem(connection, itemId);
          await emitTransactionEvent(connection, env, { eventType: "acceptance.before_rollback", aggregateReference: input.businessEventKey, payload: { synthetic: true } });
          await insertAuditLog(connection, env.CORE_DB_NAME, env.AUDIT_DB_NAME, { actorId, actorName: "Synthetic acceptance actor", action: "acceptance.synthetic_rollback", module: "business_operations", recordId: itemId, newValue: { businessEventKey: input.businessEventKey } });
          throw new Error("SYNTHETIC_ROLLBACK");
        });
      } catch (caught) { error = caught instanceof Error ? caught.message : "UNKNOWN_ERROR"; }
      expect(error).toBe("SYNTHETIC_ROLLBACK");
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_operations WHERE operation_key=?", [input.operationKey])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [itemId])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=?", [input.businessEventKey])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_log.log_audit_trails WHERE JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.businessEventKey'))=?", [input.businessEventKey])).toBe(0);
    });
  });

  localTest("APP-11: a different transport operation key for the same business event replays the committed result", async () => {
    await withLocal(async pool => {
      const input = operation({ quantity: "7.000001" });
      const first = await runBusinessTransaction(pool, env, input, async () => ({ documentId: randomUUID(), quantity: "7.000001" }));
      let repeated = false;
      const replay = await runBusinessTransaction(pool, env, { ...input, operationKey: `acceptance:${randomUUID()}` }, async () => {
        repeated = true;
        return { documentId: "incorrect", quantity: "0" };
      });
      expect(replay).toEqual(first);
      expect(repeated).toBe(false);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [input.businessEventKey])).toBe(1);
    });
  });

  localTest("APP-05/APP-11: key reuse with changed payload, actor or operation type is a conflict", async () => {
    await withLocal(async pool => {
      const input = operation({ quantity: "1.000001" });
      await runBusinessTransaction(pool, env, input, async () => ({ completed: true }));
      for (const patch of [{ request: { quantity: "2.000001" } }, { actorId: "OTHER-SYNTHETIC-ACTOR" }, { operationType: "other.synthetic" }, { businessEventKey: `acceptance:${randomUUID()}` }]) {
        let error = "";
        let mutated = false;
        try { await runBusinessTransaction(pool, env, { ...input, ...patch }, async () => { mutated = true; return { completed: false }; }); }
        catch (caught) { error = caught instanceof Error ? caught.message : "UNKNOWN_ERROR"; }
        expect(error).toBe("OPERATION_CONFLICT");
        expect(mutated).toBe(false);
      }
    });
  });

  localTest("APP-05: the actual business transaction uses READ COMMITTED", async () => {
    await withLocal(async pool => {
      const id=randomUUID();
      const setup=await pool.getConnection();
      try { await insertSyntheticItem(setup,id); } finally {setup.release();}
      const names=await runBusinessTransaction(pool,env,operation({id}),async connection=>{
        const [before]=await connection.query<RowDataPacket[]>("SELECT item_name FROM sms_warehouse.wh_item_master WHERE id=?",[id]);
        await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_name='Synthetic committed update' WHERE id=?",[id]);
        const [after]=await connection.query<RowDataPacket[]>("SELECT item_name FROM sms_warehouse.wh_item_master WHERE id=?",[id]);
        return {before:String(before[0].item_name),after:String(after[0].item_name)};
      });
      expect(names.before === names.after).toBe(false);
      expect(names.after).toBe("Synthetic committed update");
    });
  });

  localTest("APP-05/APP-10: a lost commit response recovers the durable result without repeating the action", async () => {
    await withLocal(async pool => {
      const itemId = randomUUID();
      const input = operation({ itemId, quantity: "0.000001" });
      let actions = 0;
      let lostResponse = false;
      const transport = {
        async getConnection(): Promise<PoolConnection> {
          const connection = await pool.getConnection();
          return new Proxy(connection, {
            get(target, property) {
              if (property === "commit") return async () => {
                await target.commit();
                if (!lostResponse) {
                  lostResponse = true;
                  throw Object.assign(new Error("SYNTHETIC_COMMIT_RESPONSE_LOST"), { code: "PROTOCOL_CONNECTION_LOST" });
                }
              };
              const member = Reflect.get(target, property);
              return typeof member === "function" ? member.bind(target) : member;
            },
          });
        },
      };
      const first = await runBusinessTransaction(transport, env, input, async connection => {
        actions += 1;
        await insertSyntheticItem(connection, itemId);
        return { itemId, quantity: "0.000001" };
      });
      const second = await runBusinessTransaction(pool, env, input, async () => {
        actions += 1;
        throw new Error("ACTION_MUST_NOT_REPEAT");
      });
      expect(first).toEqual({ itemId, quantity: "0.000001" });
      expect(second).toEqual(first);
      expect(lostResponse).toBe(true);
      expect(actions).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [itemId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=?", [input.businessEventKey])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_log.log_audit_trails WHERE JSON_UNQUOTE(JSON_EXTRACT(new_data,'$.businessEventKey'))=?", [input.businessEventKey])).toBe(1);
    });
  });

  localTest("APP-05: concurrent readers cannot see an uncommitted cross-schema business effect", async () => {
    await withLocal(async pool => {
      const itemId = randomUUID();
      let unblock!: () => void;
      let inserted!: () => void;
      let insertionFailed!: (error: unknown) => void;
      const blocked = new Promise<void>(resolve => { unblock = resolve; });
      const ready = new Promise<void>((resolve, reject) => { inserted = resolve; insertionFailed = reject; });
      const pending = runBusinessTransaction(pool, env, operation({ itemId }), async connection => {
        await insertSyntheticItem(connection, itemId);
        inserted();
        await blocked;
        return { itemId };
      });
      void pending.catch(insertionFailed);
      try {
        await ready;
        expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [itemId])).toBe(0);
      } finally { unblock(); await pending; }
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [itemId])).toBe(1);
    });
  });
});

describe("isolated MySQL inventory invariants", () => {
  localTest("AC-01/AC-17: 25 concurrent issues cannot overspend one shared balance", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool, "1.000001");
      const results = await Promise.allSettled(Array.from({ length: 25 }, () => executeInventory(pool, {
        businessEventKey: `acceptance:${randomUUID()}`, movementType: "TRANSFER",
        items: [{ itemId: fixture.itemId, quantity: "0.100000", sourceBalanceId: fixture.firstBalanceId, destination: fixture.second }],
      })));
      expect(results.filter(result => result.status === "fulfilled").length).toBe(10);
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      expect(failures.length).toBe(15);
      expect(failures.every(result => result.reason?.message === "INVENTORY_INSUFFICIENT_AVAILABLE")).toBe(true);
      const balances = await fixtureBalances(pool, fixture);
      expect(String(balances.find(balance => balance.id === fixture.firstBalanceId)!.qty)).toBe("0.000001");
      expect(String(balances.find(balance => balance.id === fixture.secondBalanceId)!.qty)).toBe("2.000001");
      expect(await count(pool, `SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_movements m
        JOIN sms_warehouse.wh_inventory_movement_items i ON i.movement_id=m.id WHERE i.item_id=?`, [fixture.itemId])).toBe(12);
    });
  });

  localTest("AC-17/APP-05: inventory and outbox roll back if a later line fails", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool, "1.000001");
      const before = await fixtureBalances(pool, fixture);
      const input = operation({ itemId: fixture.itemId, rollback: true });
      const movementKey = `acceptance:${randomUUID()}`;
      await rejects(runBusinessTransaction(pool, env, input, async connection => {
        await postInventory(connection, { businessEventKey: movementKey, movementType: "TRANSFER", items: [
          { itemId: fixture.itemId, quantity: "0.100000", sourceBalanceId: fixture.firstBalanceId, destination: fixture.second },
          { itemId: fixture.itemId, quantity: "2.000000", sourceBalanceId: fixture.firstBalanceId, destination: fixture.second },
        ] }, actorId);
        return { completed: true };
      }), /INVENTORY_INSUFFICIENT_AVAILABLE/u);
      expect(await fixtureBalances(pool, fixture)).toEqual(before);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?", [movementKey])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_operations WHERE operation_key=?", [input.operationKey])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=?", [input.businessEventKey])).toBe(0);
    });
  });

  localTest("APP-05/APP-11: concurrent business-event replay preserves one immutable movement", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool, "1.000001");
      const command = { businessEventKey: `acceptance:${randomUUID()}`, movementType: "TRANSFER" as const,
        items: [{ itemId: fixture.itemId, quantity: "0.123456", sourceBalanceId: fixture.firstBalanceId, destination: fixture.second }] };
      const results = await Promise.all(Array.from({ length: 25 }, () => executeInventory(pool, command)));
      expect(new Set(results.map(result => result.movementId)).size).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?", [command.businessEventKey])).toBe(1);
      const balances = await fixtureBalances(pool, fixture);
      expect(String(balances.find(balance => balance.id === fixture.firstBalanceId)!.qty)).toBe("0.876545");
      expect(String(balances.find(balance => balance.id === fixture.secondBalanceId)!.qty)).toBe("1.123457");
    });
  });

  localTest("AC-17: reversal restores exact quantity and a second reversal cannot post again", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool, "1.000001");
      const movement = await executeInventory(pool, { businessEventKey: `acceptance:${randomUUID()}`, movementType: "TRANSFER",
        items: [{ itemId: fixture.itemId, quantity: "0.123456", sourceBalanceId: fixture.firstBalanceId, destination: fixture.second }] });
      const reverse = (key: string) => runBusinessTransaction(pool, env, operation({ movementId: movement.movementId, key }),
        connection => reverseInventory(connection, movement.movementId, key, actorId));
      await reverse(`acceptance:${randomUUID()}`);
      const after = await fixtureBalances(pool, fixture);
      expect(after.every(balance => String(balance.qty) === "1.000001")).toBe(true);
      await rejects(reverse(`acceptance:${randomUUID()}`));
      expect(await fixtureBalances(pool, fixture)).toEqual(after);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_movements WHERE reverses_movement_id=?", [movement.movementId])).toBe(1);
    });
  });

  localTest("AC-01/AC-09: STORE cannot promote a held quantity to AVAILABLE", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool, "1.000001");
      const held = await executeInventory(pool, { businessEventKey: `acceptance:${randomUUID()}`, movementType: "OPENING_BALANCE",
        items: [{ itemId: fixture.itemId, quantity: "1.000001", destination: { ...fixture.first, availabilityState: "HOLD" } }] });
      const sourceBalanceId = held.items[0]!.destinationBalanceId!;
      const before = await fixtureBalances(pool, fixture);
      await rejects(executeInventory(pool, { businessEventKey: `acceptance:${randomUUID()}`, movementType: "STORE",
        items: [{ itemId: fixture.itemId, quantity: "0.100000", sourceBalanceId, destination: fixture.second }] }));
      expect(await fixtureBalances(pool, fixture)).toEqual(before);
    });
  });

  localTest("AC-17: DECIMAL(18,6) overflow rolls back the movement and preserves the projection", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool, "999999999999.999999");
      const before = await fixtureBalances(pool, fixture);
      const key = `acceptance:${randomUUID()}`;
      await rejects(executeInventory(pool, { businessEventKey: key, movementType: "OPENING_BALANCE",
        items: [{ itemId: fixture.itemId, quantity: "0.000001", destination: fixture.first }] }));
      expect(await fixtureBalances(pool, fixture)).toEqual(before);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?", [key])).toBe(0);
    });
  });

  localTest("AC-02/AC-17: simultaneous physical receipts create one active identity at one location", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool);
      const physicalId = randomUUID();
      await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items (id,item_id,item_type) VALUES (?,?,'INDIVIDUAL')", [physicalId, fixture.itemId]);
      const attempts = await Promise.allSettled(Array.from({ length: 25 }, (_, index) => executeInventory(pool, {
        businessEventKey: `acceptance:${randomUUID()}`, movementType: "CUSTOMER_RECEIPT", items: [{ itemId: fixture.itemId,
          quantity: "1.000000", presenceMove: true, destination: { ...(index % 2 ? fixture.first : fixture.second), inventoryItemId: physicalId } }],
      })));
      expect(attempts.filter(result => result.status === "fulfilled").length).toBe(1);
      const errors = attempts.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      expect(errors.every(result => result.reason?.message === "INVENTORY_PRESENCE_ALREADY_ACTIVE")).toBe(true);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1 AND qty=1.000000", [physicalId])).toBe(1);
    });
  });

  localTest("AC-02: an empty container retains physical presence while quantity remains zero", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool);
      const physicalId = randomUUID();
      await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items (id,item_id,item_type) VALUES (?,?,'CONTAINER')", [physicalId, fixture.itemId]);
      const first = { ...fixture.first, inventoryItemId: physicalId };
      const second = { ...fixture.second, inventoryItemId: physicalId };
      const receipt = await executeInventory(pool, { businessEventKey: `acceptance:${randomUUID()}`, movementType: "CUSTOMER_RECEIPT",
        items: [{ itemId: fixture.itemId, quantity: "0.000000", presenceMove: true, destination: first }] });
      const stored = await executeInventory(pool, { businessEventKey: `acceptance:${randomUUID()}`, movementType: "STORE",
        items: [{ itemId: fixture.itemId, quantity: "0.000000", presenceMove: true, sourceBalanceId: receipt.items[0]!.destinationBalanceId!, destination: second }] });
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1 AND qty=0.000000", [physicalId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_balances WHERE id=? AND presence_active=1 AND qty=0.000000", [stored.items[0]!.destinationBalanceId!])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=? AND presence_move=1 AND base_qty=0.000000", [stored.movementId])).toBe(1);
    });
  });

  localTest("AC-02: an individual identity rejects fractional quantity before posting", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool);
      const physicalId = randomUUID();
      await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items (id,item_id,item_type) VALUES (?,?,'INDIVIDUAL')", [physicalId, fixture.itemId]);
      const key = `acceptance:${randomUUID()}`;
      await rejects(executeInventory(pool, { businessEventKey: key, movementType: "CUSTOMER_RECEIPT",
        items: [{ itemId: fixture.itemId, quantity: "0.500000", presenceMove: true, destination: { ...fixture.first, inventoryItemId: physicalId } }] }), /INVENTORY_INDIVIDUAL_QUANTITY/u);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=?", [physicalId])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?", [key])).toBe(0);
    });
  });

  localTest("AC-17: a forged reversal cannot change the immutable original movement plan", async () => {
    await withLocal(async pool => {
      const fixture = await createInventoryFixture(pool, "1.000001");
      const original = await executeInventory(pool, { businessEventKey: `acceptance:${randomUUID()}`, movementType: "TRANSFER",
        items: [{ itemId: fixture.itemId, quantity: "0.123456", sourceBalanceId: fixture.firstBalanceId, destination: fixture.second }] });
      const before = await fixtureBalances(pool, fixture);
      await rejects(executeInventory(pool, { businessEventKey: `acceptance:${randomUUID()}`, movementType: "REVERSAL", reversesMovementId: original.movementId,
        items: [{ itemId: fixture.itemId, quantity: "0.200000", sourceBalanceId: fixture.secondBalanceId, destination: fixture.first }] }), /INVENTORY_REVERSAL_CONTENT_MISMATCH/u);
      expect(await fixtureBalances(pool, fixture)).toEqual(before);
    });
  });
});

describe("isolated Redis and MySQL approval recovery", () => {
  localTest("APP-06: concurrent final approvals commit one durable result and one side effect", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createApprovalFixture(pool, redis);
      const run = await fixture.coordinator.start(fixture.reference, fixture.maker);
      const results = await Promise.allSettled(Array.from({ length: 25 }, () => fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED")));
      expect(results.some(result => result.status === "fulfilled")).toBe(true);
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      expect(failures.every(result => result.reason?.message === "APPROVAL_CONCURRENT_UPDATE")).toBe(true);
      const terminal = await fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED");
      expect(terminal.status).toBe("TERMINAL");
      expect(await redis.get(`approval:runtime:${run.runKey}`)).toBe(null);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=? AND event_type='acceptance.approval_effect'", [fixture.prId])).toBe(1);
    });
  });

  localTest("APP-06: a terminal document cannot acquire a fresh approval run after Redis loss", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createApprovalFixture(pool, redis);
      const run = await fixture.coordinator.start(fixture.reference, fixture.maker);
      await fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED");
      await redis.del(`approval:runtime:${run.runKey}`);
      await rejects(fixture.coordinator.start(fixture.reference, fixture.maker), /APPROVAL_ALREADY_FINALIZED/u);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(1);
    });
  });

  localTest("APP-06: intermediate votes remain in Redis and only the final decision becomes durable", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createApprovalFixture(pool, redis, { stages: 2 });
      const run = await fixture.coordinator.start(fixture.reference, fixture.maker);
      const intermediate = await fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED");
      expect(intermediate.status).toBe("PENDING");
      expect(intermediate.stageIndex).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(0);
      const terminal = await fixture.coordinator.decide(run.runKey, fixture.secondChecker, "APPROVED");
      expect(terminal.status).toBe("TERMINAL");
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=? AND document_version=1 AND final_decision='APPROVED'", [fixture.prId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(1);
    });
  });

  localTest("APP-06/APP-10: failed MySQL side effects retain the frozen Redis token and replay atomically", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createApprovalFixture(pool, redis);
      const run = await fixture.coordinator.start(fixture.reference, fixture.maker);
      fixture.setSideEffectFailure(true);
      await rejects(fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED"), /SYNTHETIC_APPROVAL_SIDE_EFFECT_FAILURE/u);
      const frozen = await fixture.coordinator.get(run.runKey, fixture.checker);
      expect(frozen.status).toBe("FINALIZING");
      expect(typeof frozen.finalizationToken).toBe("string");
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=?", [fixture.prId])).toBe(0);
      fixture.setSideEffectFailure(false);
      const replay = await fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED");
      expect(replay.status).toBe("TERMINAL");
      expect(replay.finalizationToken).toBe(frozen.finalizationToken);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=? AND event_type='acceptance.approval_effect'", [fixture.prId])).toBe(1);
    });
  });

  localTest("APP-06: a failed Redis cleanup after MySQL commit replays without a second effect", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      let responseLost = false;
      const transport: ApprovalRedis = {
        get: key => redis.get(key), set: (key, value, options) => redis.set(key, value, options),
        async eval(script, options) {
          if (script.includes("redis.call('DEL'") && !responseLost) {
            responseLost = true;
            throw new Error("SYNTHETIC_REDIS_TERMINAL_WRITE_FAILURE");
          }
          return redis.eval(script, options);
        },
      };
      const fixture = await createApprovalFixture(pool, redis);
      const coordinator = fixture.withRedis(transport);
      const run = await coordinator.start(fixture.reference, fixture.maker);
      await rejects(coordinator.decide(run.runKey, fixture.checker, "APPROVED"), /SYNTHETIC_REDIS_TERMINAL_WRITE_FAILURE/u);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(1);
      const frozen = await fixture.coordinator.get(run.runKey, fixture.checker);
      expect(frozen.status).toBe("FINALIZING");
      const terminal = await fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED");
      expect(terminal.status).toBe("TERMINAL");
      expect(terminal.finalizationToken).toBe(frozen.finalizationToken);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=? AND event_type='acceptance.approval_effect'", [fixture.prId])).toBe(1);
    });
  });

  localTest("TC-27: durable final result remains readable during a Redis transport outage",async()=>{
    await withVerifiedServices(async({pool,redis})=>{
      const f=await createApprovalFixture(pool,redis),run=await f.coordinator.start(f.reference,f.maker);
      await f.coordinator.decide(run.runKey,f.checker,"APPROVED");
      const unavailable:ApprovalRedis={get:async()=>{throw new Error("SYNTHETIC_REDIS_OUTAGE");},set:async()=>{throw new Error("SYNTHETIC_REDIS_OUTAGE");},eval:async()=>{throw new Error("SYNTHETIC_REDIS_OUTAGE");}};
      const recovered=await f.withRedis(unavailable).statusForSubject(f.reference,f.maker);
      expect(recovered.status).toBe("TERMINAL");expect(recovered.decision).toBe("APPROVED");
      expect((await f.withRedis(unavailable).decide(run.runKey,f.checker,"APPROVED")).status).toBe("TERMINAL");
    });
  });

  localTest("APP-06: missing Redis runtime is never interpreted as approval", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createApprovalFixture(pool, redis);
      const run = await fixture.coordinator.start(fixture.reference, fixture.maker);
      await redis.del(`approval:runtime:${run.runKey}`);
      await rejects(fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED"), /APPROVAL_RUNTIME_MISSING/u);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(0);
    });
  });

  localTest("APP-06: document edits invalidate the frozen approval before final side effects", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createApprovalFixture(pool, redis);
      const run = await fixture.coordinator.start(fixture.reference, fixture.maker);
      await pool.execute("UPDATE sms_purchase.pur_pr_header SET document_version=document_version+1,notes=? WHERE id=?", ["Synthetic content changed", fixture.prId]);
      await rejects(fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED"), /APPROVAL_DOCUMENT_CHANGED/u);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(0);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(0);
    });
  });

  localTest("APP-06: server denies maker, missing permission, wrong scope and wrong stage", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createApprovalFixture(pool, redis, { stages: 2 });
      const run = await fixture.coordinator.start(fixture.reference, fixture.maker);
      await rejects(fixture.coordinator.decide(run.runKey, fixture.maker, "APPROVED"), /APPROVAL_STAGE_FORBIDDEN/u);
      await rejects(fixture.coordinator.decide(run.runKey, fixture.actor(fixture.checker.employeeId, false), "APPROVED"), /APPROVAL_(?:READ|STAGE)_FORBIDDEN/u);
      await rejects(fixture.coordinator.get(run.runKey, { ...fixture.checker, scope: { ...fixture.checker.scope, unitIds: [] } }), /APPROVAL_SCOPE_FORBIDDEN/u);
      await fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED");
      await rejects(fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED"), /APPROVAL_STAGE_FORBIDDEN/u);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(0);
    });
  });

  localTest("TC-33/APP-06: publishing a new workflow preserves the frozen version of an active run", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createApprovalFixture(pool, redis);
      const run = await fixture.coordinator.start(fixture.reference, fixture.maker);
      fixture.changePolicy();
      const restarted=await fixture.coordinator.start(fixture.reference, fixture.maker);
      expect(restarted.runKey).toBe(run.runKey);
      expect(restarted.policy.hash).toBe(run.policy.hash);
      const result=await fixture.coordinator.decide(run.runKey, fixture.checker, "APPROVED");
      expect(result.policy.version).toBe(run.policy.version);
      expect(result.policy.hash).toBe(run.policy.hash);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_approval_results WHERE pr_id=?", [fixture.prId])).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_item_master WHERE id=?", [fixture.effectId])).toBe(1);
    });
  });
});

describe("isolated MySQL and Redis transactional outbox recovery", () => {
  async function eventFixture(pool: Pool) {
    const reference = `acceptance:${randomUUID()}`;
    await runBusinessTransaction(pool, env, operation({ reference }), async connection => {
      await emitTransactionEvent(connection, env, { eventType: "acceptance.outbox", aggregateReference: reference, payload: { synthetic: true } });
      return { reference };
    });
    const [rows] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=? AND event_type='acceptance.outbox'", [reference]);
    const id = String(rows[0]!.id);
    const [priority] = await pool.query<RowDataPacket[]>("SELECT DATE_FORMAT(DATE_SUB(MIN(created_at),INTERVAL 1 SECOND),'%Y-%m-%d %H:%i:%s.%f') AS createdAt FROM sms_db.sm_transaction_outbox");
    await pool.execute("UPDATE sms_db.sm_transaction_outbox SET created_at=? WHERE id=?", [String(priority[0]!.createdAt), id]);
    return id;
  }

  async function streamCopies(redis: ApprovalRedis, id: string): Promise<number> {
    return Number(await redis.eval(`local total=0
      for _,entry in ipairs(redis.call('XRANGE',KEYS[1],'-','+')) do
        for i=1,#entry[2],2 do if entry[2][i]=='eventId' and entry[2][i+1]==ARGV[1] then total=total+1 end end
      end return total`, { keys: ["sms:business:events"], arguments: [id] }));
  }

  localTest("APP-10: a lost Redis publish response retries without duplicating the stream event", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const id = await eventFixture(pool);
      let responseLost = false;
      const uncertainRedis = {
        async eval(script: string, options: { keys: string[]; arguments: string[] }) {
          const result = await redis.eval(script, options);
          if (!responseLost) { responseLost = true; throw new Error("SYNTHETIC_PUBLISH_RESPONSE_LOST"); }
          return result;
        },
      };
      const first = await deliverOutboxBatch(pool, env, uncertainRedis, 1);
      expect(first).toEqual({ delivered: 0, failed: 1 });
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE id=? AND delivery_status='PENDING' AND attempt_count=1 AND published_at IS NULL", [id])).toBe(1);
      expect(await streamCopies(redis, id)).toBe(1);
      await pool.execute("UPDATE sms_db.sm_transaction_outbox SET next_attempt_at=UTC_TIMESTAMP(3) WHERE id=?", [id]);
      const retry = await deliverOutboxBatch(pool, env, redis, 1);
      expect(retry).toEqual({ delivered: 1, failed: 0 });
      expect(await streamCopies(redis, id)).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE id=? AND delivery_status='PUBLISHED' AND attempt_count=2 AND published_at IS NOT NULL AND lease_token IS NULL", [id])).toBe(1);
    });
  });

  localTest("APP-10: a crashed worker lease is reclaimed and committed event payload remains intact", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const id = await eventFixture(pool);
      await pool.execute(`UPDATE sms_db.sm_transaction_outbox SET delivery_status='DELIVERING',lease_token=?,
        lease_until=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND),attempt_count=1 WHERE id=?`, [`acceptance:${randomUUID()}`, id]);
      expect(await deliverOutboxBatch(pool, env, redis, 1)).toEqual({ delivered: 1, failed: 0 });
      expect(await streamCopies(redis, id)).toBe(1);
      expect(await count(pool, `SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE id=?
        AND delivery_status='PUBLISHED' AND attempt_count=2 AND JSON_EXTRACT(payload,'$.synthetic')=TRUE`, [id])).toBe(1);
    });
  });

  localTest("APP-10/AC-17: simultaneous workers claim a committed event once", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const id = await eventFixture(pool);
      const batches = await Promise.all(Array.from({ length: 10 }, () => deliverOutboxBatch(pool, env, redis, 1)));
      expect(batches.every(result => result.failed === 0)).toBe(true);
      expect(await streamCopies(redis, id)).toBe(1);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_db.sm_transaction_outbox WHERE id=? AND delivery_status='PUBLISHED' AND attempt_count=1", [id])).toBe(1);
    });
  });
});

describe("isolated Warehouse application workflows", () => {
  localTest("AC-03/APP-02/AC-18: virtual-unit requester reads only own requests without Warehouse console access", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createWarehouseFixture(pool, redis);
      const own = await fixture.createRequest();
      const second = await fixture.service.execute({ ...commandIdentity(), action: "REQUEST", carId: "00000000-0000-4000-8000-000000000004",
        items: [{ itemId: fixture.inventory.itemId, quantity: "1.000000", purpose: "INSTALL" }] }, fixture.checker);
      const requester = { ...fixture.maker, permissions: ["WAREHOUSE_REQUEST"], scope: { ...fixture.maker.scope, canViewAllUnits: false, unitIds: [] } };
      const workspace = await fixture.service.read("requests", requester, true);
      expect(workspace.rows.some(row => row.id === own.id)).toBe(true);
      expect(workspace.rows.some(row => row.id === second.id)).toBe(false);
      expect(workspace.references.positions.length).toBe(0);
      expect(workspace.references.parties.length).toBe(0);
      await rejects(fixture.service.read("balances", requester), /INVENTORY_FORBIDDEN/u);
    });
  });

  localTest("AC-03: partial issue and quantity revision preserve original demand and require a fresh approval", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createWarehouseFixture(pool, redis);
      const request = await fixture.createRequest();
      await fixture.approve(request.id);
      const fulfill = (quantity: string, expectedVersion: number) => fixture.service.execute({ ...commandIdentity(), action: "FULFILL",
        requestItemId: request.itemId, expectedVersion, sourceBalanceId: fixture.inventory.firstBalanceId,
        destination: fixture.inventory.second, quantity }, fixture.checker);
      expect((await fulfill("4.000000", 1)).status).toBe("PARTIAL");
      await fixture.service.execute({ ...commandIdentity(), action: "REVISE_REQUEST", requestItemId: request.itemId,
        expectedVersion: 1, quantity: "6.000000", reason: "Synthetic demand revised after partial issue" }, fixture.maker);
      await rejects(fulfill("2.000000", 2), /FINAL_APPROVAL_REQUIRED/u);
      const [items] = await pool.query<RowDataPacket[]>("SELECT original_qty,revised_qty,fulfilled_qty FROM sms_warehouse.wh_transaction_items WHERE id=?", [request.itemId]);
      expect(String(items[0]!.original_qty)).toBe("10.000000");
      expect(String(items[0]!.revised_qty)).toBe("6.000000");
      expect(String(items[0]!.fulfilled_qty)).toBe("4.000000");
      await fixture.approve(request.id);
      expect((await fulfill("2.000000", 2)).status).toBe("FULFILLED");
      const completed = (await fixture.service.read("requests", fixture.maker, true, { requestId: request.id })).rows[0]!;
      expect(completed).toMatchObject({ status: "APPROVED", fulfillmentStatus: "CLOSED" });
      expect((completed.items as Array<Record<string, unknown>>)[0]).toMatchObject({ originalQuantity: "10.000000", quantity: "6.000000", fulfilledQuantity: "6.000000" });
      await rejects(fixture.service.execute({ ...commandIdentity(), action: "REVISE_REQUEST", requestItemId: request.itemId,
        expectedVersion: 2, quantity: "5.000000", reason: "Synthetic invalid revision below fulfilled" }, fixture.maker), /INVENTORY_REVISION_BELOW_FULFILLED/u);
      const balances = await fixtureBalances(pool, fixture.inventory);
      expect(String(balances.find(balance => balance.id === fixture.inventory.firstBalanceId)!.qty)).toBe("4.000000");
    });
  });

  localTest("AC-04/AC-17: reservations cannot exceed stock and fulfilled reservation is released exactly once", async () => {
    await withVerifiedServices(async ({ pool, redis }) => {
      const fixture = await createWarehouseFixture(pool, redis);
      const first = await fixture.createRequest("6.000000");
      const second = await fixture.createRequest("5.000000");
      await fixture.approve(first.id);
      await fixture.approve(second.id);
      const reserve = (requestItemId: string, quantity: string) => fixture.service.execute({ ...commandIdentity(), action: "RESERVE",
        requestItemId, balanceId: fixture.inventory.firstBalanceId, quantity }, fixture.checker);
      const reservation = await reserve(first.itemId, "6.000000");
      await rejects(reserve(second.itemId, "5.000000"), /INVENTORY_RESERVATION_EXCEEDED/u);
      const command = { ...commandIdentity(), action: "FULFILL", requestItemId: first.itemId, expectedVersion: 1,
        sourceBalanceId: fixture.inventory.firstBalanceId, destination: fixture.inventory.second,
        quantity: "6.000000", reservationId: reservation.id };
      const result = await fixture.service.execute(command, fixture.checker);
      const replay = await fixture.service.execute({ ...command, operationKey: `acceptance:${randomUUID()}` }, fixture.checker);
      expect(replay).toEqual(result);
      expect(await count(pool, "SELECT COUNT(*) AS total FROM sms_warehouse.wh_reservations WHERE id=? AND status='FULFILLED' AND reserved_qty=6 AND fulfilled_qty=6", [reservation.id])).toBe(1);
      const balances = await fixtureBalances(pool, fixture.inventory);
      expect(String(balances.find(balance => balance.id === fixture.inventory.firstBalanceId)!.qty)).toBe("4.000000");
    });
  });
});

localTest("TC-13: actual MySQL deadlock retries one whole operation without duplicate effects",async()=>{
 await withVerifiedServices(async({pool})=>{
  const first=`QA-LOCK-${randomUUID()}`,second=`QA-LOCK-${randomUUID()}`;
  for(const key of [first,second])await pool.execute("INSERT INTO sms_db.sm_document_sequences(sequence_key,next_value) VALUES (?,0)",[key]);
  let entered=0,release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});
  const commands=[operation({case:"deadlock-a",first,second}),operation({case:"deadlock-b",first,second})];
  const attempts=[0,0];
  await Promise.all(commands.map((command,index)=>runBusinessTransaction(pool,env,command,async connection=>{
   const keys=index===0?[first,second]:[second,first];attempts[index]++;
   await connection.query("SELECT next_value FROM sms_db.sm_document_sequences WHERE sequence_key=? FOR UPDATE",[keys[0]]);
   if(attempts[index]===1){if(++entered===2)release();await barrier;}
   for(const key of keys)await connection.execute("UPDATE sms_db.sm_document_sequences SET next_value=next_value+1 WHERE sequence_key=?",[key]);
   return{changed:true};
  })));
  const [values]=await pool.query<RowDataPacket[]>("SELECT next_value FROM sms_db.sm_document_sequences WHERE sequence_key IN (?,?)",[first,second]);
  expect(values.map(row=>Number(row.next_value))).toEqual([2,2]);expect(attempts.some(value=>value>1)).toBe(true);
 });
});

localTest("TC-14: actual MySQL lock timeout rolls back earlier writes on every bounded retry",async()=>{
 await withVerifiedServices(async({pool})=>{
  const key=`QA-TIMEOUT-${randomUUID()}`,item=randomUUID(),command=operation({case:"lock-timeout",key,item});
  await pool.execute("INSERT INTO sms_db.sm_document_sequences(sequence_key,next_value) VALUES (?,0)",[key]);
  const blocker=await pool.getConnection();await blocker.beginTransaction();
  try{
   await blocker.query("SELECT next_value FROM sms_db.sm_document_sequences WHERE sequence_key=? FOR UPDATE",[key]);
   await rejects(runBusinessTransaction(pool,env,command,async connection=>{
    const [settings]=await connection.query<RowDataPacket[]>("SELECT @@session.innodb_lock_wait_timeout value");
    await connection.query("SET SESSION innodb_lock_wait_timeout=1");
    try{
     await connection.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,is_active) VALUES (?,?,'Synthetic rollback item','SPARE_PART','pcs',1)",[item,`QA-${item}`]);
     await connection.execute("UPDATE sms_db.sm_document_sequences SET next_value=next_value+1 WHERE sequence_key=?",[key]);
     return{changed:true};
    }finally{await connection.query("SET SESSION innodb_lock_wait_timeout=?",[Number(settings[0].value)]);}
   }),/Lock wait timeout/u);
   expect(await count(pool,"SELECT COUNT(*) total FROM sms_warehouse.wh_item_master WHERE id=?",[item])).toBe(0);
   expect(await count(pool,"SELECT COUNT(*) total FROM sms_db.sm_transaction_operations WHERE operation_key=?",[command.operationKey])).toBe(0);
  }finally{await blocker.rollback();blocker.release();}
 });
});


localTest("Warehouse HTTP save remains durable when approval startup fails, and retry creates no second request",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const fixture=await createWarehouseFixture(pool,redis);
  const serviceEnv={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
  const adapter=fixture.service.approvalAdapters().WAREHOUSE_REQUEST!;
  let unavailable=true;
  const policy={version:"synthetic-recovery",makerChecker:true,stages:[{code:"CHECK",permission:"WAREHOUSE_APPROVE",roleIds:[],employeeIds:[fixture.checker.employeeId],requiredCount:1}]};
  const {documentHash}=await import("../../src/services/transactions/business-transaction");
  const coordinator=new ApprovalCoordinator({WAREHOUSE_REQUEST:{...adapter,policy:async()=>{if(unavailable)throw new Error("APPROVAL_POLICY_NOT_CONFIGURED");return {...policy,hash:documentHash(policy)};}}},pool,async()=>redis,serviceEnv);
  const auth={getCurrentSession:async()=>({user:fixture.maker})} as unknown as AuthService;
  const command={...commandIdentity(),action:"REQUEST",carId:"00000000-0000-4000-8000-000000000004",items:[{itemId:fixture.inventory.itemId,quantity:"1",purpose:"MATERIAL"}]};
  const send=()=>handleInventoryRoute(new Request("http://localhost/api/inventory/commands",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(command)}),auth,fixture.service,()=>coordinator);
  const first=await send(),saved=await first.json();expect(first.status).toBe(200);expect(saved.success).toBe(true);expect(saved.data.approvalStartError).toBe("APPROVAL_POLICY_NOT_CONFIGURED");
  const [requests]=await pool.query<RowDataPacket[]>("SELECT document_status FROM sms_warehouse.wh_transactions WHERE id=?",[saved.data.id]);expect(requests[0].document_status).toBe("SUBMITTED");
  unavailable=false;
  const second=await send(),replayed=await second.json();expect(second.status).toBe(200);expect(replayed.data.id).toBe(saved.data.id);expect(replayed.data.approvalStartError).toBe(undefined);
  const [items]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?",[saved.data.id]);expect(Number(items[0].n)).toBe(1);
  const status=await coordinator.statusForSubject({subjectType:"WAREHOUSE_REQUEST",subjectId:saved.data.id},fixture.maker);expect(status.status).toBe("PENDING");
  const [decisions]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.sm_approval_results WHERE subject_type='WAREHOUSE_REQUEST' AND subject_id=?",[saved.data.id]);expect(Number(decisions[0].n)).toBe(0);
 });
});


localTest("TC-02: concurrent reservations for different requests cannot oversubscribe one eligible stock position",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),a=await f.createRequest(),b=await f.createRequest();await f.approve(a.id);await f.approve(b.id);
  const attempts=await Promise.allSettled([[a.itemId,"6"],[b.itemId,"5"]].map(([requestItemId,quantity])=>f.service.execute({...commandIdentity(),action:"RESERVE",balanceId:f.inventory.firstBalanceId,requestItemId,quantity},f.checker)));
  expect(attempts.filter(result=>result.status==="fulfilled").length).toBe(1);
  expect(attempts.filter(result=>result.status==="rejected").length).toBe(1);
  const [reservations]=await pool.query<RowDataPacket[]>("SELECT CAST(SUM(reserved_qty-fulfilled_qty-released_qty) AS CHAR) reserved,COUNT(*) n FROM sms_warehouse.wh_reservations WHERE balance_id=? AND status='ACTIVE'",[f.inventory.firstBalanceId]);
  expect(Number(reservations[0].n)).toBe(1);expect(["5.000000","6.000000"].includes(String(reservations[0].reserved))).toBe(true);
  expect((await fixtureBalances(pool,f.inventory)).find(balance=>balance.id===f.inventory.firstBalanceId)!.qty).toBe("10.000000");
 });
});

localTest("TC-03: simultaneous transfers of the same physical identity leave exactly one active position",async()=>{
 await withLocal(async pool=>{
  const f=await createInventoryFixture(pool),physicalId=randomUUID();
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items(id,item_id,item_type) VALUES (?,?,'INDIVIDUAL')",[physicalId,f.itemId]);
  const first={...f.first,inventoryItemId:physicalId},second={...f.second,inventoryItemId:physicalId};
  const opening=await executeInventory(pool,{businessEventKey:`physical:${randomUUID()}`,movementType:"CUSTOMER_RECEIPT",items:[{itemId:f.itemId,quantity:"1",presenceMove:true,destination:first}]});
  const sourceBalanceId=opening.items[0].destinationBalanceId!;
  const attempts=await Promise.allSettled(Array.from({length:25},()=>executeInventory(pool,{businessEventKey:`physical:${randomUUID()}`,movementType:"TRANSFER",items:[{itemId:f.itemId,quantity:"1",presenceMove:true,sourceBalanceId,destination:second}]})));
  expect(attempts.filter(result=>result.status==="fulfilled").length).toBe(1);
  const [positions]=await pool.query<RowDataPacket[]>("SELECT location_id,CAST(qty AS CHAR) qty,presence_active FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=?",[physicalId]);
  expect(positions.filter(row=>row.presence_active).length).toBe(1);expect(positions.find(row=>row.presence_active)!.location_id).toBe(f.second.locationId);
  expect(positions.filter(row=>row.qty==="1.000000").length).toBe(1);expect(positions.filter(row=>row.qty!=="0.000000"&&row.qty!=="1.000000").length).toBe(0);
 });
});

localTest("TC-04: concurrent creation of an identical pooled position yields one canonical balance",async()=>{
 await withLocal(async pool=>{
  const f=await createInventoryFixture(pool),destination={...f.first,availabilityState:"HOLD" as const};
  const attempts=await Promise.all(Array.from({length:25},()=>executeInventory(pool,{businessEventKey:`pooled:${randomUUID()}`,movementType:"CUSTOMER_RECEIPT",items:[{itemId:f.itemId,quantity:"1",destination}]})));
  expect(new Set(attempts.map(result=>result.items[0].destinationBalanceId)).size).toBe(1);
  const [balances]=await pool.query<RowDataPacket[]>("SELECT id,CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND location_id=? AND availability_state='HOLD'",[f.itemId,f.first.locationId]);
  expect(balances.length).toBe(1);expect(balances[0].qty).toBe("25.000000");
  const [movements]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE destination_balance_id=?",[balances[0].id]);expect(Number(movements[0].n)).toBe(25);
 });
});


localTest("TC-37: actual persisted audit JSON redacts nested credentials and bearer text",async()=>{
 await withLocal(async pool=>{
  const recordId=randomUUID(),secret=`synthetic-private-${randomUUID()}`;
  await runBusinessTransaction(pool,env,operation({recordId}),async connection=>{await insertAuditLog(connection,"sms_db","sms_log",{actorId,actorName:"Synthetic auditor",module:"inventory",recordId,action:"inventory.synthetic_audit",oldValue:{qty:"0.123456"},newValue:{qty:"2.000001",nested:{accessToken:secret,password:secret},notes:`Bearer ${secret}`}});return {id:recordId};});
  const [audit]=await pool.query<RowDataPacket[]>("SELECT old_data,new_data FROM sms_log.log_audit_trails WHERE record_id=? AND table_name='inventory'",[recordId]);
  expect(audit.length).toBe(1);
  const value=typeof audit[0].new_data==="string"?JSON.parse(audit[0].new_data):audit[0].new_data;
  expect(JSON.stringify(value).includes(secret)).toBe(false);expect(value.qty).toBe("2.000001");expect(value.nested.accessToken).toBe("[redacted]");expect(value.nested.password).toBe("[redacted]");
 });
});

localTest("TC-29/TC-36: authenticated HTTP handler rejects unauthorized posting and direct ledger mutation",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),command={...commandIdentity(),action:"REQUEST",carId:"00000000-0000-4000-8000-000000000004",items:[{itemId:f.inventory.itemId,quantity:"1",purpose:"MATERIAL"}]};
  const auth={getCurrentSession:async()=>({user:{...f.maker,permissions:[]}})} as unknown as AuthService;
  const denied=await handleInventoryRoute(new Request("http://localhost/api/inventory/commands",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(command)}),auth,f.service);
  expect(denied.status).toBe(403);
  const authorized={getCurrentSession:async()=>({user:f.maker})} as unknown as AuthService;
  const [before]=await pool.query<RowDataPacket[]>("SELECT i.* FROM sms_warehouse.wh_inventory_movement_items i WHERE item_id=? ORDER BY id",[f.inventory.itemId]);
  const response=await handleInventoryRoute(new Request(`http://localhost/api/inventory/movements/${before[0].movement_id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({quantity:"999"})}),authorized,f.service);
  expect(response.status).toBe(404);
  const invalid=await handleInventoryRoute(new Request("http://localhost/api/inventory/commands",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...command,action:"UPDATE_MOVEMENT",movementId:before[0].movement_id})}),authorized,f.service);
  expect(invalid.status).toBe(400);
  const [after]=await pool.query<RowDataPacket[]>("SELECT i.* FROM sms_warehouse.wh_inventory_movement_items i WHERE item_id=? ORDER BY id",[f.inventory.itemId]);expect(after).toEqual(before);
 });
});
