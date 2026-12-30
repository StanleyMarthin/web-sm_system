import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";

const env = { CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse" } as ApiEnv;
const actor = { employeeId: "reader", permissions: ["WAREHOUSE_VIEW"], divisionId: 7,
  scope: { canViewAllUnits: false, canViewAssignedUnits: true, unitIds: ["allowed-unit"], divisionIds: [7], managedDivisionIds: [8] } } as AuthUser;

function fixture(requests: Array<Record<string, unknown>> = [{ id: "request-301" }, { id: "request-302" }], details: Array<Record<string, unknown>> = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let released = false;
  const connection = {
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      if (sql.startsWith("SELECT (SELECT COUNT(*)")) return [[{ requestCount: 711, openLoanCount: 33, overdueLoanCount: 7, positionCount: 1204, movementCount: 1402 }]];
      if (sql.startsWith("SELECT COUNT(*) total")) return [[{ total: 711 }]];
      if (sql.startsWith("SELECT c.id,c.unit_name")) return [Array.from({ length: 26 }, (_, index) => ({ id: `unit-${index}`, name: `Unit ${index}` }))];
      if (sql.startsWith("SELECT id,item_name")) return [Array.from({ length: 26 }, (_, index) => ({ id: `item-${index}`, name: `Item ${index}`, category: "TOOLS", unit: "pcs" }))];
      if (sql.startsWith("SELECT t.id,t.request_number")) return [requests];
      if (sql.startsWith("SELECT i.id,i.transaction_id")) return [details];
      return [[]];
    },
    release() { released = true; },
  };
  const pool = { async getConnection() { return connection; } };
  return { service: new DefaultInventoryService(pool as never, env), queries, released: () => released };
}

test("inventory pagination reports actual totals and truncated references without per-unit reads", async () => {
  const f = fixture();
  const result = await f.service.read("requests", actor, false, { offset: 300, limit: 2 });
  expect(result.rows.map(row => row.id)).toEqual(["request-301", "request-302"]);
  expect(result.pagination).toEqual({ offset: 300, limit: 2, total: 711, hasMore: true });
  expect(result.summary).toEqual({ requestCount: 711, openLoanCount: 33, overdueLoanCount: 7, positionCount: 1204, movementCount: 1402 });
  expect(result.references.units.length).toBe(25);
  expect(result.referenceMeta?.units).toEqual({ limit: 25, returned: 25, truncated: true });
  expect(result.referenceMeta?.items.truncated).toBe(true);
  const unitQueries = f.queries.filter(query => query.sql.startsWith("SELECT c.id,c.unit_name"));
  expect(unitQueries.length).toBe(1);
  expect(unitQueries[0]!.sql.includes("car_project_assignment")).toBe(true);
  expect(unitQueries[0]!.sql.includes("sm_jobdesc_countdown")).toBe(true);
  expect(unitQueries[0]!.params).toEqual(["allowed-unit", "reader", "reader", "reader", 7, 8, 26, 0]);
  expect(f.queries.some(query => query.sql.includes("FOR SHARE"))).toBe(false);
  const request = f.queries.find(query => query.sql.startsWith("SELECT t.id,t.request_number"))!;
  expect(request.sql.includes("EXISTS(SELECT 1 FROM `sms_db`.`cars` c WHERE c.id=t.car_id")).toBe(true);
  expect(request.params.slice(-2)).toEqual([2, 300]);
  expect(f.released()).toBe(true);
});

test("request tracking preserves approval and original demand while deriving completion per line with exact quantities", async () => {
  const requests = [
    { id: "closed", status: "APPROVED" }, { id: "partial", status: "APPROVED" },
    { id: "pending", status: "SUBMITTED" }, { id: "empty", status: "APPROVED" },
    { id: "open", status: "APPROVED" }, { id: "exact", status: "APPROVED" },
  ];
  const detail = (requestId: string, id: string, quantity: string, fulfilledQuantity: string) => ({ id, requestId,
    name: "Synthetic request item", originalQuantity: "10.000000", quantity, fulfilledQuantity, version: 1 });
  const details = [detail("closed", "closed-a", "6.000000", "6.000000"),
    detail("partial", "partial-a", "1.000000", "1.000000"), detail("partial", "partial-b", "2.000000", "1.000000"),
    detail("pending", "pending-a", "6.000000", "6.000000"), detail("open", "open-a", "1.000000", "0.000000"),
    detail("exact", "exact-a", "900719925474.000001", "900719925474.000000")];
  const result = await fixture(requests, details).service.read("requests", actor);
  expect(result.rows.map(row => [row.id, row.status, row.fulfillmentStatus])).toEqual([
    ["closed", "APPROVED", "CLOSED"], ["partial", "APPROVED", "PARTIAL"], ["pending", "SUBMITTED", "PARTIAL"],
    ["empty", "APPROVED", "OPEN"], ["open", "APPROVED", "OPEN"], ["exact", "APPROVED", "PARTIAL"],
  ]);
  expect(result.rows[0]!.items).toEqual([details[0]]);
});

test("movement history reads only the reason for the authorized page without exposing operation audit payloads", async () => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const movements = [{ id: "visible-a", type: "TRANSFER", actor: "reader" }, { id: "visible-b", type: "OPENING_BALANCE", actor: "reader" }];
  const connection = { async query(sql: string, params: unknown[] = []) {
    queries.push({ sql, params });
    if (sql.startsWith("SELECT m.id,m.movement_type")) return [movements];
    if (sql.startsWith("SELECT m.id movementId")) return [[{ movementId: "visible-a", reason: "Alasan pencatatan terlambat" }]];
    if (sql.startsWith("SELECT COUNT(*) total")) return [[{ total: 2 }]];
    if (sql.startsWith("SELECT (SELECT COUNT(*)")) return [[{}]];
    return [[]];
  }, release() {} };
  const result = await new DefaultInventoryService({ async getConnection() { return connection; } } as never, { ...env, AUDIT_DB_NAME: "sms_log" }).read("movements", actor, false, { limit: 2 });
  expect(result.rows).toEqual([{ ...movements[0], reason: "Alasan pencatatan terlambat" }, { ...movements[1], reason: null }]);
  const audits = queries.filter(query => query.sql.startsWith("SELECT m.id movementId"));
  expect(audits.length).toBe(1);
  expect(audits[0]!.params).toEqual(["sms_db", "visible-a", "visible-b"]);
  expect(audits[0]!.sql).toContain("m.id IN (?,?)");
  expect(audits[0]!.sql).toContain("a.table_name='business_operations'");
  expect(audits[0]!.sql).toContain("o.business_event_key=m.business_event_key");
  expect(audits[0]!.sql.includes("a.new_data AS")).toBe(false);
});

test("own-request mode binds the current borrower and keeps aggregate stock private", async () => {
  const f = fixture();
  const result = await f.service.read("loans", actor, true);
  const loans = f.queries.find(query => query.sql.includes("FROM `sms_warehouse`.`wh_loans` l")&&!query.sql.startsWith("SELECT COUNT("))!;
  expect(loans.sql.includes("WHERE l.borrower_id=?")).toBe(true);
  expect(loans.params).toEqual(["reader", 26, 0]);
  expect(result.actorId).toBe("reader");
  expect(result.references.positions).toEqual([]);
  expect(f.queries.some(query => query.sql.startsWith("SELECT b.id"))).toBe(false);
  const summary = f.queries.find(query => query.sql.startsWith("SELECT (SELECT COUNT(*)"))!;
  expect(summary.sql.includes("0 positionCount,0 movementCount")).toBe(true);
});

test("inventory read rejects unauthorized sections and invalid pages before database access", async () => {
  const f = fixture();
  await rejects(f.service.read("balances", { ...actor, permissions: ["WAREHOUSE_REQUEST_VIEW_OWN"] }, true), /INVENTORY_FORBIDDEN/u);
  for (const options of [{ offset: -1 }, { limit: 0 }, { limit: 1001 }, { offset: 1.5 }]) {
    await rejects(f.service.read("requests", actor, false, options), /INVENTORY_PAGE_INVALID/u);
  }
  expect(f.queries.length).toBe(0);
});


test("searchable references query only the selected scoped source with literal search and actual pagination", async () => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const pool = { async getConnection() { return {
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      if (sql.startsWith("SELECT COUNT(*)")) return [[{ total: 26 }]];
      return [[{ id: "outside-first-thousand", name: "Remote item", category: "TOOLS", unit: "pcs" }]];
    }, release() {},
  }; } };
  const service = new DefaultInventoryService(pool as never, env), search = "part' %_=";
  const result = await service.read("references", actor, false, { reference: "items", search, offset: 25, limit: 1 });
  expect(queries.length).toBe(2);
  expect(queries[0]!.sql.includes("wh_item_aliases")).toBe(true);
  expect(queries[0]!.sql.includes("canonical_item_id IS NULL")).toBe(true);
  expect(queries[0]!.sql.includes(search)).toBe(false);
  expect(queries[0]!.params).toEqual(["%part' =%=_==%", "%part' =%=_==%", "%part' =%=_==%", "%part' =%=_==%", "%part' =%=_==%", 1, 25]);
  expect(result.references.items[0]!.id).toBe("outside-first-thousand");
  expect(result.references.units).toEqual([]);
  expect(result.summary).toEqual({});
  expect(result.pagination).toEqual({ offset: 25, limit: 1, total: 26, hasMore: false });
  expect(result.referenceMeta?.items).toEqual({ limit: 1, returned: 1, truncated: true });
});

test("reference search retains request scope and rejects private stock and invalid keys before queries", async () => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const service = new DefaultInventoryService({ async getConnection() { return {
    async query(sql: string, params: unknown[] = []) { queries.push({ sql, params }); return sql.startsWith("SELECT COUNT(*)") ? [[{ total: 0 }]] : [[]]; }, release() {},
  }; } } as never, env);
  await service.read("references", actor, true, { reference: "requestItems", search: "part" });
  expect(queries.length).toBe(2);
  expect(queries[0]!.sql.includes("(t.requester_id=? OR t.employee_id=?)")).toBe(true);
  expect(queries[0]!.params.slice(0, 2)).toEqual(["reader", "reader"]);
  expect(queries[0]!.params.slice(-2)).toEqual([25, 0]);
  for (const reference of ["positions", "parties", "locations", "movements"] as const) await rejects(service.read("references", actor, true, { reference }), /INVENTORY_FORBIDDEN/u);
  await rejects(service.read("references", actor, false, { reference: "__proto__" as never }), /INVENTORY_REFERENCE_INVALID/u);
  await rejects(service.read("requests", actor, false, { reference: "items" }), /INVENTORY_REFERENCE_INVALID/u);
  await rejects(service.read("references", actor, false, { reference: "items", search: "x".repeat(201) }), /INVENTORY_SEARCH_INVALID/u);
  expect(queries.length).toBe(2);
});
