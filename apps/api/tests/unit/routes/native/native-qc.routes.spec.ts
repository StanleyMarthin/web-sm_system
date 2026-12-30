import { describe, expect, it } from "bun:test";
import { handleNativeQcRoute } from "../../../../src/routes/native/native-qc.routes";
import type { AuthService } from "../../../../src/services/auth/auth.service";
import type { WebSession } from "../../../../src/services/auth/session.service";
import type { PurchaseQcService } from "../../../../src/services/purchase/purchase-qc.service";

const actor = { employeeId: "EMP-1", permissions: ["QC_VIEW", "QC_SUBMIT"], scope: { canViewAllUnits: false, divisionIds: [1], unitIds: [] } };
const auth = (user: typeof actor | null = actor) => ({ getCurrentSession: async () => user ? { user } as unknown as WebSession : null }) as unknown as AuthService;
const env = { SM_LOGIN_BASE_URL: "http://login.internal:8000", SM_QC_BASE_URL: "http://qc.internal:8088", SM_LOGIN_INTERNAL_TOKEN: "synthetic-internal" };
const request = (path: string, body?: unknown, headers = {}) => new Request(`http://api.test${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });

describe("native QC authenticated ownership", () => {
  it("denies no session and missing QC grants before upstream or business calls", async () => {
    for (const user of [null, { ...actor, permissions: [] }]) {
      let calls = 0;
      const response = await handleNativeQcRoute(request("/sm/qc?userId=EMP-1", { coreId: "C", userId: "EMP-1" }), auth(user), undefined, async () => { calls++; return Response.json({}); }, env);
      expect(response.status).toBe(user ? 403 : 401);
      expect(calls).toBe(0);
    }
  });
  it("overwrites forged body/query actors and never forwards untrusted headers", async () => {
    const calls: Request[] = [];
    const response = await handleNativeQcRoute(request("/sm/qc?userId=EMP-2", { coreId: "C", action: "lolos", userId: "EMP-2" }, { authorization: "forged", cookie: "private", "x-sm-actor-id": "EMP-2", "x-sm-internal-token": "forged" }), auth(), undefined, async req => { calls.push(req); return Response.json({ success: true }); }, env);
    expect(response.status).toBe(200);
    expect(new URL(calls[0]!.url).searchParams.get("userId")).toBe("EMP-1");
    expect((await calls[0]!.json()).userId).toBe("EMP-1");
    expect(calls[0]!.headers.get("x-sm-actor-id")).toBe("EMP-1");
    expect(calls[0]!.headers.get("x-sm-internal-token")).toBe("synthetic-internal");
    expect(calls[0]!.headers.has("cookie")).toBe(false);
    expect(calls[0]!.headers.has("authorization")).toBe(false);
  });
  it("keeps an upstream rejection visible and makes one atomic CORE call", async () => {
    let calls = 0;
    const response = await handleNativeQcRoute(request("/sm/qc", { coreId: "OLD", action: "lolos" }), auth(), undefined, async () => { calls++; return Response.json({ errorCode: "QC_WOV_CANONICAL_REQUIRED" }, { status: 409 }); }, env);
    expect(response.status).toBe(409); expect(calls).toBe(1);
    expect((await response.json()).errorCode).toBe("QC_WOV_CANONICAL_REQUIRED");
  });
  it("fails closed without the existing shared internal key", async () => {
    const response = await handleNativeQcRoute(request("/sm/qc/history"), auth(), undefined, async () => { throw new Error("must not call"); }, { ...env, SM_LOGIN_INTERNAL_TOKEN: undefined });
    expect(response.status).toBe(503);
  });
  it("dispatches typed GR/WOV to the existing Purchase owner without requiring Purchase access", async () => {
    const calls: unknown[] = [];
    const service = { inspect: async (...args: unknown[]) => { calls.push(args); return { id: "I", status: "INSPECTED" }; } } as unknown as PurchaseQcService;
    for (const subjectType of ["GR", "WOV"]) {
      const body = { subjectType, subjectId: "I", acceptedQty: "0.5", rejectedQty: "0", notes: null, operationKey: "mobile-key", businessEventKey: "mobile-event" };
      const response = await handleNativeQcRoute(request("/sm/qc/purchase/inspect", body), auth(), service, undefined, env);
      expect(response.status).toBe(200);
    }
    expect(calls.length).toBe(2);
    expect((calls[0] as unknown[])[0]).toBe(actor);
  });
  it("rejects legacy/core identities and commercial commands on the typed inspection path", async () => {
    const service = { inspect: async () => { throw new Error("must not call"); } } as unknown as PurchaseQcService;
    for (const body of [{ subjectType: "CORE", subjectId: "OLD" }, { type: "order.release", subjectId: "PO" }]) {
      const response = await handleNativeQcRoute(request("/sm/qc/purchase/inspect", body), auth(), service, undefined, env);
      expect(response.status).toBe(400);
    }
  });
});
