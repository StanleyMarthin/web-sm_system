import { expect, test } from "bun:test";
import { handleNativeAuthRoute } from "@/routes/native/native-auth.routes";
import { enforceCsrfProtection } from "@/security/csrf";
import { requireSession } from "@/middleware/auth.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import { SmLoginAdapterError } from "@/services/auth/sm-login.adapter";
import { getLoginAttemptBlock } from "@/services/auth/login-attempts";

test("native login forwards device attestation and returns separate canonical and legacy tokens", async () => {
  let deviceCookie = "";
  let authorization = "";
  let loginBody: unknown;
  const service = { loginNative: async (request: Request, body: unknown) => {
    deviceCookie = request.headers.get("cookie") ?? "";
    authorization = request.headers.get("authorization") ?? "";
    loginBody = body;
    return { user: { employeeId: "SYN-NATIVE", fullName: "Synthetic Native", divisionName: "Synthetic" },
      legacyToken: "session:SYN-NATIVE",
      cookies: ["sm_session=v1.signed.token; Path=/; HttpOnly", "sm_refresh=refresh; Path=/; HttpOnly"] };
  }, refreshNative: async () => { throw new Error("unused"); } } as unknown as AuthService;
  const response = await handleNativeAuthRoute(new Request("http://api.test/auth/login", { method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer temporary-ed25519-token" }, body: JSON.stringify({ employeeId: "SYN-NATIVE", password: "synthetic-password", deviceId: "native-device", fcmToken: "synthetic-fcm", force: false }) }), service);
  expect(response.status).toBe(200);
  expect(deviceCookie).toBe("sm_device_id=native-device");
  expect(authorization).toBe("Bearer temporary-ed25519-token");
  expect(loginBody).toMatchObject({ fcmToken: "synthetic-fcm", force: false });
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(await response.json()).toMatchObject({ data: { token: "v1.signed.token", refreshToken: "refresh", legacyToken: "session:SYN-NATIVE", user: { userId: "SYN-NATIVE", fullname: "Synthetic Native" } } });
});

test("native login requires attestation before invoking authentication", async () => {
  let called = false;
  const response = await handleNativeAuthRoute(new Request("http://api.test/auth/login", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ employeeId: "SYN-UNVERIFIED", password: "synthetic-password", deviceId: "native-device" }) }), {
    loginNative: async () => { called = true; throw new Error("must not be called"); }, refreshNative: async () => { throw new Error("unused"); },
  } as unknown as AuthService);
  expect(response.status).toBe(401);
  expect((await response.json()).errorCode).toBe("MISSING_TOKEN");
  expect(called).toBe(false);
});

test("native credentials respect the existing upstream password size limit before contacting login", async () => {
  let called = false;
  const response = await handleNativeAuthRoute(new Request("http://api.test/auth/login", { method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer synthetic-attestation" },
    body: JSON.stringify({ employeeId: "SYN-SIZE", password: "x".repeat(256), deviceId: "native-device" }),
  }), { loginNative: async () => { called = true; throw new Error("must not be called"); } } as unknown as AuthService);
  expect(response.status).toBe(400);
  expect(called).toBe(false);
});

test("native attestation failures preserve upstream codes without recording password failures", async () => {
  for (const errorCode of ["INVALID_TOKEN", "TOKEN_EXPIRED", "DEVICE_MISMATCH"]) {
    const response = await handleNativeAuthRoute(new Request("http://api.test/auth/login", { method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer synthetic-invalid-token" },
      body: JSON.stringify({ employeeId: "SYN-ATTESTATION", password: "synthetic-password", deviceId: "native-device" }),
    }), { loginNative: async () => { throw new SmLoginAdapterError("Verifikasi perangkat perlu diperbarui.", 401, errorCode, {}); }, refreshNative: async () => { throw new Error("unused"); } } as unknown as AuthService);
    expect(response.status).toBe(401);
    expect((await response.json()).errorCode).toBe(errorCode);
  }
  expect(await getLoginAttemptBlock("SYN-ATTESTATION")).toBeNull();
});

test("native refresh returns both tokens using the submitted device-bound refresh token", async () => {
  let refreshCookie = "";
  const response = await handleNativeAuthRoute(new Request("http://api.test/auth/refresh", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: "old-refresh", deviceId: "native-device" }),
  }), { loginNative: async () => { throw new Error("unused"); }, refreshNative: async (request: Request) => {
    refreshCookie = request.headers.get("cookie") ?? "";
    return { user: { employeeId: "SYN-NATIVE", fullName: "Synthetic Native", divisionName: "Synthetic" }, legacyToken: "session:SYN-NATIVE",
      cookies: ["sm_session=v1.new.signature; Path=/; HttpOnly", "sm_refresh=new-refresh; Path=/; HttpOnly"] };
  } } as unknown as AuthService);
  expect(response.status).toBe(200);
  expect(refreshCookie).toBe("sm_device_id=native-device; sm_refresh=old-refresh");
  expect(await response.json()).toMatchObject({ data: { token: "v1.new.signature", refreshToken: "new-refresh", legacyToken: "session:SYN-NATIVE" } });
});

test("native authentication bootstrap does not require an existing Bun session", async () => {
  for (const path of ["/auth/login", "/auth/refresh"]) {
    expect(await enforceCsrfProtection(new Request(`http://api.test${path}`, { method: "POST",
      headers: { authorization: "Bearer temporary-or-expired-token" },
    }), { getCurrentSession: async () => { throw new Error("Bootstrap cannot require a Bun session"); } } as unknown as AuthService)).toBeNull();
  }
});

test("native login rejects conflicting device identifiers", async () => {
  const response = await handleNativeAuthRoute(new Request("http://api.test/auth/login", { method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer attested", "x-sm-device-id": "other-device" },
    body: JSON.stringify({ employeeId: "SYN-NATIVE", password: "synthetic", deviceId: "native-device" }),
  }), {} as AuthService);
  expect(response.status).toBe(401);
  expect((await response.json()).errorCode).toBe("DEVICE_MISMATCH");
});

test("native logout reports upstream invalidation failures instead of claiming successful logout", async () => {
  const response = await handleNativeAuthRoute(new Request("http://api.test/auth/logout", { method: "POST",
    headers: { authorization: "Bearer signed", "x-sm-device-id": "native-device" },
  }), { getCurrentSession: async () => ({ user: {} }), logoutNative: async () => {
    throw new SmLoginAdapterError("Sinkronisasi sesi belum dikonfigurasi.", 503, "SM_LOGIN_INTERNAL_TOKEN_MISSING", {});
  } } as unknown as AuthService);
  expect(response.status).toBe(503);
  expect((await response.json()).errorCode).toBe("SM_LOGIN_INTERNAL_TOKEN_MISSING");
});

test("native login rejects malformed device identifiers before authentication", async () => {
  const response = await handleNativeAuthRoute(new Request("http://api.test/auth/login", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ employeeId: "SYN-NATIVE", password: "synthetic", deviceId: "device;injected=1" }) }), {} as AuthService);
  expect(response.status).toBe(400);
});

test("native CSRF exemption requires authenticated bearer and rejects forged tokens", async () => {
  const request = new Request("http://api.test/api/inventory/commands", { method: "POST", headers: { authorization: "Bearer signed", "x-sm-device-id": "native-device" } });
  const authenticated = { getCurrentSession: async () => ({ user: {} }) } as unknown as AuthService;
  expect(await enforceCsrfProtection(request, authenticated)).toBeNull();
  const denied = await enforceCsrfProtection(request, { getCurrentSession: async () => null } as unknown as AuthService);
  expect(denied?.status).toBe(401);
});

test("platform access checks preserve web restrictions and allow mobile-only roles only with native auth", async () => {
  const auth = { getCurrentSession: async () => ({ user: { roleProfile: { webEnabled: false, mobileEnabled: true } } }) } as unknown as AuthService;
  const native = await requireSession(new Request("http://api.test/api/inventory", { headers: { authorization: "Bearer signed" } }), auth);
  expect("session" in native).toBe(true);
  const web = await requireSession(new Request("http://api.test/api/inventory"), auth);
  expect("response" in web && web.response.status).toBe(403);
});
