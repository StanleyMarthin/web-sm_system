import { randomUUID } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { TransactionEnv } from "@/services/transactions/business-transaction";
import { qualifyTable } from "@/db/identifier";
import { z } from "zod";

export interface OutboxRedis {
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}
interface OutboxRow extends RowDataPacket {
  id: string; event_type: string; aggregate_reference: string; aggregate_version: string | null;
  payload: unknown; attempt_count: number;
}
const notificationSchema = z.object({ employeeIds: z.array(z.string().min(1).max(50)).min(1), title: z.string().min(1).max(255),
  body: z.string().min(1), data: z.record(z.string(), z.string()).optional() }).strict();

const publishOnce = `if redis.call('EXISTS',KEYS[1]) == 1 then return 0 end
local id = redis.call('XADD',KEYS[2],'*','eventId',ARGV[1],'payload',ARGV[2])
redis.call('SET',KEYS[1],id); return 1`;

export async function deliverOutboxBatch(pool: Pick<Pool, "getConnection">, env: TransactionEnv, redis: OutboxRedis, limit = 50): Promise<{ delivered: number; failed: number }> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("INVALID_OUTBOX_LIMIT");
  const table = qualifyTable(env.CORE_DB_NAME, "sm_transaction_outbox");
  const lease = randomUUID();
  const connection = await pool.getConnection();
  let rows: OutboxRow[];
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await connection.beginTransaction();
    [rows] = await connection.query<OutboxRow[]>(`SELECT id,event_type,aggregate_reference,aggregate_version,payload,attempt_count
      FROM ${table} WHERE (delivery_status='PENDING' AND next_attempt_at<=UTC_TIMESTAMP(3))
        OR (delivery_status='DELIVERING' AND lease_until<UTC_TIMESTAMP(3)) ORDER BY created_at,id LIMIT ${limit} FOR UPDATE SKIP LOCKED`);
    for (const row of rows) await connection.execute(`UPDATE ${table} SET delivery_status='DELIVERING',lease_token=?,lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 60 SECOND),attempt_count=attempt_count+1 WHERE id=?`, [lease, row.id]);
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
  let delivered = 0, failed = 0;
  for (const row of rows) {
    const ack = await pool.getConnection();
    try {
      const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
      let stream = "sms:business:events", message: unknown = { eventId: row.id, eventType: row.event_type,
        aggregateReference: row.aggregate_reference, aggregateVersion: row.aggregate_version, payload };
      if (row.event_type === "notification.requested") {
        const notification = notificationSchema.parse(payload);
        stream = "notif:requests";
        message = { eventId: row.id, target: { type: "employee", employeeIds: [...new Set(notification.employeeIds)] },
          notification: { title: notification.title, body: notification.body, ...(notification.data ? { data: notification.data } : {}) }, source: "business-outbox" };
      }
      await redis.eval(publishOnce, { keys: [`outbox:published:${row.id}`, stream], arguments: [row.id, JSON.stringify(message)] });
      await ack.execute(`UPDATE ${table} SET delivery_status='PUBLISHED',published_at=UTC_TIMESTAMP(3),lease_token=NULL,lease_until=NULL,last_error=NULL WHERE id=? AND lease_token=?`, [row.id, lease]);
      delivered++;
    } catch (error) {
      const attempts = Number(row.attempt_count) + 1;
      const delaySeconds = Math.min(3600, 2 ** Math.min(attempts, 12));
      await ack.execute(`UPDATE ${table} SET delivery_status=?,next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND),lease_token=NULL,lease_until=NULL,last_error=? WHERE id=? AND lease_token=?`,
        [attempts >= 10 ? "FAILED" : "PENDING", delaySeconds, error instanceof Error ? error.name : "DELIVERY_ERROR", row.id, lease]);
      failed++;
    } finally { ack.release(); }
  }
  return { delivered, failed };
}
