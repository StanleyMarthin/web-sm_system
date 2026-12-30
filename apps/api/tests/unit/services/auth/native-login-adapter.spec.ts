import { describe, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { HttpSmLoginAdapter, SmLoginAdapterError } from "@/services/auth/sm-login.adapter";

describe("native upstream authentication adapter", () => {
  test("uses the attested mobile endpoint and preserves explicit force and FCM", async () => {
    const calls: { url: string; headers: Headers; body: unknown }[] = [];
    const adapter = new HttpSmLoginAdapter(() => ({ SM_LOGIN_BASE_URL: "http://synthetic-auth.test" }), async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return Response.json({ success: true, message: "Login berhasil", data: {
        platform: "mobile", token: "session:SYN-DEVICE", refreshToken: "synthetic-refresh", user: { employeeId: "SYN-DEVICE" },
      } });
    });

    const result = await adapter.loginMobile({ employeeId: "SYN-DEVICE", password: "synthetic-password", deviceId: "synthetic-device", force: false, fcmToken: "synthetic-fcm" }, "temporary-attestation");
    expect(calls[0]?.url).toBe("http://synthetic-auth.test/api/v1/auth/login");
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer temporary-attestation");
    expect(calls[0]?.body).toMatchObject({ deviceId: "synthetic-device", force: false, fcmToken: "synthetic-fcm" });
    expect(result.mobileSessionKey).toBe("session:SYN-DEVICE");
  });

  test("preserves invalid and expired attestation errors returned by the original verifier", async () => {
    for (const errorCode of ["INVALID_TOKEN", "TOKEN_EXPIRED", "INVALID_SCOPE", "DEVICE_MISMATCH"]) {
      const adapter = new HttpSmLoginAdapter(() => ({ SM_LOGIN_BASE_URL: "http://synthetic-auth.test" }), async () => Response.json({
        success: false, message: "Token sesi tidak valid.", errorCode, data: { retry: "device-init" },
      }, { status: 401 }));
      await rejects(adapter.loginMobile({ employeeId: "SYN-DEVICE", password: "synthetic-password", deviceId: "synthetic-device", force: false }, "invalid-attestation"),
        (error: unknown) => error instanceof SmLoginAdapterError && error.status === 401 && error.errorCode === errorCode && error.data.retry === "device-init");
    }
  });

  test("rejects missing attestation before contacting the upstream provider", async () => {
    let called = false;
    const adapter = new HttpSmLoginAdapter(() => ({ SM_LOGIN_BASE_URL: "http://synthetic-auth.test" }), async () => {
      called = true;
      throw new Error("must not contact upstream");
    });
    await rejects(adapter.loginMobile({ employeeId: "SYN-DEVICE", password: "synthetic-password", deviceId: "synthetic-device", force: false }, ""),
      (error: unknown) => error instanceof SmLoginAdapterError && error.errorCode === "MISSING_TOKEN");
    expect(called).toBe(false);
  });

  test("web login retains its original endpoint without mobile attestation", async () => {
    let calledUrl = "";
    let authorization: string | null = "not called";
    const adapter = new HttpSmLoginAdapter(() => ({ SM_LOGIN_BASE_URL: "http://synthetic-auth.test" }), async (url, init) => {
      calledUrl = String(url);
      authorization = new Headers(init?.headers).get("authorization");
      return Response.json({ success: true, message: "Login berhasil", data: {
        platform: "web", token: "session:SYN-WEB", refreshToken: "web-refresh", user: { employeeId: "SYN-WEB" },
      } });
    });
    await adapter.loginWeb({ employeeId: "SYN-WEB", password: "synthetic-password", deviceId: "web-device", force: true });
    expect(calledUrl).toBe("http://synthetic-auth.test/api/v1/auth/login-web");
    expect(authorization).toBe(null);
  });

  test("upstream session invalidation fails closed when its existing internal credential is unavailable", async () => {
    let called = false;
    const adapter = new HttpSmLoginAdapter(() => ({ SM_LOGIN_BASE_URL: "http://synthetic-auth.test" }), async () => {
      called = true;
      throw new Error("must not reach upstream");
    });
    await rejects(adapter.invalidateEmployeeSessions(["SYN-DEVICE"]), (error: unknown) => error instanceof SmLoginAdapterError && error.errorCode === "SM_LOGIN_INTERNAL_TOKEN_MISSING");
    expect(called).toBe(false);
  });
});
