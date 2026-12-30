import { afterEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PurchaseReportsContent } from "@/modules/purchase/components/purchase-reports-content";
import { PurchaseReportsShell } from "@/modules/purchase/components/purchase-reports-shell";
import { formatDecimalQuantity } from "@/shared/format/quantity";

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; mock.restore(); });

test("Purchase reports reject invalid calendar days, repeated filters and excessive periods before transport", async () => {
  let calls = 0;
  global.fetch = mock(async () => { calls++; return Response.json({ success: true }); });
  for (const params of [
    { from: "2026-02-31", to: "2026-03-04" },
    { from: "2026-11-29", to: "2026-11-01" },
    { from: "2025-01-01", to: "2026-11-29" },
    { from: ["2026-11-01", "2026-11-02"], to: "2026-11-29" },
    { from: "2026-11-01", to: "2026-11-29", report: ["orders", "workload"] },
    { from: "2026-11-01", to: "2026-11-29", report: "unsupported" },
    { from: "2026-11-01", to: "2026-11-29", offset: "-1" },
    { from: "2026-11-01", to: "2026-11-29", report: "orders", sortBy: "employee" },
    { from: "2026-11-01", to: "2026-11-29", search: ["one", "two"] },
  ]) {
    const html = renderToStaticMarkup(await PurchaseReportsContent({ cookie: "synthetic-report-session", params }));
    expect(html).toContain("Periksa");
    expect(html.includes("0 baris")).toBe(false);
  }
  expect(calls).toBe(0);
});

test("Purchase report forwards applied search and server sort, with a fresh form key across navigation",async()=>{
 let url:URL|undefined;
 global.fetch=mock(async input=>{url=new URL(String(input));return Response.json({success:true,data:{report:"vendors",rows:[],pagination:{offset:25,limit:25,total:26,hasMore:false}}});});
 const params={report:"vendors",from:"2026-11-01",to:"2026-11-29",search:"Vendor %_=",sortBy:"reworkCycles",sortDirection:"desc",offset:"25"};
 const element=await PurchaseReportsContent({cookie:"synthetic-report-session",params});
 expect(url!.searchParams.get("search")).toBe(params.search);expect(url!.searchParams.get("sortBy")).toBe("reworkCycles");
 expect(url!.searchParams.get("sortDirection")).toBe("desc");expect(url!.searchParams.get("offset")).toBe("25");
 expect(element.props.filters).toEqual({search:params.search,sortBy:"reworkCycles",sortDirection:"desc"});
 expect(element.key).toContain("vendors:2026-11-01:2026-11-29:Vendor %_=:reworkCycles:desc");
});

test("Purchase reports keep authentication denials distinct from an empty workload", async () => {
  for (const [status, path] of [[401, "/login"], [403, "/forbidden"]] as const) {
    global.fetch = mock(async () => Response.json({ success: false }, { status }));
    let redirect: { digest?: string } | undefined;
    try { await PurchaseReportsContent({ cookie: "synthetic-report-session", params: { from: "2026-11-01", to: "2026-11-29" } }); }
    catch (error) { redirect = error as { digest?: string }; }
    expect(redirect?.digest).toContain(`;${path};`);
  }
});

test("Purchase report transport retains the legitimate cookie, no-store, leap-day period and exact approved/proposed values", async () => {
  let url: URL | undefined, request: RequestInit | undefined;
  global.fetch = mock(async (input, options) => {
    url = new URL(String(input)); request = options;
    return Response.json({ success: true, data: { report: "orders", rows: [{ id: "IDR:pcs", currency: "IDR", amount: "999999999999.123456789012", approvedAmount: "7.500005500001" }], pagination: { offset: 25, limit: 25, total: 26, hasMore: false } } });
  });
  const element = await PurchaseReportsContent({ cookie: "synthetic-report-session", params: { report: "orders", from: "2024-02-29", to: "2024-02-29", offset: "25" } });
  expect(url!.pathname).toBe("/api/purchase/reports");
  expect(Object.fromEntries(url!.searchParams)).toEqual({ report: "orders", from: "2024-02-28T17:00:00.000Z", to: "2024-02-29T17:00:00.000Z", offset: "25", limit: "25" });
  expect(request?.headers).toEqual({ cookie: "synthetic-report-session" });
  expect(request?.cache).toBe("no-store");
  expect(element.type).toBe(PurchaseReportsShell);
  expect(element.props.result.rows[0].approvedAmount).toBe("7.500005500001");
  expect(formatDecimalQuantity(element.props.result.rows[0].amount)).toBe("999.999.999.999,123456789012");
  expect(formatDecimalQuantity("-0.000000000001")).toBe("-0,000000000001");
});

test("Purchase report failures provide recovery without technical leakage or invented zero values", async () => {
  for (const response of [
    async () => Response.json({ success: false, errorCode: "ER_CONNECTION_REFUSED" }, { status: 503 }),
    async () => { throw new Error("synthetic report transport unavailable"); },
    async () => new Response("not-json", { status: 502 }),
  ]) {
    global.fetch = mock(response);
    const html = renderToStaticMarkup(await PurchaseReportsContent({ cookie: "synthetic-report-session", params: { from: "2026-11-01", to: "2026-11-29" } }));
    expect(html).toContain("Laporan belum dapat dimuat");
    expect(html).toContain("Muat ulang");
    expect(html.includes("0 baris")).toBe(false);
    expect(html.includes("ER_CONNECTION_REFUSED")).toBe(false);
    expect(html.includes("synthetic report transport")).toBe(false);
  }
});
