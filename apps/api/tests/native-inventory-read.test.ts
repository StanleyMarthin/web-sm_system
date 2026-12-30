import { describe, expect, test } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import { handleNativeCompatibilityRoute, type NativeCompatibilityServices } from "@/routes/native/native.routes";
import type { AuthService } from "@/services/auth/auth.service";
import type { WebSession } from "@/services/auth/session.service";

function fixture(permissions: string[] = [permissionCodes.warehouseView], authenticated = true) {
  const actor = { employeeId: "SYNTHETIC-NATIVE", permissions, divisionId: null,
    scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } };
  const session = { user: actor } as unknown as WebSession;
  const calls: unknown[][] = [];
  const services = { warehouseService: {}, inventoryService: () => ({ read: async (...args: unknown[]) => {
    calls.push(args);
    return { rows: [{ id: "synthetic-request" }], references: {}, pagination: { offset: 0, limit: 100, total: 1, hasMore: false } };
  } }) } as unknown as NativeCompatibilityServices;
  const auth = { getCurrentSession: async () => authenticated ? session : null } as unknown as AuthService;
  return { actor, calls, services, run: (query = "") => handleNativeCompatibilityRoute(new Request(
    `http://api.test/sm/warehouse/canonical-workspace${query}`), auth, services) };
}

describe("native canonical Warehouse workspace", () => {
  test("reuses canonical scoped reads with validated pagination and no shared caching", async () => {
    const f = fixture();
    const response = await f.run("?section=balances&offset=200&limit=50");
    expect(response?.status).toBe(200);
    expect(response?.headers.get("Cache-Control")).toBe("private, no-store");
    expect(f.calls).toEqual([["balances", f.actor, false, { offset: 200, limit: 50 }]]);
    expect((await response!.json()).data.rows).toEqual([{ id: "synthetic-request" }]);
  });

  test.each([permissionCodes.warehouseRequest, permissionCodes.warehouseRequestViewOwn])(
    "forces own references for %s despite an all-units scope", async permission => {
      const f = fixture([permission]);
      expect((await f.run("?section=references&scope=all"))?.status).toBe(200);
      expect(f.calls).toEqual([["references", f.actor, true, { offset: 0, limit: 100 }]]);
      expect(f.actor.scope.canViewAllUnits).toBe(true);
    },
  );

  test("honors a console user's explicit own scope", async () => {
    const f = fixture([permissionCodes.inventoryView]);
    expect((await f.run("?section=loans&scope=own"))?.status).toBe(200);
    expect(f.calls[0]?.[2]).toBe(true);
  });

  test("does not expose stock positions to a requester", async () => {
    const f = fixture([permissionCodes.warehouseRequest]);
    expect((await f.run("?section=balances"))?.status).toBe(403);
    expect(f.calls).toEqual([]);
  });

  test.each([{ permissions: [] }, { permissions: [permissionCodes.warehouseIssue] }])("does not infer read access from processing authority %j", async entry => {
    const f = fixture(entry.permissions);
    expect((await f.run())?.status).toBe(403);
    expect(f.calls).toEqual([]);
  });

  test.each(["?limit=0", "?limit=1001", "?offset=-1", "?offset=1.5", "?limit=bad", "?section=audit"])(
    "rejects malformed paging/sections before reading %s", async query => {
      const f = fixture();
      expect((await f.run(query))?.status).toBe(400);
      expect(f.calls).toEqual([]);
    },
  );

  test("requires an authenticated actor", async () => {
    const f = fixture([permissionCodes.warehouseView], false);
    expect((await f.run())?.status).toBe(401);
    expect(f.calls).toEqual([]);
  });

  test("retains actor substitution protection", async () => {
    const f = fixture();
    expect((await f.run("?userId=another-employee"))?.status).toBe(403);
    expect(f.calls).toEqual([]);
  });

  test("does not turn an unavailable canonical owner into empty success", async () => {
    const f = fixture();
    delete f.services.inventoryService;
    const response = await f.run();
    expect(response?.status).toBe(409);
    expect(await response!.json()).toMatchObject({ success: false, errorCode: "NATIVE_ACTION_UNAVAILABLE" });
  });
});
