import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { AuthUser } from "@smsystem/contracts/auth";
import { purchaseReferenceKeys } from "@smsystem/contracts/purchase-references";
import type { ApiEnv } from "@/config/env";
import { DefaultPurchaseReferenceService } from "@/services/purchase/purchase-reference.service";
import { purchaseReferenceSources } from "@/repositories/purchase/purchase-reference.queries";

const env = { CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse", PURCHASE_DB_NAME: "sms_purchase" } as ApiEnv;
const actor = { employeeId: "purchasing-helper", permissions: ["PURCHASE_VIEW"] } as AuthUser;

function fixture(empty=false) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let released = false;
  const pool = { async getConnection() { return {
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      if (sql.startsWith("SELECT COUNT(*)")) return [[{ total: 27 }]];
      if (sql.startsWith("SELECT h.id AS poId")) return [[{ poId: "selected-po", snapshot: { items: [{ poItemId: "selected-line", allocations: [{ prItemId: "original-request", qty: "0.123456" }] }] } }]];
      return [empty?[{id:null,label:null,total:27}]:[{ id: "selected-line", label: "Canonical option", poId: "selected-po", qty: "0.123456", unitPrice: "9.876543",referenceTotal:27,total:27 }]];
    }, release() { released = true; },
  }; } };
  return { service: new DefaultPurchaseReferenceService(pool as never, env), queries, released: () => released };
}

test("Purchase reference search uses canonical projections and literal bound search without responsibility ACL", async () => {
  const f = fixture(), search = "alias' %_=";
  const result = await f.service.read({ reference: "items", search, offset: 25, limit: 1 }, actor);
  expect(f.queries.length).toBe(1);
  expect(f.queries[0]!.sql.includes(purchaseReferenceSources(env).items.sql)).toBe(true);
  expect(f.queries[0]!.sql.includes("canonical_item_id IS NULL")).toBe(true);
  expect(f.queries[0]!.sql.includes("wh_item_aliases")).toBe(true);
  expect(f.queries[0]!.sql.includes(search)).toBe(false);
  expect(f.queries[0]!.params).toEqual(["%alias' =%=_==%", "%alias' =%=_==%", "%alias' =%=_==%", "%alias' =%=_==%", "%alias' =%=_==%", 1, 25]);
  expect(f.queries.some(query => query.sql.includes("pur_employee_responsibilities"))).toBe(false);
  expect(result.meta).toEqual({ offset: 25, limit: 1, total: 27, hasMoreRows: true });
  expect(result.rows[0]!.id).toBe("selected-line");
  expect(f.released()).toBe(true);
});

test("Purchase order references reuse selected snapshot allocation mapping and exact decimal strings", async () => {
  const f = fixture();
  const result = await f.service.read({ reference: "orderItems", search: "selected-po" }, actor);
  expect(f.queries.length).toBe(2);
  expect(f.queries[1]!.params).toEqual(["selected-po"]);
  expect(result.rows[0]).toMatchObject({ id: "selected-line", qty: "0.123456", unitPrice: "9.876543", allocations: [{ prItemId: "original-request", qty: "0.123456" }] });
  expect(result.meta.limit).toBe(25);
});

test("all Purchase reference keys retain their canonical source while invalid or unauthorized requests never query", async () => {
  for (const reference of purchaseReferenceKeys) {
    const f = fixture();
    const result = await f.service.read({ reference,...(["wovPositions","wovDispatches","wovRejectedReturns","vendorCustodians","wovCycleItems"].includes(reference)?{parentId:"selected-assignment-item"}:{}) }, actor);
    expect(result.reference).toBe(reference);
    expect(f.queries[0]!.sql.includes(purchaseReferenceSources(env)[reference].sql)).toBe(true);
  }
  const f = fixture();
  await rejects(f.service.read({ reference: "items" }, { ...actor, permissions: [] }), /FORBIDDEN/u);
  for (const input of [{ reference: "__proto__" }, { reference: "items", search: "x".repeat(201) }, { reference: "items", offset: -1 }, { reference: "items", limit: 101 }, { reference: "items", extra: true }]) await rejects(f.service.read(input, actor));
  await rejects(f.service.read({ reference: "items", parentId: "unrelated" }, actor));
  await rejects(f.service.read({ reference: "items", disposition: "ACCEPTED" }, actor));
  expect(f.queries.length).toBe(0);
});

test("Purchase child references bind exact parent before text filtering and pagination", async () => {
  const f = fixture();
  await f.service.read({ reference: "orderItems", parentId: "selected-po", search: "line", offset: 2, limit: 10 }, actor);
  expect(f.queries[0]!.sql.includes("WHERE reference_rows.`poId`=? AND (")).toBe(true);
  expect(f.queries[0]!.params).toEqual(["selected-po", "%line%", "%line%", "%line%", 10, 2]);
  expect(resultTotalQuery(f.queries[0]!.sql)).toBe(true);
});

test("Purchase return-source search includes only GR and same-GR handover lineage before exact disposition paging", async () => {
  const f = fixture();
  await f.service.read({ reference: "returnSources", parentId: "selected-gr-line", disposition: "REJECTED" }, actor);
  expect(f.queries[0]!.sql.includes("pur_handover_items")).toBe(true);
  expect(f.queries[0]!.sql.includes("h.gr_item_id grItemId,i.destination_balance_id balanceId")).toBe(true);
  expect(f.queries[0]!.sql.includes("WHERE reference_rows.disposition=? AND reference_rows.`grItemId`=?")).toBe(true);
  expect(f.queries[0]!.params).toEqual(["REJECTED", "selected-gr-line", 25, 0]);
  expect(resultTotalQuery(f.queries[0]!.sql)).toBe(true);
});

const resultTotalQuery=(sql:string)=>sql.includes("COUNT(*) OVER() referenceTotal")&&sql.includes("reference_meta LEFT JOIN reference_page ON TRUE");
test("Purchase reference empty later page retains filtered total from one snapshot and strips metadata fields",async()=>{
 const f=fixture(true),page=await f.service.read({reference:"items",offset:99,limit:1},actor);
 expect(page.rows).toEqual([]);expect(page.meta).toEqual({offset:99,limit:1,total:27,hasMoreRows:false});expect(f.queries.length).toBe(1);
 const normal=await fixture().service.read({reference:"items"},actor);expect(Object.hasOwn(normal.rows[0]!,"referenceTotal")).toBe(false);expect(Object.hasOwn(normal.rows[0]!,"total")).toBe(false);
});
