import { DEVICE_COOKIE_NAME, REFRESH_COOKIE_NAME, SESSION_COOKIE_NAME } from "@smsystem/contracts/auth";
import type { AuthUser, LoginRequest } from "@smsystem/contracts/auth";
import { describe, expect, test } from "bun:test";
import { DefaultAuthService, type EmployeeAuthLock } from "@/services/auth/auth.service";
import type { AuditService } from "@/services/audit/audit.service";
import type { AuthContextRepository } from "@/repositories/auth-context/auth-context.repo";
import type { SessionRevocation, SessionStore, WebSession } from "@/services/auth/session.service";
import { SmLoginAdapterError, type SmLoginAdapter } from "@/services/auth/sm-login.adapter";
import { rejects } from "node:assert/strict";

const sampleUser: AuthUser = {
  employeeId: "SM-03.004",
  fullName: "Sahrul Riswanto",
  email: null,
  roleId: 20,
  roleName: "mis",
  divisionId: 3,
  divisionName: "MANAGEMENT INFORMATION SYSTEM",
  grade: "MIS",
  permissions: ["PROFILE_VIEW", "view_all_units"],
  scope: {
    canViewAllUnits: true,
    canViewAssignedUnits: false,
    divisionIds: [3],
    managedDivisionIds: [3],
    unitIds: [],
  },
};

const unusedNativeAdapterMethods = {
  async loginMobile() { throw new Error("Not used"); },
  async syncEmployeeSessions() {},
  async invalidateEmployeeSessions() {},
  async assertEmployeeSession() {},
  async invalidateNativeSession() {},
};
const noAuthLock: EmployeeAuthLock = async (_employeeId, action) => action();

class InMemorySessionStore implements SessionStore {
  readonly sessions = new Map<string, WebSession>();
  readonly revocations = new Map<string, SessionRevocation>();

  async updateSessionUser(sessionKey: string, user: AuthUser): Promise<void> {
    const session = this.sessions.get(sessionKey);
    if (session) this.sessions.set(sessionKey, { ...session, user });
  }

  async createSession(input: {
    platform?: "web" | "mobile";
    user: AuthUser;
    refreshToken: string;
    mobileSessionKey: string;
    deviceId: string;
    userAgent: string | null;
    ipAddress: string | null;
  }): Promise<WebSession> {
    const sessionId = crypto.randomUUID();
    const session: WebSession = {
      platform: input.platform ?? "web",
      sessionId,
      sessionKey: `session:${input.user.employeeId}:${sessionId}`,
      employeeId: input.user.employeeId,
      refreshToken: input.refreshToken,
      mobileSessionKey: input.mobileSessionKey,
      deviceId: input.deviceId,
      user: input.user,
      createdAt: "2026-05-13T00:00:00.000Z",
    };

    this.sessions.set(session.sessionKey, session);
    return session;
  }

  async getSessionFromRequest(request: Request): Promise<WebSession | null> {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const sessionCookie = cookieHeader
      .split(";")
      .map((value) => value.trim())
      .find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));

    if (!sessionCookie) {
      return null;
    }

    const sessionKey = decodeURIComponent(sessionCookie.split("=").slice(1).join("="));
    return this.sessions.get(sessionKey) ?? null;
  }

  async getActiveSessionByEmployeeId(employeeId: string, platform = "web"): Promise<WebSession | null> {
    return (
      [...this.sessions.values()].find((session) => session.employeeId === employeeId && session.platform === platform) ??
      null
    );
  }

  async deleteSessionByKey(sessionKey: string): Promise<void> {
    this.sessions.delete(sessionKey);
  }

  async deleteActiveSessionByEmployeeId(employeeId: string, revocation?: SessionRevocation, platform?: "web" | "mobile"): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.employeeId === employeeId && (!platform || session.platform === platform)) {
        if (revocation) this.revocations.set(session.sessionKey, revocation);
        this.sessions.delete(session.sessionKey);
      }
    }
  }

  buildLoginCookies(session: WebSession): string[] {
    return [
      `${SESSION_COOKIE_NAME}=${session.sessionKey}`,
      `${REFRESH_COOKIE_NAME}=${session.refreshToken}`,
      `${DEVICE_COOKIE_NAME}=${session.deviceId}`,
    ];
  }

  buildLogoutCookies(): string[] {
    return [`${SESSION_COOKIE_NAME}=; Max-Age=0`, `${REFRESH_COOKIE_NAME}=; Max-Age=0`];
  }
}

function createNativeAuthService(overrides: Partial<SmLoginAdapter> = {}, user: AuthUser | null = sampleUser, lock = noAuthLock) {
  const store = new InMemorySessionStore();
  const adapter: SmLoginAdapter = {
    async loginWeb() { throw new Error("Native login must not use login-web"); },
    async loginMobile() { return { platform: "mobile", employeeId: sampleUser.employeeId, mobileSessionKey: "session:upstream-native", refreshToken: "native-refresh" }; },
    async refresh() { return { platform: "mobile", employeeId: sampleUser.employeeId, mobileSessionKey: "session:upstream-refreshed", refreshToken: "native-refreshed" }; },
    async syncEmployeeSessions() {},
    async invalidateEmployeeSessions() {},
    async assertEmployeeSession() {},
    async invalidateNativeSession() {},
    ...overrides,
  };
  const service = new DefaultAuthService(adapter, { async findByEmployeeId() { return user; } }, store, { async log() {} }, lock);
  return { service, store };
}

function nativeLoginRequest(deviceId = "native-device") {
  return new Request("http://api.test/auth/login", { method: "POST", headers: {
    authorization: "Bearer synthetic-attestation", cookie: `${DEVICE_COOKIE_NAME}=${deviceId}`,
  } });
}

describe("DefaultAuthService native compatibility", () => {
  test("uses native attestation, defaults to no forced replacement and retains upstream transport only in native result", async () => {
    let params: unknown;
    let attestation = "";
    const { service } = createNativeAuthService({ async loginMobile(body, token) {
      params = body; attestation = token;
      return { platform: "mobile", employeeId: sampleUser.employeeId, mobileSessionKey: "session:actual-upstream", refreshToken: "actual-refresh" };
    } });
    const result = await service.loginNative(nativeLoginRequest(), { employeeId: sampleUser.employeeId, password: "synthetic", force: false, fcmToken: "synthetic-fcm" });
    expect(params).toMatchObject({ deviceId: "native-device", force: false, fcmToken: "synthetic-fcm" });
    expect(attestation).toBe("synthetic-attestation");
    expect(result.legacyToken).toBe("session:actual-upstream");
  });

  test("rejects missing native attestation without using the web fallback", async () => {
    const { service, store } = createNativeAuthService();
    await rejects(service.loginNative(new Request("http://api.test/auth/login"), { employeeId: sampleUser.employeeId, password: "synthetic", force: false }),
      (error: unknown) => error instanceof SmLoginAdapterError && error.errorCode === "MISSING_TOKEN");
    expect(store.sessions.size).toBe(0);
  });

  test("does not replace a different-device Bun session unless the user explicitly confirms force", async () => {
    const { service, store } = createNativeAuthService();
    const original = await store.createSession({ platform: "mobile", user: sampleUser, refreshToken: "original-refresh", mobileSessionKey: "session:original", deviceId: "other-device", userAgent: null, ipAddress: null });
    await rejects(service.loginNative(nativeLoginRequest(), { employeeId: sampleUser.employeeId, password: "synthetic", force: false }),
      (error: unknown) => error instanceof SmLoginAdapterError && error.status === 409 && error.errorCode === "ACTIVE_SESSION_EXISTS");
    expect(store.sessions.has(original.sessionKey)).toBe(true);
    const result = await service.loginNative(nativeLoginRequest(), { employeeId: sampleUser.employeeId, password: "synthetic", force: true });
    expect(result.legacyToken).toBe("session:upstream-native");
    expect(store.sessions.has(original.sessionKey)).toBe(false);
  });

  test("does not mint a native session for disabled canonical actors or mobile-disabled roles", async () => {
    for (const user of [null, { ...sampleUser, roleProfile: { roleLevel: 1, scopeBasis: "ASSIGNED_DIVISIONS" as const, webEnabled: true, mobileEnabled: false, approvalRank: null, notes: null } }]) {
      const { service, store } = createNativeAuthService({}, user);
      await rejects(service.loginNative(nativeLoginRequest(), { employeeId: sampleUser.employeeId, password: "synthetic", force: false }),
        (error: unknown) => error instanceof SmLoginAdapterError && error.status === 403);
      expect(store.sessions.size).toBe(0);
    }
  });

  test("native refresh returns the new upstream transport and checks authenticated device binding", async () => {
    let refreshDevice = "";
    const { service, store } = createNativeAuthService({ async refresh(params) {
      refreshDevice = params.deviceId;
      return { platform: "mobile", employeeId: sampleUser.employeeId, mobileSessionKey: "session:actual-refreshed", refreshToken: "new-refresh" };
    } });
    const existing = await store.createSession({ platform: "mobile", user: sampleUser, refreshToken: "old-refresh", mobileSessionKey: "session:old", deviceId: "native-device", userAgent: null, ipAddress: null });
    const request = (deviceId: string) => new Request("http://api.test/auth/refresh", { headers: { cookie: `${SESSION_COOKIE_NAME}=${existing.sessionKey}; ${REFRESH_COOKIE_NAME}=old-refresh; ${DEVICE_COOKIE_NAME}=${deviceId}` } });
    await rejects(service.refreshNative(request("forged-device")), (error: unknown) => error instanceof SmLoginAdapterError && error.errorCode === "DEVICE_MISMATCH");
    expect(refreshDevice).toBe("");
    expect(store.sessions.has(existing.sessionKey)).toBe(true);
    const result = await service.refreshNative(request("native-device"));
    expect(result.legacyToken).toBe("session:actual-refreshed");
    expect(refreshDevice).toBe("native-device");
  });

  test("native refresh cannot switch the employee of an authenticated session", async () => {
    const { service, store } = createNativeAuthService({ async refresh() {
      return { platform: "mobile", employeeId: "SYN-OTHER", mobileSessionKey: "session:SYN-OTHER", refreshToken: "new-refresh" };
    } });
    const existing = await store.createSession({ platform: "mobile", user: sampleUser, refreshToken: "old-refresh", mobileSessionKey: "session:old", deviceId: "native-device", userAgent: null, ipAddress: null });
    await rejects(service.refreshNative(new Request("http://api.test/auth/refresh", { headers: { cookie: `${SESSION_COOKIE_NAME}=${existing.sessionKey}; ${REFRESH_COOKIE_NAME}=old-refresh; ${DEVICE_COOKIE_NAME}=native-device` } })),
      (error: unknown) => error instanceof SmLoginAdapterError && error.errorCode === "INVALID_REFRESH_TOKEN");
    expect(store.sessions.has(existing.sessionKey)).toBe(true);
  });

  test("native logout invalidates verified upstream sessions before deleting the Bun session", async () => {
    const order: string[] = [];
    const { service, store } = createNativeAuthService({ async invalidateNativeSession(binding) {
      expect(binding).toEqual({ platform: "mobile", employeeId: sampleUser.employeeId, deviceId: "native-device", refreshToken: "old-refresh" });
      expect(store.sessions.size).toBe(1);
      order.push("upstream");
    } });
    const existing = await store.createSession({ platform: "mobile", user: sampleUser, refreshToken: "old-refresh", mobileSessionKey: "session:old", deviceId: "native-device", userAgent: null, ipAddress: null });
    await service.logoutNative(new Request("http://api.test/auth/logout", { headers: { cookie: `${SESSION_COOKIE_NAME}=${existing.sessionKey}` } }));
    expect(order).toEqual(["upstream"]);
    expect(store.sessions.size).toBe(0);
  });

  test("Web logout also revokes its current upstream refresh identity before clearing cookies", async () => {
    let invalidated = false;
    const { service, store } = createNativeAuthService({ async invalidateNativeSession(binding) {
      invalidated = binding.employeeId === sampleUser.employeeId && binding.refreshToken === "web-refresh";
    } });
    const existing = await store.createSession({ platform: "web", user: sampleUser, refreshToken: "web-refresh", mobileSessionKey: "session:upstream", deviceId: "web-device", userAgent: null, ipAddress: null });
    await service.logout(new Request("http://api.test/api/auth/logout", { headers: { cookie: `${SESSION_COOKIE_NAME}=${existing.sessionKey}` } }));
    expect(invalidated).toBe(true);
    expect(store.sessions.size).toBe(0);
  });

  test("native logout preserves the Bun session and reports missing upstream invalidation configuration", async () => {
    const { service, store } = createNativeAuthService({ async invalidateNativeSession() {
      throw new SmLoginAdapterError("Sinkronisasi sesi belum dikonfigurasi.", 503, "SM_LOGIN_INTERNAL_TOKEN_MISSING", {});
    } });
    const existing = await store.createSession({ platform: "mobile", user: sampleUser, refreshToken: "old-refresh", mobileSessionKey: "session:old", deviceId: "native-device", userAgent: null, ipAddress: null });
    await rejects(service.logoutNative(new Request("http://api.test/auth/logout", { headers: { cookie: `${SESSION_COOKIE_NAME}=${existing.sessionKey}` } })),
      (error: unknown) => error instanceof SmLoginAdapterError && error.status === 503);
    expect(store.sessions.has(existing.sessionKey)).toBe(true);
  });

  test("a replaced native session cannot invalidate the current upstream session", async () => {
    let invalidated = false;
    const { service, store } = createNativeAuthService({ async invalidateNativeSession() { invalidated = true; } });
    const existing = await store.createSession({ platform: "mobile", user: sampleUser, refreshToken: "old-refresh", mobileSessionKey: "session:old", deviceId: "native-device", userAgent: null, ipAddress: null });
    store.getActiveSessionByEmployeeId = async () => ({ ...existing, sessionKey: "session:new-current" });
    await rejects(service.logoutNative(new Request("http://api.test/auth/logout", { headers: { cookie: `${SESSION_COOKIE_NAME}=${existing.sessionKey}` } })),
      (error: unknown) => error instanceof SmLoginAdapterError && error.errorCode === "SESSION_REPLACED");
    expect(invalidated).toBe(false);
    expect(store.sessions.has(existing.sessionKey)).toBe(true);
  });

  test("native login and logout keep upstream/session writes inside one employee lock", async () => {
    let locked = false;
    const lockedEmployees: string[] = [];
    const lock: EmployeeAuthLock = async (employeeId, action) => {
      lockedEmployees.push(employeeId);
      locked = true;
      try { return await action(); } finally { locked = false; }
    };
    const { service, store } = createNativeAuthService({
      async loginMobile() {
        expect(locked).toBe(true);
        return { platform: "mobile", employeeId: sampleUser.employeeId, mobileSessionKey: "session:upstream-native", refreshToken: "native-refresh" };
      },
      async assertEmployeeSession() { expect(locked).toBe(true); },
      async invalidateNativeSession() { expect(locked).toBe(true); },
    }, sampleUser, lock);
    await service.loginNative(nativeLoginRequest(), { employeeId: sampleUser.employeeId, password: "synthetic", force: false });
    const existing = [...store.sessions.values()][0]!;
    await service.logoutNative(new Request("http://api.test/auth/logout", { headers: { cookie: `${SESSION_COOKIE_NAME}=${existing.sessionKey}` } }));
    expect(lockedEmployees).toEqual([sampleUser.employeeId, sampleUser.employeeId]);
    expect(store.sessions.size).toBe(0);
  });

  test("replacement uses exact canonical employee identity even when upstream casing differs", async () => {
    const user = { ...sampleUser, employeeId: "Synthetic-Mixed" };
    const { service, store } = createNativeAuthService({ async loginMobile() {
      return { platform: "mobile", employeeId: "SYNTHETIC-MIXED", mobileSessionKey: "session:Synthetic-Mixed", refreshToken: "new-refresh" };
    } }, user);
    const original = await store.createSession({ platform: "mobile", user, refreshToken: "old-refresh", mobileSessionKey: "session:Synthetic-Mixed", deviceId: "old-device", userAgent: null, ipAddress: null });
    await service.loginNative(nativeLoginRequest(), { employeeId: "synthetic-mixed", password: "synthetic", force: true });
    expect(store.sessions.has(original.sessionKey)).toBe(false);
    expect(store.sessions.size).toBe(1);
  });

  test("a displaced upstream refresh cannot publish an obsolete Bun session", async () => {
    const { service, store } = createNativeAuthService({ async assertEmployeeSession() {
      throw new SmLoginAdapterError("Sesi telah diganti.", 401, "SESSION_REPLACED", {});
    } });
    await rejects(service.refreshNative(new Request("http://api.test/auth/refresh", { headers: {
      cookie: `${REFRESH_COOKIE_NAME}=legacy-refresh; ${DEVICE_COOKIE_NAME}=native-device`,
    } })), (error: unknown) => error instanceof SmLoginAdapterError && error.errorCode === "SESSION_REPLACED");
    expect(store.sessions.size).toBe(0);
  });

  test("upstream refuses stale logout without deleting the Bun session or claiming success", async () => {
    const { service, store } = createNativeAuthService({ async invalidateNativeSession() {
      throw new SmLoginAdapterError("Sesi telah diganti.", 401, "SESSION_REPLACED", {});
    } });
    const existing = await store.createSession({ platform: "mobile", user: sampleUser, refreshToken: "old-refresh", mobileSessionKey: "session:old", deviceId: "native-device", userAgent: null, ipAddress: null });
    await rejects(service.logoutNative(new Request("http://api.test/auth/logout", { headers: {
      cookie: `${SESSION_COOKIE_NAME}=${existing.sessionKey}`,
    } })), (error: unknown) => error instanceof SmLoginAdapterError && error.errorCode === "SESSION_REPLACED");
    expect(store.sessions.has(existing.sessionKey)).toBe(true);
  });
});

describe("DefaultAuthService", () => {
  test("creates a web session after login and writes an audit entry", async () => {
    const sessionStore = new InMemorySessionStore();
    const auditEntries: string[] = [];
    let webForce = false;

    const authService = new DefaultAuthService(
      {
        ...unusedNativeAdapterMethods,
        async loginWeb(params) {
          webForce = params.force;
          return {
            platform: "web",
            employeeId: sampleUser.employeeId,
            mobileSessionKey: "session:SM-03.004",
            refreshToken: "refresh-1",
          };
        },
        async refresh() {
          throw new Error("Not used");
        },
      } satisfies SmLoginAdapter,
      {
        async findByEmployeeId() {
          return sampleUser;
        },
      } satisfies AuthContextRepository,
      sessionStore,
      {
        async log(entry) {
          auditEntries.push(entry.action);
        },
      } satisfies AuditService,
      noAuthLock,
    );

    const result = await authService.login(
      new Request("http://localhost/api/auth/login", {
        headers: {
          cookie: `${DEVICE_COOKIE_NAME}=web-device-1`,
        },
      }),
      {
        employeeId: sampleUser.employeeId,
        password: "secret",
        force: false,
      } satisfies LoginRequest,
    );

    expect(result.user.employeeId).toBe(sampleUser.employeeId);
    expect(webForce).toBe(true);
    expect(result.legacyToken).toBe(undefined);
    expect(result.cookies.join(";")).toContain(SESSION_COOKIE_NAME);
    expect(sessionStore.sessions.size).toBe(1);
    expect(auditEntries).toEqual(["auth.login"]);
  });

  test("deletes the current session and writes logout audit", async () => {
    const sessionStore = new InMemorySessionStore();
    const auditEntries: string[] = [];

    const existingSession = await sessionStore.createSession({
      platform: "web",
      user: sampleUser,
      refreshToken: "refresh-1",
      mobileSessionKey: "session:SM-03.004",
      deviceId: "web-device-1",
      userAgent: null,
      ipAddress: null,
    });

    const authService = new DefaultAuthService(
      {
        ...unusedNativeAdapterMethods,
        async loginWeb() {
          throw new Error("Not used");
        },
        async refresh() {
          throw new Error("Not used");
        },
      } satisfies SmLoginAdapter,
      {
        async findByEmployeeId() {
          return sampleUser;
        },
      } satisfies AuthContextRepository,
      sessionStore,
      {
        async log(entry) {
          auditEntries.push(entry.action);
        },
      } satisfies AuditService,
      noAuthLock,
    );

    const cookies = await authService.logout(
      new Request("http://localhost/api/auth/logout", {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(existingSession.sessionKey)}`,
        },
      }),
    );

    expect(sessionStore.sessions.size).toBe(0);
    expect(cookies.join(";")).toContain("Max-Age=0");
    expect(auditEntries).toEqual(["auth.logout"]);
  });

  test("replaces another active web session after successful login without legacy force confirmation", async () => {
    const sessionStore = new InMemorySessionStore();
    const existingSession = await sessionStore.createSession({
      platform: "web",
      user: sampleUser,
      refreshToken: "refresh-1",
      mobileSessionKey: "session:SM-03.004",
      deviceId: "web-device-1",
      userAgent: null,
      ipAddress: null,
    });

    const authService = new DefaultAuthService(
      {
        ...unusedNativeAdapterMethods,
        async loginWeb() {
          return {
            platform: "web",
            employeeId: sampleUser.employeeId,
            mobileSessionKey: "session:new",
            refreshToken: "new-refresh",
          };
        },
        async refresh() {
          throw new Error("Not used");
        },
      } satisfies SmLoginAdapter,
      {
        async findByEmployeeId() {
          return sampleUser;
        },
      } satisfies AuthContextRepository,
      sessionStore,
      {
        async log() {
          return;
        },
      } satisfies AuditService,
      noAuthLock,
    );

    const result = await authService.login(new Request("http://localhost/api/auth/login"), {
      employeeId: sampleUser.employeeId,
      password: "secret",
      force: false,
    });

    expect(result.user.employeeId).toBe(sampleUser.employeeId);
    expect(sessionStore.sessions.has(existingSession.sessionKey)).toBe(false);
    expect(sessionStore.revocations.get(existingSession.sessionKey)).toEqual({
      reason: "SESSION_REPLACED",
      message: "Anda login di tempat lain.",
    });
    expect(sessionStore.sessions.size).toBe(1);
    expect([...sessionStore.sessions.values()][0]?.refreshToken).toBe("new-refresh");
  });

  test("checks credentials before reporting another active web session", async () => {
    const sessionStore = new InMemorySessionStore();
    const existingSession = await sessionStore.createSession({
      platform: "web",
      user: sampleUser,
      refreshToken: "refresh-1",
      mobileSessionKey: "session:SM-03.004",
      deviceId: "web-device-1",
      userAgent: null,
      ipAddress: null,
    });

    const authService = new DefaultAuthService(
      {
        ...unusedNativeAdapterMethods,
        async loginWeb() {
          throw new SmLoginAdapterError("Password salah.", 401, "INVALID_CREDENTIALS", {});
        },
        async refresh() {
          throw new Error("Not used");
        },
      } satisfies SmLoginAdapter,
      {
        async findByEmployeeId() {
          throw new Error("Should not load user context when credentials fail");
        },
      } satisfies AuthContextRepository,
      sessionStore,
      {
        async log() {
          return;
        },
      } satisfies AuditService,
      noAuthLock,
    );

    try {
      await authService.login(new Request("http://localhost/api/auth/login"), {
        employeeId: sampleUser.employeeId,
        password: "wrong",
        force: false,
      });
      throw new Error("Expected credential failure");
    } catch (error) {
      expect((error as { errorCode?: string }).errorCode).toBe("INVALID_CREDENTIALS");
    }

    expect(sessionStore.sessions.get(existingSession.sessionKey)).toBe(existingSession);
    expect(sessionStore.revocations.size).toBe(0);
  });

  test("force login deletes the older active web session", async () => {
    const sessionStore = new InMemorySessionStore();
    await sessionStore.createSession({
      platform: "web",
      user: sampleUser,
      refreshToken: "old-refresh",
      mobileSessionKey: "session:old",
      deviceId: "web-device-old",
      userAgent: null,
      ipAddress: null,
    });

    const authService = new DefaultAuthService(
      {
        ...unusedNativeAdapterMethods,
        async loginWeb() {
          return {
            platform: "web",
            employeeId: sampleUser.employeeId,
            mobileSessionKey: "session:new",
            refreshToken: "new-refresh",
          };
        },
        async refresh() {
          throw new Error("Not used");
        },
      } satisfies SmLoginAdapter,
      {
        async findByEmployeeId() {
          return sampleUser;
        },
      } satisfies AuthContextRepository,
      sessionStore,
      {
        async log() {
          return;
        },
      } satisfies AuditService,
      noAuthLock,
    );

    const result = await authService.login(new Request("http://localhost/api/auth/login"), {
      employeeId: sampleUser.employeeId,
      password: "secret",
      force: true,
    });

    expect(result.user.employeeId).toBe(sampleUser.employeeId);
    expect([...sessionStore.sessions.values()][0]?.refreshToken).toBe("new-refresh");
  });

  test("throws when refresh is requested without a refresh cookie", async () => {
    const authService = new DefaultAuthService(
      {
        ...unusedNativeAdapterMethods,
        async loginWeb() {
          throw new Error("Not used");
        },
        async refresh() {
          throw new Error("Not used");
        },
      } satisfies SmLoginAdapter,
      {
        async findByEmployeeId() {
          return sampleUser;
        },
      } satisfies AuthContextRepository,
      new InMemorySessionStore(),
      {
        async log() {
          return;
        },
      } satisfies AuditService,
      noAuthLock,
    );

    try {
      await authService.refresh(new Request("http://localhost/api/auth/refresh"));
      throw new Error("Expected refresh to fail");
    } catch (error) {
      expect((error as Error).message).toBe("REFRESH_TOKEN_REQUIRED");
    }
  });
});


test("profile email update refreshes the authenticated session without replacing its credentials", async () => {
  const {service,store}=createNativeAuthService();
  const input={user:sampleUser,refreshToken:"synthetic-refresh",mobileSessionKey:"synthetic-upstream",deviceId:"synthetic-device",userAgent:null,ipAddress:null};
  const web=await store.createSession({...input,platform:"web"});
  const mobile=await store.createSession({...input,platform:"mobile"});
  const other=await store.createSession({...input,user:{...sampleUser,employeeId:"SYN-OTHER",email:"other@example.invalid"}});
  await service.updateCurrentUserEmail(new Request("https://system.example.test/api/profile/me",{headers:{cookie:`${SESSION_COOKIE_NAME}=${web.sessionKey}`}}),"updated@example.invalid");
  expect(store.sessions.get(web.sessionKey)).toEqual({...web,user:{...sampleUser,email:"updated@example.invalid"}});
  expect(store.sessions.get(mobile.sessionKey)).toEqual(mobile);
  expect(store.sessions.get(other.sessionKey)).toEqual(other);
});
