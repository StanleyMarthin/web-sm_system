import { afterEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { InventoryReportsContent } from "@/modules/warehouse/components/inventory-reports-content";
import { InventoryReportsShell } from "@/modules/warehouse/components/inventory-reports-shell";
import type { InventoryReportResult } from "@smsystem/contracts/inventory-reports";

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; mock.restore(); });
const result: InventoryReportResult = { report: "material", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z",
  timeBasis: "posted", rows: [{ id: "synthetic-line", consumedQuantity: "999999999999.123456", reversedQuantity: "0.000001", netQuantity: "999999999999.123455" }],
  pagination: { offset: 25, limit: 25, total: 77, hasMore: true }, summary: {}, asOf: "2026-11-28T03:00:00Z" };

test("Warehouse report translates inclusive local dates into a bounded API period and keeps exact quantity strings", async () => {
  let requested = "";
  let init: RequestInit | undefined;
  global.fetch = mock(async (input, options) => {
    requested = String(input); init = options;
    return Response.json({ success: true, data: result });
  });
  const element = await InventoryReportsContent({ cookie: "synthetic-session", params: {
    report: "material", from: "2026-11-01", to: "2026-11-28", timeBasis: "posted", offset: "25",search:"Filter %_",sortBy:"netQuantity",sortDirection:"desc",
  } });
  const url = new URL(requested);
  expect(url.pathname).toBe("/api/inventory/reports");
  expect(Object.fromEntries(url.searchParams)).toEqual({ report: "material", from: "2026-10-31T17:00:00.000Z",
    to: "2026-11-28T17:00:00.000Z", timeBasis: "posted", offset: "25", limit: "25",search:"Filter %_",sortBy:"netQuantity",sortDirection:"desc" });
  expect(init?.headers).toEqual({ cookie: "synthetic-session" });
  expect(init?.cache).toBe("no-store");
  expect(element.type).toBe(InventoryReportsShell);
  expect(element.key).toBe("material:2026-11-01:2026-11-28:posted:Filter %_:netQuantity:desc");
  expect(element.props.filters.search).toBe("Filter %_");
  expect(Object.keys(element.props.filters).sort()).toEqual(["search","sortBy","sortDirection"]);
  expect(element.props.result.rows[0].netQuantity).toBe("999999999999.123455");
});

test("deadstock and quantity turnover share the existing report route without financial fields",async()=>{
 for(const report of ["deadstock","turnover"] as const){
  let requested="";global.fetch=mock(async input=>{requested=String(input);return Response.json({success:true,data:{...result,report,timeBasis:"occurred",rows:[{id:"sku",quantity:"10.000001",turnoverRatio:"0.500000"}]}});});
  const element=await InventoryReportsContent({cookie:"synthetic-session",params:{report,from:"2026-11-01",to:"2026-11-30"}});
  expect(new URL(requested).searchParams.get("report")).toBe(report);
  expect(new URL(requested).searchParams.has("search")).toBe(false);
  expect(new URL(requested).searchParams.has("sortBy")).toBe(false);
  expect(element.type).toBe(InventoryReportsShell);
  expect(Object.keys(element.props.result.rows[0]).some(key=>/price|cost|amount/iu.test(key))).toBe(false);
 }
});

test("Warehouse report rejects malformed, reversed and excessive periods before calling the API", async () => {
  let calls = 0;
  global.fetch = mock(async () => { calls++; return Response.json({ success: true, data: result }); });
  for (const params of [
    { from: "not-a-date", to: "2026-11-28" },
    { from: "2026-11-28", to: "2026-11-01" },
    { from: "2025-01-01", to: "2026-11-28" },
    { from: "2026-11-01", to: "2026-11-28", report: "unsupported" },
    { from: "2026-11-01", to: "2026-11-28", offset: "-1" },
  ]) {
    const html = renderToStaticMarkup(await InventoryReportsContent({ cookie: "synthetic-session", params }));
    expect(html).toContain("Periksa periode laporan");
    expect(html).toContain("Buka periode bulan ini");
  }
  expect(calls).toBe(0);
});

test("Warehouse report does not silently normalize impossible calendar dates", async () => {
  let calls = 0;
  global.fetch = mock(async () => { calls++; return Response.json({ success: true, data: result }); });
  const element = await InventoryReportsContent({ cookie: "synthetic-session", params: { from: "2026-02-31", to: "2026-03-04" } });
  expect(element.props.title).toBe("Periksa periode laporan");
  expect(calls).toBe(0);
});

test("Warehouse report preserves authentication and permission denials as redirects", async () => {
  for (const [status, destination] of [[401, "/login"], [403, "/forbidden"]] as const) {
    global.fetch = mock(async () => Response.json({ success: false, errorCode: "DENIED" }, { status }));
    let redirect: { digest?: string } | undefined;
    try { await InventoryReportsContent({ cookie: "synthetic-session", params: { from: "2026-11-01", to: "2026-11-28" } }); }
    catch (error) { redirect = error as { digest?: string }; }
    expect(redirect?.digest).toContain(`;${destination};`);
  }
});

test("Warehouse report errors explain recovery without pretending there are zero report rows", async () => {
  for (const response of [
    async () => Response.json({ success: false, errorCode: "ER_CONNECTION_REFUSED" }, { status: 503 }),
    async () => { throw new Error("synthetic transport unavailable"); },
    async () => new Response("not-json", { status: 502 }),
  ]) {
    global.fetch = mock(response);
    const html = renderToStaticMarkup(await InventoryReportsContent({ cookie: "synthetic-session", params: { from: "2026-11-01", to: "2026-11-28" } }));
    expect(html).toContain("Laporan belum dapat dimuat");
    expect(html).toContain("Muat ulang");
    expect(html.includes("0 baris")).toBe(false);
    expect(html.includes("ER_CONNECTION_REFUSED")).toBe(false);
    expect(html.includes("synthetic transport")).toBe(false);
  }
});
