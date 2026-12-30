import { expect, test } from "bun:test";
import { documentHash, runBusinessTransaction, type BusinessOperation } from "@/services/transactions/business-transaction";

function auditFixture(request: unknown) {
  const input: BusinessOperation = { operationKey: "synthetic-audit-operation", businessEventKey: "synthetic-audit-event",
    operationType: "inventory.post", actorId: "SM-03.004", request };
  const row = { id: "9007199254740993", operation_key: input.operationKey, business_event_key: input.businessEventKey,
    operation_type: input.operationType, actor_employee_id: input.actorId, request_hash: documentHash(request),
    result_json: null, completed_at: null };
  const audits: Record<string, unknown>[] = [];
  const connection = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async query() { return [[row], []]; },
    async execute(sql: string, values: unknown[]) {
      if (sql.includes("log_audit_trails")) audits.push(JSON.parse(String(values[8])));
      return [{ affectedRows: 1 }, []];
    },
  };
  return { input, audits, pool: { async getConnection() { return connection; } } };
}

test("business audit retains the original reason/time, redacts pasted credentials and excludes the request payload", async () => {
  const request = { reason: "Catatan terlambat; Bearer synthetic-private-token", occurredAt: "2026-01-01T01:02:03.000Z",
    password: "synthetic-private-password", items: [{ quantity: "0.100001" }] };
  const hash = documentHash(request), fixture = auditFixture(request);
  const result = await runBusinessTransaction(fixture.pool as never, { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" }, fixture.input, async () => {
    request.reason = "Changed after request hash";
    request.occurredAt = "2026-02-01T01:02:03.000Z";
    return { movementId: "synthetic-movement" };
  });
  expect(result).toEqual({ movementId: "synthetic-movement" });
  expect(fixture.audits).toEqual([{ businessEventKey: fixture.input.businessEventKey, requestHash: hash,
    result, reason: "Catatan terlambat; Bearer [redacted]", occurredAt: "2026-01-01T01:02:03.000Z" }]);
});

test("business audit does not copy non-string context or primitive/array requests", async () => {
  for (const request of [{ reason: { password: "synthetic-private-password" }, occurredAt: 42 }, ["reason"], null]) {
    const fixture = auditFixture(request);
    await runBusinessTransaction(fixture.pool as never, { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" }, fixture.input, async () => ({ complete: true }));
    expect(fixture.audits).toEqual([{ businessEventKey: fixture.input.businessEventKey,
      requestHash: documentHash(request), result: { complete: true } }]);
  }
});
