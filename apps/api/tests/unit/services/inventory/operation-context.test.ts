import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { Pool, PoolConnection } from "mysql2/promise";
import { documentHash, getBusinessOperationId, runBusinessTransaction } from "@/services/transactions/business-transaction";

const env = { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" };
const input = { operationKey: "test:operation", businessEventKey: "test:event", operationType: "test.context", actorId: "synthetic-actor", request: { quantity: "1" } };

function fixture() {
  let released = 0, rolledBack = 0;
  const connection = {
    async query(sql: string) {
      return sql.includes("SELECT CAST(id AS CHAR)") ? [[{ id: "9007199254740993", operation_key: input.operationKey, business_event_key: input.businessEventKey,
        operation_type: input.operationType, request_hash: documentHash(input.request), actor_employee_id: input.actorId, result_json: null, completed_at: null }]] : [[]];
    },
    async execute() { return [{ affectedRows: 1 }]; },
    async beginTransaction() {}, async commit() {}, async rollback() { rolledBack++; },
    release() { released++; },
  } as unknown as PoolConnection;
  const pool = { async getConnection() { return connection; } } as Pick<Pool, "getConnection">;
  return { connection, pool, released: () => released, rolledBack: () => rolledBack };
}

test("the transaction binds its exact BIGINT operation only for its own connection and clears before pool reuse", async () => {
  const f = fixture();
  expect(getBusinessOperationId(f.connection)).toBe(undefined);
  const result = await runBusinessTransaction(f.pool, env, input, async connection => {
    expect(getBusinessOperationId(connection)).toBe("9007199254740993");
    expect(getBusinessOperationId({} as PoolConnection)).toBe(undefined);
    return { id: "synthetic-document" };
  });
  expect(result.id).toBe("synthetic-document");
  expect(getBusinessOperationId(f.connection)).toBe(undefined);
  expect(f.released()).toBe(1);
});

test("rollback clears the operation context before the same pooled connection is reused", async () => {
  const f = fixture();
  await rejects(runBusinessTransaction(f.pool, env, input, async connection => {
    expect(getBusinessOperationId(connection)).toBe("9007199254740993");
    throw Error("SYNTHETIC_ROLLBACK");
  }), /SYNTHETIC_ROLLBACK/u);
  expect(f.rolledBack()).toBe(1);
  expect(getBusinessOperationId(f.connection)).toBe(undefined);
  expect(f.released()).toBe(1);
});

test("deadlock retry clears the operation before releasing and reusing the connection", async () => {
  const f = fixture(), release = f.connection.release.bind(f.connection);
  let attempts = 0;
  f.connection.release = () => { expect(getBusinessOperationId(f.connection)).toBe(undefined); release(); };
  await runBusinessTransaction(f.pool, env, input, async connection => {
    expect(getBusinessOperationId(connection)).toBe("9007199254740993");
    if (++attempts === 1) throw Object.assign(Error("synthetic deadlock"), { code: "ER_LOCK_DEADLOCK" });
    return { complete: true };
  });
  expect(attempts).toBe(2);
  expect(f.rolledBack()).toBe(1);
  expect(f.released()).toBe(2);
});
