import { expect, test } from "bun:test";
import { countdownBatchCreateRequestSchema } from "@smsystem/contracts/countdown";
import { handleCountdownBatchCreateRoute } from "@/routes/countdown/countdown.routes";
import { DefaultCountdownService } from "@/services/countdown/countdown.service";
import { CountdownRepository } from "@/repositories/countdown/countdown.repo";
import type { WebSession } from "@/services/auth/session.service";
import { documentHash } from "@/services/transactions/business-transaction";

const item = { carId: "CAR", panelId: 12, divisionId: 12, sectionName: "DEPAN", jobTypeId: "SANDING", targetHoursInitial: 3, deadlineDate: "2026-12-23" };
const input = { operationKey: "fixture-countdown-batch", items: [item, { ...item, jobTypeId: "PEMASANGAN", targetHoursInitial: 8 }] };
const session = { user: { employeeId: "EMP", permissions: ["COUNTDOWN_CREATE"], roleProfile: { scopeBasis: "ASSIGNED_DIVISIONS" }, scope: { canViewAllUnits: false, canViewAssignedUnits: true, divisionIds: [12], unitIds: ["CAR"], managedDivisionIds: [] } } } as unknown as WebSession;
const request = (body: unknown = input) => new Request("http://localhost/api/countdown/batch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("batch accepts one or many jobs, rejects duplicate and mixed Part/division rows", () => {
  expect(countdownBatchCreateRequestSchema.safeParse(input).success).toBe(true);
  expect(countdownBatchCreateRequestSchema.safeParse({ ...input, items: [item] }).success).toBe(true);
  for (const items of [[], [item, item], [item, { ...input.items[1], panelId: 13 }], [item, { ...input.items[1], divisionId: 7 }], [{ ...item, targetHoursInitial: 0 }]]) expect(countdownBatchCreateRequestSchema.safeParse({ ...input, items }).success).toBe(false);
});

test("batch route checks session and creation permission, validates before calling service", async () => {
  let calls = 0;
  const service = { createBatch: async () => { calls++; return ["ONE", "TWO"]; } } as never;
  const auth = (value: WebSession | null) => ({ getCurrentSession: async () => value }) as never;
  expect((await handleCountdownBatchCreateRoute(request(), auth(null), service)).status).toBe(401);
  expect((await handleCountdownBatchCreateRoute(request(), auth({ ...session, user: { ...session.user, permissions: ["UNIT_CATALOG_CREATE"] } }), service)).status).toBe(403);
  expect((await handleCountdownBatchCreateRoute(request({ ...input, items: [item, item] }), auth(session), service)).status).toBe(400);
  expect(calls).toBe(0);
  const response = await handleCountdownBatchCreateRoute(request(), auth(session), service);
  expect(response.status).toBe(201); expect((await response.json()).data.countdownIds).toEqual(["ONE", "TWO"]);
});

test("every batch row obeys creator division scope even for an assigned vehicle", async () => {
  let writes = 0;
  const service = new DefaultCountdownService({ createCountdownBatch: async () => { writes++; return []; } } as never);
  await expect(service.createBatch(session, { ...input, items: [item, { ...input.items[1], divisionId: 7 }] })).rejects.toThrow("SCOPE_FORBIDDEN");
  expect(writes).toBe(0);
});

function fixture(failSecond = false) {
  let stored: unknown[][] = [], pending: unknown[][] = [], commits = 0, rollbacks = 0;
  let operation: Record<string, unknown> | null = null, savedOperation: Record<string, unknown> | null = null;
  const connection = {
    async beginTransaction() { pending = [...stored]; operation = savedOperation ? { ...savedOperation } : null; },
    async commit() { stored = [...pending]; savedOperation = operation ? { ...operation } : null; commits++; },
    async rollback() { pending = [...stored]; rollbacks++; }, release() {},
    async query(sql: string) {
      if (sql.includes("SET TRANSACTION")) return [[], []];
      if (sql.includes("sm_transaction_operations")) return [[operation], []];
      if (sql.includes("FROM cars")) return [[{ id: "CAR", status: "PLAN" }], []];
      if (sql.includes("FROM sm_divisi")) return [[{ id: 12, parent_id: null, divisionId: 12, parentId: null }], []];
      return [[{ id: 12 }], []];
    },
    async execute(sql: string, values: unknown[]) {
      if (sql.includes("INSERT INTO `sms_core`.`sm_transaction_operations`")) operation ??= { id: "1", operation_key: values[0], business_event_key: values[1], operation_type: values[2], request_hash: values[3], actor_employee_id: values[4], result_json: null, completed_at: null };
      if (sql.includes("INSERT INTO sm_jobdesc_countdown")) {
        if (failSecond && pending.length === 1) throw Error("SECOND_ROW_FAILED");
        pending.push(values);
      }
      if (sql.includes("SET result_json=")) Object.assign(operation!, { result_json: values[0], completed_at: "2026-12-22" });
      return [{ affectedRows: 1 }, []];
    },
  };
  const repo = new CountdownRepository(() => ({ getConnection: async () => connection }) as never, { CORE_DB_NAME: "sms_core", AUDIT_DB_NAME: "sms_log" });
  const params = { employeeId: "EMP", scope: { ...session.user.scope, canViewAllUnits: true } };
  return { repo, params, result: () => ({ stored, commits, rollbacks, hash: savedOperation?.request_hash }) };
}

test("multi-create uses one transaction, preserves per-job targets, and identical retry creates zero extras", async () => {
  const f = fixture();
  const ids = await f.repo.createCountdownBatch(f.params, input);
  expect(ids.length).toBe(2); expect(new Set(ids).size).toBe(2);
  expect(f.result().stored.map(row => row[10])).toEqual([3, 8]);
  expect(f.result().hash).toBe(documentHash({ items: input.items }));
  expect(await f.repo.createCountdownBatch(f.params, input)).toEqual(ids);
  expect(f.result().stored.length).toBe(2);
  await expect(f.repo.createCountdownBatch(f.params, { ...input, items: [{ ...item, targetHoursInitial: 4 }] })).rejects.toThrow("OPERATION_CONFLICT");
});

test("failure on a later row rolls back earlier jobs and does not commit", async () => {
  const f = fixture(true);
  await expect(f.repo.createCountdownBatch(f.params, input)).rejects.toThrow("SECOND_ROW_FAILED");
  expect(f.result().stored).toEqual([]); expect(f.result().commits).toBe(0); expect(f.result().rollbacks).toBe(1);
});
