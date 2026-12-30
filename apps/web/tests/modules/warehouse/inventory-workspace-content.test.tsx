import { afterEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { InventoryWorkspace } from "@smsystem/contracts/inventory";
import { permissionCodes } from "@smsystem/permissions";
import { InventoryWorkspaceContent } from "@/modules/warehouse/components/inventory-workspace-content";
import { InventoryWorkspaceShell } from "@/modules/warehouse/components/inventory-workspace-shell";

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; mock.restore(); });
const workspace: InventoryWorkspace = { rows: [], summary: {}, asOf: "2026-11-28T03:00:00Z", pagination: { offset: 25, limit: 25, total: 27, hasMore: false },
  references: { items: [], positions: [], requestItems: [], loans: [], units: [], parties: [], locations: [], reservations: [], movements: [], counts: [], physicalItems: [] } };

test("Own Warehouse workspace requests one server page with explicit own scope and forwards current permissions", async () => {
  let requested = "";
  let init: RequestInit | undefined;
  global.fetch = mock(async (input, options) => { requested = String(input); init = options; return Response.json({ success: true, data: workspace }); });
  const permissions = [permissionCodes.warehouseRequest];
  const element = await InventoryWorkspaceContent({ cookie: "synthetic-session", permissions, own: true, section: "requests", params: { offset: "25" } });
  const url = new URL(requested);
  expect(url.pathname).toBe("/api/inventory/requests");
  expect(Object.fromEntries(url.searchParams)).toEqual({ offset: "25", limit: "25", scope: "own" });
  expect(init?.headers).toEqual({ cookie: "synthetic-session" });
  expect(init?.cache).toBe("no-store");
  expect(element.type).toBe(InventoryWorkspaceShell);
  expect(element.props.workspace.pagination.total).toBe(27);
  expect(element.props.permissions).toEqual(permissions);
  expect(element.props.own).toBe(true);
});

test("Warehouse console and requester destinations are guarded before any fetch", async () => {
  let calls = 0;
  global.fetch = mock(async () => { calls++; return Response.json({ success: true, data: workspace }); });
  for (const input of [
    { permissions: [permissionCodes.warehouseRequest], section: "balances" },
    { permissions: [permissionCodes.warehouseView], own: true, section: "requests" },
    { permissions: [permissionCodes.warehouseRequest], own: true, section: "balances" },
    { permissions: [permissionCodes.warehouseRequest], own: true, section: "reports" },
  ]) {
    let digest: string | undefined;
    try { await InventoryWorkspaceContent({ cookie: "synthetic-session", ...input }); }
    catch (error) { digest = (error as { digest?: string }).digest; }
    expect(digest).toContain(";/forbidden;");
  }
  expect(calls).toBe(0);
});

test("Warehouse retains the old storage deep link by redirecting to the canonical movement destination", async () => {
  let calls = 0;
  global.fetch = mock(async () => { calls++; return Response.json({ success: true, data: workspace }); });
  let digest: string | undefined;
  try { await InventoryWorkspaceContent({ cookie: "synthetic-session", permissions: [permissionCodes.warehouseView], section: "storage" }); }
  catch (error) { digest = (error as { digest?: string }).digest; }
  expect(digest).toContain(";/warehouse?engine=movements;");
  expect(calls).toBe(0);
});

test("Warehouse transport failure stays visible and retains the current field workspace for recovery", async () => {
  global.fetch = mock(async () => { throw new Error("synthetic network unavailable"); });
  const element = await InventoryWorkspaceContent({ cookie: "synthetic-session", permissions: [permissionCodes.warehouseRequest], section: "loans", own: true });
  const html = renderToStaticMarkup(element);
  expect(html).toContain("Data warehouse belum bisa dimuat");
  expect(html).toContain("Layanan inventory belum dapat dihubungi");
  expect(html).toContain('href="/warehouse/requests?engine=loans"');
  expect(html.includes("0 baris")).toBe(false);
});

test("Warehouse redirects session expiry and permission denial instead of rendering an empty grid", async () => {
  for (const [status, destination] of [[401, "/login"], [403, "/forbidden"]] as const) {
    global.fetch = mock(async () => Response.json({ success: false, message: "Denied" }, { status }));
    let digest: string | undefined;
    try { await InventoryWorkspaceContent({ cookie: "synthetic-session", permissions: [permissionCodes.warehouseView], section: "requests" }); }
    catch (error) { digest = (error as { digest?: string }).digest; }
    expect(digest).toContain(`;${destination};`);
  }
});
