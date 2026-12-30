import { describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import type { Pool } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "../../src/config/env";
import { DefaultPurchaseReportsService } from "../../src/services/purchase/purchase-reports.service";
import { purchaseReportQuerySchema } from "../../../../packages/contracts/src/purchase/purchase-reports";

const actor = { employeeId: "synthetic-purchase-report-reader", permissions: ["PURCHASE_VIEW"] } as AuthUser;
const env = { PURCHASE_DB_NAME: "sms_purchase", CORE_DB_NAME: "sms_db" } as ApiEnv;
const query = { report: "orders", from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" };

describe("Purchase report policy and contracts", () => {
  test("validates bounded periods, pagination and report-specific filters", () => {
    for (const change of [{ to: query.from }, { from: "2024-01-01T00:00:00Z" }, { limit: 101 }, { currency: "rupiah" }, { report: "workload", currency: "IDR" }, { report: "vendors", currency: "IDR" }, { sortBy: "employee" }, { sortBy: "amount DESC;DROP TABLE x" }, { search: "x".repeat(201) }, { sortDirection: "sideways" }]) expect(purchaseReportQuerySchema.safeParse({ ...query, ...change }).success).toBe(false);
    expect(purchaseReportQuerySchema.parse({ ...query, limit: "10", currency: "IDR" }).limit).toBe(10);
  });

  test("rejects unauthorized requests before a database connection", async () => {
    let called = false;
    const service = new DefaultPurchaseReportsService({ getConnection: async () => { called = true; throw new Error("unexpected database access"); } } as unknown as Pool, env);
    await assert.rejects(service.read(query, { ...actor, permissions: [] }), /FORBIDDEN/u);
    await assert.rejects(service.read({ ...query, limit: -1 }, actor));
    await assert.rejects(service.read({ ...query, sortBy: "employee" }, actor));
    expect(called).toBe(false);
  });

  test("retains exact revision values and pagination total on an empty page", async () => {
    let released = 0;
    const responses = [[{ id: "IDR:pcs", currency: "IDR", amount: "1234567890.123456789012", approvedAmount: "1234567890.000000000001", reportTotal: 3 }], [{ id: null, reportTotal: 3 }]];
    const calls: string[] = [];
    const service = new DefaultPurchaseReportsService({ getConnection: async () => ({ query: async (sql: string) => { calls.push(sql); return [responses.shift()]; }, release: () => { released++; } }) } as unknown as Pool, env);
    const result = await service.read({ ...query, limit: 1 }, actor);
    expect(result.rows[0].amount).toBe("1234567890.123456789012");
    expect(result.rows[0].approvedAmount).toBe("1234567890.000000000001");
    expect(result.pagination).toEqual({ offset: 0, limit: 1, total: 3, hasMore: true });
    const empty = await service.read({ ...query, offset: 50 }, actor);
    expect(empty.rows).toEqual([]);
    expect(empty.pagination.total).toBe(3);
    expect(calls[0]).toContain("r.revision_id=h.active_revision_id");
    expect(calls[0]).toContain("GROUP BY currency,uom");
    expect(released).toBe(2);
  });

  test("propagates unavailable data instead of returning a zero workload", async () => {
    let released = false;
    const service = new DefaultPurchaseReportsService({ getConnection: async () => ({ query: async () => { throw new Error("database unavailable"); }, release: () => { released = true; } }) } as unknown as Pool, env);
    await assert.rejects(service.read({ ...query, report: "workload" }, actor), /database unavailable/u);
    expect(released).toBe(true);
  });

  test("filters literal text before totals and pages, and sorts precise values numerically", async () => {
    let call: { sql: string; values: unknown[] } | undefined;
    const service = new DefaultPurchaseReportsService({ getConnection: async () => ({ query: async (sql: string, values: unknown[]) => { call = { sql, values }; return [[{ id: null, reportTotal: 0 }]]; }, release() {} }) } as unknown as Pool, env);
    const search = "' %_=";
    await service.read({ ...query, search, sortBy: "amount", sortDirection: "desc", limit: 1, offset: 25 }, actor);
    expect(call!.sql.includes(search)).toBe(false);
    expect(call!.values.slice(-4)).toEqual(["%' =%=_==%", "%' =%=_==%", 1, 25]);
    expect(call!.sql).toContain("FROM filtered_rows ORDER BY CAST(filtered_rows.`amount` AS DECIMAL(60,12)) DESC");
    expect(call!.sql).toContain("COUNT(*) reportTotal FROM filtered_rows");
    expect(call!.sql).toContain("ORDER BY CAST(page_rows.`amount` AS DECIMAL(60,12)) DESC");
  });
});
