import { expect, test } from "bun:test";
import { createApiFetchHandler } from "@/app";
import type { AuthService } from "@/services/auth/auth.service";

test("native login bootstrap reaches credential verification without an existing user session", async () => {
  let loginCalls = 0;
  const handler = createApiFetchHandler({ authService: {
    getCurrentSession: async () => { throw new Error("Login bootstrap cannot require a user session"); },
    loginNative: async (request: Request) => {
      loginCalls++;
      expect(request.headers.get("authorization")).toBe("Bearer synthetic-attestation");
      return {
        user: { employeeId: "SYN-BOOTSTRAP", fullName: "Synthetic", divisionName: "Synthetic" },
        legacyToken: "session:SYN-BOOTSTRAP",
        cookies: ["sm_session=v1.synthetic.signature; Path=/; HttpOnly", "sm_refresh=synthetic-refresh; Path=/; HttpOnly"],
      };
    },
    refreshNative: async () => { throw new Error("Unused"); },
  } as unknown as AuthService });
  const response = await handler(new Request("http://api.test/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer synthetic-attestation", "x-sm-device-id": "synthetic-device" },
    body: JSON.stringify({ employeeId: "SYN-BOOTSTRAP", password: "synthetic-password", deviceId: "synthetic-device", force: false }),
  }));
  expect(response.status).toBe(200);
  expect(loginCalls).toBe(1);
  expect(await response.json()).toMatchObject({ data: { token: "v1.synthetic.signature", legacyToken: "session:SYN-BOOTSTRAP" } });
});

test("canonical routes reject an anonymous actor without constructing domain dependencies", async () => {
  const handler = createApiFetchHandler({ authService: { getCurrentSession: async () => null } as unknown as AuthService });
  for (const [path, method] of [["/api/inventory", "GET"], ["/api/inventory/commands", "POST"], ["/api/purchase", "GET"],
    ["/api/purchase/commands", "POST"], ["/api/approval/status", "GET"], ["/api/approval/runs/start", "POST"], ["/sm/wo", "GET"], ["/sm/pr", "POST"]]) {
    const response = await handler(new Request(`http://api.test${path}`, { method }));
    expect(response.status).toBe(401);
    expect(response.headers.get("x-request-id")).toBeTruthy();
  }
});
