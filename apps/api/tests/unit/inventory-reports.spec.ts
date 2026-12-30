import { describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import type { Pool } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "../../src/config/env";
import { DefaultInventoryReportsService } from "../../src/services/inventory/inventory-reports.service";
import { inventoryReportQuerySchema } from "../../../../packages/contracts/src/inventory/inventory-reports";

const env = { WAREHOUSE_DB_NAME: "sms_warehouse", CORE_DB_NAME: "sms_db" } as ApiEnv;
const actor = { employeeId: "synthetic-report-reader", permissions: ["WAREHOUSE_VIEW"], scope: { canViewAllUnits: false, canViewAssignedUnits: true, unitIds: ["unit-a"], divisionIds: [3], managedDivisionIds: [4] } } as AuthUser;
const query = { report: "positions", from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" };

describe("canonical inventory reports", () => {
  test("validates a bounded half-open period and relevant filters", () => {
    for (const change of [{ to: query.from }, { from: "2024-01-01T00:00:00Z" }, { limit: 101 }, { countdownId: "job" }, { from: "bad" },{sortBy:"item;DROP TABLE x"},{sortDirection:"sideways"},{search:"x".repeat(201)}]) {
      expect(inventoryReportQuerySchema.safeParse({ ...query, ...change }).success).toBe(false);
    }
    expect(inventoryReportQuerySchema.parse({ ...query, report: "material", countdownId: "job", limit: "10" }).limit).toBe(10);
    expect(inventoryReportQuerySchema.safeParse({...query,report:"deadstock",timeBasis:"posted"}).success).toBe(false);
    expect(inventoryReportQuerySchema.parse({...query,report:"deadstock"}).timeBasis).toBe("occurred");
  });

  test("rejects unauthorized users and invalid filters before acquiring a connection", async () => {
    let acquisitions = 0;
    const pool = { getConnection: async () => { acquisitions++; throw new Error("unexpected DB access"); } } as unknown as Pool;
    const service = new DefaultInventoryReportsService(pool, env);
    await assert.rejects(service.read(query, { ...actor, permissions: ["WAREHOUSE_REQUEST_VIEW_OWN"] }), /INVENTORY_FORBIDDEN/u);
    await assert.rejects(service.read({ ...query, to: query.from }, actor));
    expect(acquisitions).toBe(0);
  });

  test("keeps exact quantities and total metadata when a later page has no rows", async () => {
    let released = 0;
    const responses = [
      [{ id: "position-a", openingQuantity: "999999999999.999999", inQuantity: "0.000001", outQuantity: "0.000000", closingQuantity: "1000000000000.000000", reportTotal: 3 }],
      [{ id: null, reportTotal: 3 }],
    ];
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const pool = { getConnection: async () => ({
      query: async (sql: string, values: unknown[]) => { calls.push({ sql, values }); return [responses.shift()]; },
      release: () => { released++; },
    }) } as unknown as Pool;
    const service = new DefaultInventoryReportsService(pool, env);
    const first = await service.read({ ...query, limit: 1 }, actor);
    expect(first.rows[0].closingQuantity).toBe("1000000000000.000000");
    expect(first.pagination).toEqual({ offset: 0, limit: 1, total: 3, hasMore: true });
    expect(first.rows[0].reportTotal).toBe(undefined);
    const empty = await service.read({ ...query, offset: 99 }, actor);
    expect(empty.rows).toEqual([]);
    expect(empty.pagination.total).toBe(3);
    expect(empty.pagination.hasMore).toBe(false);
    expect(calls[0].sql).toContain("JOIN scoped_balances scoped ON scoped.id=i.source_balance_id");
    expect(calls[0].sql).toContain("JOIN scoped_balances scoped ON scoped.id=i.destination_balance_id");
    expect(calls[0].values.slice(0, 6)).toEqual(["unit-a", actor.employeeId, actor.employeeId, actor.employeeId, 3, 4]);
    expect(released).toBe(2);
  });

  test("releases the connection and propagates SQL failure instead of returning empty data", async () => {
    let released = false;
    const service = new DefaultInventoryReportsService({ getConnection: async () => ({ query: async () => { throw new Error("database unavailable"); }, release: () => { released = true; } }) } as unknown as Pool, env);
    await assert.rejects(service.read({ ...query, report: "material" }, actor), /database unavailable/u);
    expect(released).toBe(true);
  });

  test("search is literal and parameterized, numeric sorting and totals precede pagination",async()=>{
    let sql="",values:unknown[]=[];
    const service=new DefaultInventoryReportsService({async getConnection(){return{async query(text:string,params:unknown[]){sql=text;values=params;return[[{id:null,reportTotal:0}]];},release(){}};}} as never,env);
    const search="part' %_=";
    await service.read({...query,search,sortBy:"closingQuantity",sortDirection:"desc",offset:25},actor);
    expect(sql.includes(search)).toBe(false);
    expect(sql.includes("CAST(filtered_rows.`closingQuantity` AS DECIMAL(60,24)) DESC")).toBe(true);
    expect(sql.includes("COUNT(*) reportTotal FROM filtered_rows")).toBe(true);
    expect(values.slice(-6)).toEqual(["%part' =%=_==%","%part' =%=_==%","%part' =%=_==%","%part' =%=_==%",25,25]);
  });
});
