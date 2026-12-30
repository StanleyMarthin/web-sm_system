import { expect, test } from "bun:test";
import type { AuthService } from "@/services/auth/auth.service";
import type { PrService } from "@/services/pr/pr.service";
import type { VendorService } from "@/services/vendor/vendor.service";
import type { WebSession } from "@/services/auth/session.service";
import { handlePrCreateRoute, handlePrUpdateRoute, handlePrCancelRoute } from "@/routes/pr/pr.routes";
import { handleVendorCreateRoute, handleVendorUpdateRoute, handleVendorCancelRoute } from "@/routes/vendor/vendor.routes";

const session: WebSession = {
  sessionId: "conflict-test", sessionKey: "session:conflict-test", employeeId: "TEST-MEMBER",
  refreshToken: "test", mobileSessionKey: "test", deviceId: "test", createdAt: "2026-12-05T00:00:00Z",
  user: {
    employeeId: "TEST-MEMBER", fullName: "Test Member", email: null, roleId: 1, roleName: "member",
    divisionId: 1, divisionName: "Test", grade: null,
    permissions: ["PR_CREATE", "PR_ORDER", "VENDOR_CREATE", "VENDOR_UPDATE_STATUS"],
    scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [1], managedDivisionIds: [], unitIds: ["TEST-UNIT"] },
  },
};

for (const kind of ["PR", "WOV"] as const) {
  const root = kind === "PR" ? "/api/pr" : "/api/vendor";
  const input = {
    carId: "TEST-UNIT", operationKey: "test-conflict-operation", businessEventKey: "test-conflict-business",
    items: kind === "PR" ? [{ itemName: "Test part", qty: 1, uom: "PCS" }] : [{ itemName: "Test work", quantity: 1, uom: "PCS" }],
  };
  const auth = { getCurrentSession: async () => session } as unknown as AuthService;
  const failed = async () => { throw new Error("OPERATION_CONFLICT"); };
  const service = { create: failed, update: failed, cancel: failed };
  const create = (request: Request, authority = auth) => kind === "PR"
    ? handlePrCreateRoute(request, authority, service as unknown as PrService)
    : handleVendorCreateRoute(request, authority, service as unknown as VendorService);

  for (const action of ["create", "update", "cancel"] as const) {
    test(`${kind} ${action}: changed retry payload returns a recoverable conflict`, async () => {
      const request = new Request(`http://localhost${root}${action === "create" ? "" : "/TEST-DOC"}${action === "cancel" ? "/cancel" : ""}`, {
        method: action === "create" ? "POST" : action === "update" ? "PUT" : "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "cancel" ? { reason: "Test cancellation" } : input),
      });
      const response = action === "create" ? await create(request) : kind === "PR"
        ? await (action === "update" ? handlePrUpdateRoute : handlePrCancelRoute)(request, "TEST-DOC", auth, service as unknown as PrService)
        : await (action === "update" ? handleVendorUpdateRoute : handleVendorCancelRoute)(request, "TEST-DOC", auth, service as unknown as VendorService);
      const result = await response.json();
      expect(response.status).toBe(409);
      expect(result.success).toBe(false);
      expect(result.errorCode).toBe("OPERATION_CONFLICT");
      expect(result.message).toContain("Muat ulang");
    });
  }

  for (const access of ["missing-session", "missing-permission"] as const) {
    test(`${kind} conflict handling preserves ${access} rejection`, async () => {
      const authority = { getCurrentSession: async () => access === "missing-session" ? null : { ...session, user: { ...session.user, permissions: [] } } } as unknown as AuthService;
      const response = await create(new Request(`http://localhost${root}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }), authority);
      expect(response.status).toBe(access === "missing-session" ? 401 : 403);
    });
  }
}
