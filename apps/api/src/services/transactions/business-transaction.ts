import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { insertAuditLog } from "@/repositories/audit/audit.repo";

export type TransactionEnv = Pick<ApiEnv, "CORE_DB_NAME" | "AUDIT_DB_NAME">;
const operationIds = new WeakMap<PoolConnection, string>();

export function getBusinessOperationId(connection: PoolConnection): string | undefined {
  return operationIds.get(connection);
}

export interface BusinessOperation {
  operationKey: string;
  businessEventKey: string;
  operationType: string;
  actorId: string;
  request: unknown;
}

function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, canonical(child)]));
  if (typeof value === "bigint" || typeof value === "undefined" || (typeof value === "number" && !Number.isFinite(value))) throw new Error("INVALID_OPERATION_PAYLOAD");
  return value;
}

export function documentHash(document: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(document))).digest("hex");
}

export async function emitTransactionEvent(connection: PoolConnection, env: TransactionEnv, event: {
  eventType: string; aggregateReference: string; aggregateVersion?: string | number; payload: unknown;
}): Promise<void> {
  await connection.execute(`INSERT INTO ${qualifyTable(env.CORE_DB_NAME, "sm_transaction_outbox")}
    (id,event_type,aggregate_reference,aggregate_version,payload,delivery_status,attempt_count,next_attempt_at,created_at)
    VALUES (?,?,?,?,?,'PENDING',0,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,
  [randomUUID(), event.eventType, event.aggregateReference, event.aggregateVersion ?? null, JSON.stringify(canonical(event.payload))]);
}

interface OperationRow extends RowDataPacket {
  id: string; operation_key: string; business_event_key: string; operation_type: string;
  request_hash: string; actor_employee_id: string; result_json: unknown; completed_at: string | null;
}

function replay<T>(row: OperationRow, input: BusinessOperation, hash: string): T {
  if (row.operation_type !== input.operationType || row.request_hash !== hash || row.actor_employee_id !== input.actorId || row.business_event_key !== input.businessEventKey) throw new Error("OPERATION_CONFLICT");
  if (!row.completed_at || row.result_json === null) throw new Error("OPERATION_INCOMPLETE");
  return (typeof row.result_json === "string" ? JSON.parse(row.result_json) : row.result_json) as T;
}

export async function runBusinessTransaction<T>(pool: Pick<Pool, "getConnection">, env: TransactionEnv, input: BusinessOperation,
  action: (connection: PoolConnection, operationId: string) => Promise<T>): Promise<T> {
  for (const [key, limit] of [[input.operationKey, 100], [input.businessEventKey, 160], [input.operationType, 64], [input.actorId, 50]] as const) {
    if (typeof key !== "string" || !key.trim() || key.length > limit) throw new Error("INVALID_OPERATION_IDENTITY");
  }
  const hash = documentHash(input.request);
  const auditContext = input.request && typeof input.request === "object" && !Array.isArray(input.request)
    ? Object.fromEntries(Object.entries(input.request).filter(([key, value]) => (key === "reason" || key === "occurredAt") && typeof value === "string")) : {};
  const table = qualifyTable(env.CORE_DB_NAME, "sm_transaction_operations");
  for (let attempt = 0; ; attempt++) {
    const connection = await pool.getConnection();
    let committed = false;
    let commitAttempted = false;
    try {
      await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
      await connection.beginTransaction();
      await connection.execute(`INSERT INTO ${table}
        (operation_key,business_event_key,operation_type,request_hash,actor_employee_id,created_at)
        VALUES (?,?,?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE id=id`,
      [input.operationKey, input.businessEventKey, input.operationType, hash, input.actorId]);
      const [rows] = await connection.query<OperationRow[]>(`SELECT CAST(id AS CHAR) AS id,operation_key,business_event_key,
        operation_type,request_hash,actor_employee_id,result_json,completed_at FROM ${table}
        WHERE operation_key=? OR business_event_key=? ORDER BY id FOR UPDATE`, [input.operationKey, input.businessEventKey]);
      if (rows.length !== 1) throw new Error("OPERATION_CONFLICT");
      const row = rows[0];
      if (row.operation_type !== input.operationType || row.request_hash !== hash || row.actor_employee_id !== input.actorId || row.business_event_key !== input.businessEventKey) throw new Error("OPERATION_CONFLICT");
      if (row.completed_at) {
        const result = replay<T>(row, input, hash);
        commitAttempted = true;
        await connection.commit(); committed = true;
        return result;
      }
      operationIds.set(connection, row.id);
      const result = await action(connection, row.id);
      const json = JSON.stringify(canonical(result));
      await connection.execute(`UPDATE ${table} SET result_json=?,completed_at=UTC_TIMESTAMP(3) WHERE id=? AND completed_at IS NULL`, [json, row.id]);
      await emitTransactionEvent(connection, env, { eventType: "operation.committed", aggregateReference: input.businessEventKey, payload: { operationId: row.id, operationType: input.operationType, actorId: input.actorId } });
      await insertAuditLog(connection, env.CORE_DB_NAME, env.AUDIT_DB_NAME, {
        actorId: input.actorId, actorName: input.actorId, action: input.operationType, module: "business_operations",
        recordId: row.id, newValue: { businessEventKey: input.businessEventKey, requestHash: hash, result, ...auditContext },
      });
      commitAttempted = true;
      await connection.commit(); committed = true;
      return result;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (commitAttempted && ["PROTOCOL_CONNECTION_LOST", "ECONNRESET", "EPIPE", "ETIMEDOUT"].includes(code ?? "")) {
        connection.destroy();
        const recovery = await pool.getConnection();
        try {
          const [rows] = await recovery.query<OperationRow[]>(`SELECT CAST(id AS CHAR) AS id,operation_key,business_event_key,
            operation_type,request_hash,actor_employee_id,result_json,completed_at FROM ${table}
            WHERE operation_key=? OR business_event_key=? ORDER BY id`, [input.operationKey, input.businessEventKey]);
          if (rows.length > 1) throw new Error("OPERATION_CONFLICT");
          if (rows[0]?.completed_at) return replay<T>(rows[0], input, hash);
        } finally { recovery.release(); }
        throw error;
      }
      if (!committed) {
        try { await connection.rollback(); } catch (rollbackError) { connection.destroy(); throw new AggregateError([error, rollbackError], "TRANSACTION_ROLLBACK_FAILED"); }
      }
      if (attempt < 2 && (code === "ER_LOCK_DEADLOCK" || code === "ER_LOCK_WAIT_TIMEOUT")) {
        await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
        continue;
      }
      throw error;
    } finally {
      operationIds.delete(connection);
      connection.release();
    }
  }
}
