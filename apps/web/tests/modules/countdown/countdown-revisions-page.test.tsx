import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import { gridQueryStateSchema } from "@smsystem/contracts/grid";
mock.module("next/headers", () => ({ headers: async () => new Headers({ cookie: "fixture=queue" }) }));
mock.module("next/navigation", () => ({ redirect: (url: string) => { throw Error(`redirect:${url}`); }, useRouter: () => ({}), usePathname: () => "/countdown/revisions", useSearchParams: () => new URLSearchParams() }));
const { default: Page } = await import("@/app/(app)/countdown/revisions/page");
const originalFetch = globalThis.fetch;
let grants: string[];
let requests: URL[];
beforeEach(() => {
  grants = [permissionCodes.viewCountdown, permissionCodes.countdownSubmitApproval]; requests = [];
  globalThis.fetch = (async input => {
    const url = new URL(String(input)); requests.push(url);
    if (url.pathname === "/api/auth/me") return Response.json({ success: true, message: "fixture", data: { user: {
      employeeId: "FIXTURE", fullName: "Pengujian", email: null, roleId: 1, roleName: "renamed-reviewer", divisionId: 7, divisionName: "Test", grade: null, permissions: grants,
      scope: { canViewAllUnits: false, canViewAssignedUnits: true, divisionIds: [7], managedDivisionIds: [], unitIds: ["UNIT"] },
    } } });
    return Response.json({ success: true, message: "fixture", data: [], query: gridQueryStateSchema.parse({}), references: { units: [], divisions: [], panels: [], jobTypes: [] }, meta: { page: 1, limit: 25, total: 0, totalPages: 1, hasNext: false, hasPrev: false } });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; });
test("queue binds exact stage, unit and division to server filtering", async () => {
  await Page({ searchParams: Promise.resolve({ stage: "MO_REVIEW", unitId: "UNIT", divisionId: "7", page: "2" }) });
  const query = requests.find(url => url.pathname === "/api/countdown")!;
  expect(query.searchParams.getAll("filter")).toEqual(["extensionRequestStatus:eq:MO_REVIEW", "unitId:eq:UNIT", "divisionId:eq:7"]);
  expect(query.searchParams.get("limit")).toBe("25");
  expect(query.searchParams.get("page")).toBe("2");
});
test("queue defaults unknown stage to pending without broadening scope", async () => {
  await Page({ searchParams: Promise.resolve({ stage: "ALL", filter: "unitId:eq:OTHER" }) });
  expect(requests.at(-1)?.searchParams.getAll("filter")).toEqual(["extensionRequestStatus:eq:REQUESTED"]);
});
test("queue respects database permissions without role names", async () => {
  grants = [permissionCodes.viewCountdown];
  await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/forbidden");
  expect(requests).toHaveLength(1);
});
