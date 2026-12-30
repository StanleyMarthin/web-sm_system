import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { permissionCodes } from "@smsystem/permissions";
import { gridQueryStateSchema } from "@smsystem/contracts/grid";

mock.module("next/headers", () => ({ headers: async () => new Headers({ cookie: "fixture=units" }) }));
mock.module("next/navigation", () => ({
  redirect: (href: string) => { throw new Error(`redirect:${href}`); },
  useRouter: () => ({}), usePathname: () => "/units", useSearchParams: () => new URLSearchParams(),
}));

const { UnitSurfacePage } = await import("@/modules/units/components/unit-surface-page");
const { UnitAllUnitsShell } = await import("@/modules/units/components/unit-all-units-shell");
const { UnitScopeFilter } = await import("@/modules/units/components/unit-scope-filter");
const { UnitTabContent } = await import("@/modules/units/components/unit-tab-content");
const { CountdownBoardShell } = await import("@/modules/countdown/components/countdown-board-shell");
const { default: UnitsPage } = await import("@/app/(app)/units/page");
const { default: UnitCatalogNewPage } = await import("@/app/(app)/units/[unitId]/catalog/new/page");
const { UnitCatalogCreatePage } = await import("@/modules/units/components/unit-catalog-create-page");
const { default: UnitDetailPage } = await import("@/app/(app)/units/[unitId]/page");
const originalFetch = globalThis.fetch;
let grants: string[];
let requests: URL[];
let boardStatus: number;
let boardRows: unknown[];
const meta = { page: 2, limit: 10, total: 11, totalPages: 2, hasNext: false, hasPrev: true };

const fixtureUnit = {
  unitId: "B", unitName: "Mercedes Test", plateNumber: null, policeNumber: null, customerName: "Pemilik Test", vehicleYear: null, engineNumber: null, vehicleColor: null, hasBpkb: null, hasStnk: null, stnkTaxDueDate: null, bpkbTaxDueDate: null, restorationType: null, isMargin: false, incomingDate: null, targetTdAwal: null, targetTdCoo: null, targetDelivery: null, deliveredAt: null, kpId: null, kdId: null, kpName: "", kdName: null, advisorName: "", targetDeliveryDate: null, etaDate: null, riskLevel: "GREEN", progressPercent: 0, remainingHours: 0, woOpenCount: 0, prOpenCount: 0, qcIssueOpenCount: 0, issueOpenCount: 0, status: "PLAN",
};

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}

beforeEach(() => {
  grants = [permissionCodes.viewUnits, permissionCodes.unitDetailView, permissionCodes.unitCatalogView, permissionCodes.viewCountdown];
  requests = [];
  boardStatus = 200;
  boardRows = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.pathname === "/api/auth/me") return Response.json({ success: true, message: "fixture", data: { user: {
      employeeId: "TEST", fullName: "Unit test", email: null, roleId: 1, roleName: "KD", divisionId: 7, divisionName: "Test", grade: null, permissions: grants,
      scope: { canViewAllUnits: false, canViewAssignedUnits: true, divisionIds: [7], managedDivisionIds: [], unitIds: ["A", "B"] },
    } } });
    if (url.pathname === "/api/units/B") return Response.json({ success: true, message: "fixture", data: { unit: boardRows[0] } });
    if (url.pathname === "/api/units/B/workspace") return Response.json({ success: true, message: "fixture", data: {
      unitId: "B",
      countdownSummary: { total: 0, plan: 0, planWithActual: 0, planWithoutActual: 0, proses: 0, qcReady: 0, done: 0, withActual: 0, rawActualHours: 0, targetHours: 0, targetKnownCount: 0, remainingHours: 0, overrunHours: 0, progressPercent: 0, completionRate: 0 },
      woSummary: { submitted: 0, approved: 0, rejected: 0, open: 0 },
      issueSummary: { open: 0, resolved: 0, highSeverityOpen: 0 },
      deliveryRisk: { level: "GREEN", reason: "fixture" },
    } });
    if (url.pathname === "/api/units" || url.pathname === "/api/countdown") {
      if (boardStatus !== 200) return Response.json({ success: false }, { status: boardStatus });
      return Response.json({ success: true, message: "fixture", data: boardRows, meta, query: gridQueryStateSchema.parse({}), references: { units: [{ value: "A", label: "Unit A" }, { value: "B", label: "Unit B" }], divisions: [], panels: [], jobTypes: [] } });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; });

describe("unit submenu loaders", () => {
  test("old diagram bookmarks redirect to Parts and preserve the unit without fetching diagram data", async () => {
    for (const unitId of [undefined, "MB 500/A"]) {
      const page = UnitsPage({ searchParams: Promise.resolve({ tab: "parts-panels", unitId }) });
      await expect(page.type(page.props)).rejects.toThrow(`redirect:${unitId ? "/units/MB%20500%2FA" : "/units"}?tab=master-panel`);
    }
    const detail = UnitDetailPage({ params: Promise.resolve({ unitId: "MB 500/A" }), searchParams: Promise.resolve({ tab: "parts-panels" }) });
    await expect(detail.type(detail.props)).rejects.toThrow("redirect:/units/MB%20500%2FA?tab=master-panel");
    expect(requests).toHaveLength(0);
  });
  function expectDistinctSiblingKeys(tree: ReactElement) {
    const siblings = (tree.props as { children: ReactNode }).children;
    const keys = (Array.isArray(siblings) ? siblings : [siblings])
      .filter(isValidElement).map(node => node.key).filter(key => key !== null);
    expect(keys.length).toBeGreaterThanOrEqual(2);
    expect(new Set(keys).size).toBe(keys.length);
  }

  for (const tab of ["catalog", "master-panel", "countdown"] as const) {
    for (const unitId of [undefined, "B"]) test(`${tab} ${unitId ?? "all units"} filter never shares its sibling's reconciliation key`, async () => {
      expectDistinctSiblingKeys(await UnitSurfacePage({ tab, unitId, searchParams: {} }));
    });
  }

  test("Data Unit and unit summary keep filter and content identities separate", async () => {
    const board = UnitsPage({ searchParams: Promise.resolve({}) });
    expectDistinctSiblingKeys(await board.type(board.props));
    boardRows = [fixtureUnit];
    const detail = UnitDetailPage({ params: Promise.resolve({ unitId: "B" }) });
    expectDistinctSiblingKeys(await detail.type(detail.props));
  });

  test("scoped headers, filters and catalog reuse the discovered human unit name", async () => {
    boardRows = [fixtureUnit];
    const tree = await UnitSurfacePage({ tab: "catalog", unitId: "B", searchParams: {} });
    const children = elements(tree);
    expect(requests[1].searchParams.get("search")).toBe("B");
    expect(children.find(node => node.type === UnitScopeFilter)?.props.unitName).toBe("Mercedes Test");
    expect(children.find(node => node.type === UnitTabContent)?.props.unitName).toBe("Mercedes Test");
    expect(children.find(node => node.type === "h1")?.props.children).toContain("Mercedes Test");
  });
  for (const tab of ["catalog", "master-panel"] as const) test(`${tab} discovers a bounded unit page without eagerly loading other tabs`, async () => {
    const tree = await UnitSurfacePage({ tab, searchParams: { page: "2", search: "vehicle", filter: "unitId:eq:STALE" } });
    expect(requests.map(url => url.pathname)).toEqual(["/api/auth/me", "/api/units"]);
    expect(requests[1].searchParams.get("limit")).toBe("10");
    expect(requests[1].searchParams.get("page")).toBe("2");
    expect(requests[1].searchParams.get("search")).toBe("vehicle");
    expect(requests[1].searchParams.has("filter")).toBe(false);
    const children = elements(tree);
    expect(children.find(node => node.type === UnitAllUnitsShell)?.props.tab).toBe(tab);
    expect(children.find(node => node.type === UnitScopeFilter)?.props.unitId).toBeUndefined();
  });

  test("scoped catalog opens with catalog-only access and does not call restricted discovery/detail APIs", async () => {
    grants = [permissionCodes.unitCatalogSurvey];
    const tree = await UnitSurfacePage({ tab: "catalog", unitId: "B", searchParams: {} });
    expect(requests.map(url => url.pathname)).toEqual(["/api/auth/me"]);
    expect(elements(tree).find(node => node.type === UnitTabContent)?.props.unitId).toBe("B");
    expect(elements(tree).find(node => node.type === UnitScopeFilter)?.props.canDiscoverUnits).toBe(false);
  });

  test("catalog creator opens the create form without restricted unit-detail permission", async () => {
    grants = [permissionCodes.unitCatalogCreate];
    const page = UnitCatalogNewPage({ params: Promise.resolve({ unitId: "B" }) });
    const tree = await page.type(page.props);
    expect(requests.map(url => url.pathname)).toEqual(["/api/auth/me"]);
    expect(tree.type).toBe(UnitCatalogCreatePage);
    expect(tree.props.unitId).toBe("B");
  });

  test("catalog-only global discovery states its restriction without fetching denied resources", async () => {
    grants = [permissionCodes.unitCatalogView];
    const tree = await UnitSurfacePage({ tab: "catalog", searchParams: {} });
    expect(requests.map(url => url.pathname)).toEqual(["/api/auth/me"]);
    expect(elements(tree).find(node => node.props.title === "Daftar unit memerlukan izin Data Unit")).toBeDefined();
  });

  test("countdown uses its own all-unit endpoint and path scope, never workspace or BOM", async () => {
    const searchParams = { filter: ["unitId:eq:OLD", "status:eq:PLAN"] };
    const scoped = await UnitSurfacePage({ tab: "countdown", unitId: "B", searchParams });
    expect(requests.map(url => url.pathname)).toEqual(["/api/auth/me", "/api/countdown"]);
    expect(requests[1].searchParams.getAll("filter")).toEqual(["unitId:eq:B", "status:eq:PLAN"]);
    expect(elements(scoped).find(node => node.type === CountdownBoardShell)?.props.references).toMatchObject({ units: [{ value: "A" }, { value: "B" }] });
    await UnitSurfacePage({ tab: "countdown", searchParams });
    expect(requests.at(-1)?.searchParams.getAll("filter")).toEqual(["status:eq:PLAN"]);
  });

  test("unauthorized countdown and expired sessions keep their gates", async () => {
    grants = [permissionCodes.viewUnits];
    await expect(UnitSurfacePage({ tab: "countdown", searchParams: {} })).rejects.toThrow("redirect:/forbidden");
    expect(requests).toHaveLength(1);
    grants.push(permissionCodes.viewCountdown);
    boardStatus = 401;
    await expect(UnitSurfacePage({ tab: "countdown", searchParams: {} })).rejects.toThrow("redirect:/login");
  });
});
