import type { AuthUser } from "@smsystem/contracts/auth";
import { describe, expect, test } from "bun:test";
import { RedisSessionStore, type WebSession } from "@/services/auth/session.service";

const sampleUser: AuthUser = {
  employeeId: "SM-03.003",
  fullName: "Rifki Arischandra",
  email: null,
  roleId: 20,
  roleName: "mis",
  divisionId: 3,
  divisionName: "MANAGEMENT INFORMATION SYSTEM",
  grade: "MIS",
  permissions: ["PROFILE_VIEW", "view_all_units"],
  roleProfile: {
    roleLevel: 200,
    scopeBasis: "OWN_DIVISION",
    webEnabled: true,
    mobileEnabled: false,
    approvalRank: 1,
    notes: "legacy",
  },
  scope: {
    canViewAllUnits: false,
    canViewAssignedUnits: false,
    divisionIds: [3],
    managedDivisionIds: [3],
    unitIds: ["SM-08.005"],
  },
};

describe("RedisSessionStore", () => {
  test("keeps one web session and one mobile session active at the same time", async () => {
    const sessions = new Map<string, string>();
    const user = { ...sampleUser, roleProfile: { ...sampleUser.roleProfile!, mobileEnabled: true } };
    const store = new RedisSessionStore(async () => ({
      get: async (key: string) => sessions.get(key) ?? null,
      set: async (key: string, value: string) => { sessions.set(key, value); },
      del: async (key: string) => { sessions.delete(key); },
    }) as never, { SESSION_TTL_SECONDS: 3600 } as never);
    const web = await store.createSession({ platform: "web", user, refreshToken: "web-refresh", mobileSessionKey: "web-upstream", deviceId: "web-device", userAgent: null, ipAddress: null });
    const mobile = await store.createSession({ platform: "mobile", user, refreshToken: "mobile-refresh", mobileSessionKey: "mobile-upstream", deviceId: "mobile-device", userAgent: null, ipAddress: null });
    const cookieToken = (session: WebSession) => decodeURIComponent(store.buildLoginCookies(session)[0].split(";")[0].slice("sm_session=".length));

    expect((await store.getSessionFromRequest(new Request("http://localhost/api/auth/me", {
      headers: { cookie: store.buildLoginCookies(web).join("; ") },
    })))?.platform).toBe("web");
    expect((await store.getSessionFromRequest(new Request("http://localhost/sm/tasks", {
      headers: { authorization: `Bearer ${cookieToken(mobile)}`, "x-sm-device-id": "mobile-device" },
    })))?.platform).toBe("mobile");

    const replacement = await store.createSession({ platform: "web", user, refreshToken: "web-refresh-2", mobileSessionKey: "web-upstream-2", deviceId: "web-device-2", userAgent: null, ipAddress: null });
    expect(await store.getSessionFromRequest(new Request("http://localhost/api/auth/me", {
      headers: { cookie: store.buildLoginCookies(web).join("; ") },
    }))).toBeNull();
    expect((await store.getSessionFromRequest(new Request("http://localhost/api/auth/me", {
      headers: { cookie: store.buildLoginCookies(replacement).join("; ") },
    })))?.platform).toBe("web");
    expect((await store.getActiveSessionByEmployeeId(user.employeeId, "mobile"))?.sessionKey).toBe(mobile.sessionKey);
  });

  test("does not accept a replaced session through the legacy pointer", async () => {
    const sessions = new Map<string, string>();
    const user = { ...sampleUser, roleProfile: { ...sampleUser.roleProfile!, webEnabled: true } };
    const store = new RedisSessionStore(async () => ({
      get: async (key: string) => sessions.get(key) ?? null,
      set: async (key: string, value: string) => { sessions.set(key, value); },
      del: async (key: string) => { sessions.delete(key); },
    }) as never, { SESSION_TTL_SECONDS: 3600 } as never);

    const oldSession = await store.createSession({ platform: "web", user, refreshToken: "old-refresh", mobileSessionKey: "old-upstream", deviceId: "web-old", userAgent: null, ipAddress: null });
    const currentSession = await store.createSession({ platform: "web", user, refreshToken: "current-refresh", mobileSessionKey: "current-upstream", deviceId: "web-current", userAgent: null, ipAddress: null });
    sessions.set(oldSession.sessionKey, JSON.stringify(oldSession));
    sessions.set(`session-active:${user.employeeId}`, oldSession.sessionKey);

    expect(await store.getSessionFromRequest(new Request("http://localhost/api/auth/me", {
      headers: { cookie: store.buildLoginCookies(oldSession).join("; ") },
    }))).toBeNull();
    expect((await store.getSessionFromRequest(new Request("http://localhost/api/auth/me", {
      headers: { cookie: store.buildLoginCookies(currentSession).join("; ") },
    })))?.sessionKey).toBe(currentSession.sessionKey);
  });

  test("native actor requires a signed token and matching device without an ambient session cookie", async () => {
    const sessions = new Map<string, string>();
    const user = { ...sampleUser, roleProfile: { ...sampleUser.roleProfile!, mobileEnabled: true } };
    const store = new RedisSessionStore(async () => ({
      get: async (key: string) => sessions.get(key) ?? null,
      set: async (key: string, value: string) => { sessions.set(key, value); },
      del: async (key: string) => { sessions.delete(key); },
    }) as never, { SESSION_TTL_SECONDS: 3600 } as never);
    const session = await store.createSession({ platform: "mobile", user, refreshToken: "refresh", mobileSessionKey: "legacy", deviceId: "native-device", userAgent: null, ipAddress: null });
    const token = decodeURIComponent(store.buildLoginCookies(session)[0].split(";")[0].slice("sm_session=".length));
    const request = (authorization: string, deviceId = "native-device", cookie?: string) => new Request("http://localhost/sm/pr", {
      headers: { authorization, "x-sm-device-id": deviceId, ...(cookie ? { cookie } : {}) },
    });
    expect((await store.getSessionFromRequest(request(`Bearer ${token}`)))?.employeeId).toBe(user.employeeId);
    expect(await store.getSessionFromRequest(request(`Bearer ${session.sessionKey}`))).toBeNull();
    expect(await store.getSessionFromRequest(request(`Bearer ${token}.extra`))).toBeNull();
    expect(await store.getSessionFromRequest(request(`Bearer ${token}`, "another-device"))).toBeNull();
    expect(await store.getSessionFromRequest(request(`Bearer ${token}`, "native-device", `sm_session=${encodeURIComponent(token)}`))).toBeNull();
    expect(await store.getSessionFromRequest(request("", "native-device", `sm_session=${encodeURIComponent(token)}`))).toBeNull();
    sessions.set(session.sessionKey, JSON.stringify({ ...session, user: sampleUser }));
    expect(await store.getSessionFromRequest(request(`Bearer ${token}`))).toBeNull();
    sessions.set(session.sessionKey, JSON.stringify(session));
    await store.createSession({ platform: "mobile", user, refreshToken: "replacement-refresh", mobileSessionKey: "legacy", deviceId: "new-device", userAgent: null, ipAddress: null });
    expect(sessions.has(session.sessionKey)).toBe(false);
    expect(await store.getSessionFromRequest(request(`Bearer ${token}`))).toBeNull();
  });

  test("preserves MIS authorization context when storing a fresh session", async () => {
    let savedSession: string | null = null;

    const store = new RedisSessionStore(
      async () =>
        ({
          async get() { return null; },
          async set(key: string, value: string) {
            if (key.startsWith("session:") && !key.startsWith("session-active:")) {
              savedSession = value;
            }
          },
        }) as never,
      {
        SESSION_TTL_SECONDS: 3600,
        DB_PASS: "test-secret",
      } as never,
    );

    await store.createSession({
      platform: "web",
      user: sampleUser,
      refreshToken: "refresh-1",
      mobileSessionKey: "session:SM-03.003",
      deviceId: "web-device-1",
      userAgent: null,
      ipAddress: null,
    });

    const parsedSession = JSON.parse(savedSession ?? "{}") as WebSession;
    expect(parsedSession.user).toEqual(sampleUser);
    expect(parsedSession.user.scope.canViewAllUnits).toBe(false);
    expect(parsedSession.user.roleProfile?.scopeBasis).toBe("OWN_DIVISION");
  });

  test("preserves MIS authorization context when reading an older session", async () => {
    const sessions = new Map<string, string>();
    const rawSession: WebSession = {
      sessionId: "session-1",
      sessionKey: "session:SM-03.003:session-1",
      employeeId: "SM-03.003",
      refreshToken: "refresh-1",
      mobileSessionKey: "session:SM-03.003",
      deviceId: "web-device-1",
      user: sampleUser,
      createdAt: "2026-05-18T12:00:00.000Z",
    };

    const store = new RedisSessionStore(
      async () =>
        ({
          async get(key: string) {
            return sessions.get(key) ?? null;
          },
          async set(key: string, value: string) {
            sessions.set(key, value);
          },
          async del(key: string) {
            sessions.delete(key);
          },
        }) as never,
      {
        SESSION_TTL_SECONDS: 3600,
        DB_PASS: "test-secret",
      } as never,
    );

    sessions.set(rawSession.sessionKey, JSON.stringify(rawSession));
    sessions.set(`session-active:${rawSession.employeeId}`, rawSession.sessionKey);
    const cookies = store.buildLoginCookies(rawSession);

    const session = await store.getSessionFromRequest(
      new Request("http://localhost/api/auth/me", {
        headers: {
          cookie: cookies.join("; "),
        },
      }),
    );

    expect(session?.user).toEqual(sampleUser);
    expect(session?.user.scope.canViewAllUnits).toBe(false);
    expect(session?.user.roleProfile?.scopeBasis).toBe("OWN_DIVISION");
  });
});
