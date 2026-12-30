import { DEVICE_COOKIE_NAME, REFRESH_COOKIE_NAME } from "@smsystem/contracts/auth";
import type { AuthUser, LoginRequest } from "@smsystem/contracts/auth";
import type { AuthContextRepository } from "@/repositories/auth-context/auth-context.repo";
import type { AuditService } from "@/services/audit/audit.service";
import type {
  SessionRevocation,
  SessionStore,
  WebSession,
} from "@/services/auth/session.service";
import type {
  RefreshWebParams,
  SmLoginAdapter,
} from "@/services/auth/sm-login.adapter";
import { getCookie } from "@/http/cookies";
import { SmLoginAdapterError } from "@/services/auth/sm-login.adapter";
import { getLoginAttemptBlock } from "@/services/auth/login-attempts";
import { getMySqlPool } from "@/db/mysql";
import type { RowDataPacket } from "mysql2/promise";

interface LoginResult {
  user: AuthUser;
  cookies: string[];
  legacyToken?: string;
}

export type NativeLoginRequest = LoginRequest & { fcmToken?: string };
export type EmployeeAuthLock = <T>(employeeId: string, action: () => Promise<T>) => Promise<T>;

export async function withEmployeeAuthLock<T>(employeeId: string, action: () => Promise<T>): Promise<T> {
  const connection = await getMySqlPool().getConnection();
  let acquired = false;
  const id = employeeId.trim().toUpperCase();
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT GET_LOCK(SHA2(CONCAT('smsystem-auth:', ?), 256), 0) acquired", [id]);
    acquired = Number(rows[0]?.acquired) === 1;
    if (!acquired) throw new SmLoginAdapterError("Sesi sedang diperbarui. Coba lagi.", 503, "AUTH_SESSION_BUSY", {});
    return await action();
  } finally {
    try { if (acquired) await connection.query("SELECT RELEASE_LOCK(SHA2(CONCAT('smsystem-auth:', ?), 256))", [id]); }
    finally { connection.release(); }
  }
}

export interface AuthService {
  login(request: Request, body: LoginRequest): Promise<LoginResult>;
  loginNative?(request: Request, body: NativeLoginRequest): Promise<LoginResult>;
  logout(request: Request): Promise<string[]>;
  logoutNative?(request: Request): Promise<string[]>;
  refresh(request: Request): Promise<LoginResult>;
  refreshNative?(request: Request): Promise<LoginResult>;
  getCurrentSession(request: Request): Promise<WebSession | null>;
  getSessionRevocation?(request: Request): Promise<SessionRevocation | null>;
  getCurrentUser(request: Request): Promise<AuthUser | null>;
  getCurrentPermissions(request: Request): Promise<string[] | null>;
  updateCurrentUserPhotoUrl?(request: Request, photoUrl: string): Promise<void>;
  updateCurrentUserEmail?(request: Request, email: string): Promise<void>;
}

function getIpAddress(request: Request): string | null {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
}

function getDeviceId(request: Request): string {
  return getCookie(request, DEVICE_COOKIE_NAME) ?? `web-${crypto.randomUUID()}`;
}

function getRefreshToken(request: Request): string | null {
  return getCookie(request, REFRESH_COOKIE_NAME);
}

function assertPlatformAccess(user: AuthUser, platform: "web" | "mobile"): void {
  if (platform === "mobile" ? user.roleProfile?.mobileEnabled === false : user.roleProfile?.webEnabled === false) {
    throw new SmLoginAdapterError(
      `Role ini tidak diaktifkan untuk ${platform === "web" ? "Web" : "Mobile"}.`,
      403,
      platform === "web" ? "WEB_ACCESS_DISABLED" : "MOBILE_ACCESS_DISABLED",
      {},
    );
  }
}

export class DefaultAuthService implements AuthService {
  constructor(
    private readonly adapter: SmLoginAdapter,
    private readonly authContextRepository: AuthContextRepository,
    private readonly sessionStore: SessionStore,
    private readonly auditService: AuditService,
    private readonly withEmployeeLock: EmployeeAuthLock = withEmployeeAuthLock,
  ) {}

  async login(request: Request, body: LoginRequest): Promise<LoginResult> {
    return this.withEmployeeLock(body.employeeId, () => this.loginForPlatform(request, body, "web"));
  }

  async loginNative(request: Request, body: NativeLoginRequest): Promise<LoginResult> {
    return this.withEmployeeLock(body.employeeId, () => this.loginForPlatform(request, body, "mobile"));
  }

  private async loginForPlatform(request: Request, body: NativeLoginRequest, platform: "web" | "mobile"): Promise<LoginResult> {
    const tempToken = /^Bearer ([^\s]+)$/u.exec(request.headers.get("authorization") ?? "")?.[1];
    if (platform === "mobile" && !tempToken) {
      throw new SmLoginAdapterError("Verifikasi perangkat diperlukan. Buka ulang aplikasi.", 401, "MISSING_TOKEN", {});
    }
    const loginBlock = await getLoginAttemptBlock(body.employeeId);
    if (loginBlock) {
      throw new SmLoginAdapterError(
        loginBlock.message,
        loginBlock.errorCode === "ACCOUNT_DISABLED" ? 403 : 429,
        loginBlock.errorCode,
        {
          retryAfterSeconds: loginBlock.retryAfterSeconds,
        },
      );
    }

    const deviceId = getDeviceId(request);
    const credentials = { employeeId: body.employeeId, password: body.password, deviceId, force: platform === "web" ? true : body.force === true };
    const mobileSession = platform === "mobile"
      ? await this.adapter.loginMobile({ ...credentials, ...(body.fcmToken === undefined ? {} : { fcmToken: body.fcmToken }) }, tempToken!)
      : await this.adapter.loginWeb(credentials);

    if (mobileSession.platform && mobileSession.platform !== platform) throw new SmLoginAdapterError("Sesi tidak valid.", 401, "INVALID_SESSION_PLATFORM", {});
    const user = await this.authContextRepository.findByEmployeeId(mobileSession.employeeId);
    if (!user) {
      if (platform === "mobile") throw new SmLoginAdapterError("Akun tidak aktif atau akses belum tersedia. Hubungi administrator.", 403, "ACCOUNT_INACTIVE", {});
      throw new Error("Authenticated user context was not found.");
    }
    const employeeId = user.employeeId;
    assertPlatformAccess(user, platform);
    await this.adapter.assertEmployeeSession({ platform, employeeId, deviceId, refreshToken: mobileSession.refreshToken });
    const existingSession = await this.sessionStore.getSessionFromRequest(request);
    const activeSession = await this.sessionStore.getActiveSessionByEmployeeId(employeeId, platform);
    const isAnotherActiveSession =
      activeSession !== null && activeSession.sessionKey !== existingSession?.sessionKey;

    if (platform === "mobile" && isAnotherActiveSession && activeSession.deviceId !== deviceId && !body.force) {
      throw new SmLoginAdapterError("Akun ini sedang digunakan pada perangkat lain. Konfirmasi untuk melanjutkan.", 409, "ACTIVE_SESSION_EXISTS", {});
    }

    if (isAnotherActiveSession) {
      await this.sessionStore.deleteActiveSessionByEmployeeId(employeeId, {
        reason: "SESSION_REPLACED",
        message: "Anda login di tempat lain.",
      }, platform);
    }

    if (existingSession && (existingSession.platform ?? platform) === platform) {
      await this.sessionStore.deleteSessionByKey(existingSession.sessionKey);
    }

    const session = await this.sessionStore.createSession({
      platform,
      user,
      refreshToken: mobileSession.refreshToken,
      mobileSessionKey: mobileSession.mobileSessionKey,
      deviceId,
      userAgent: request.headers.get("user-agent"),
      ipAddress: getIpAddress(request),
    });

    await this.auditService.log({
      actorId: user.employeeId,
      actorName: user.fullName,
      action: "auth.login",
      module: "auth",
      recordId: user.employeeId,
      newValue: {
        employeeId: user.employeeId,
        deviceId,
      },
      ipAddress: getIpAddress(request),
    });

    return {
      user: session.user,
      cookies: this.sessionStore.buildLoginCookies(session),
      ...(platform === "mobile" ? { legacyToken: mobileSession.mobileSessionKey } : {}),
    };
  }

  async logoutNative(request: Request): Promise<string[]> {
    return this.logoutForPlatform(request, "mobile");
  }

  private async logoutForPlatform(request: Request, platform: "web" | "mobile"): Promise<string[]> {
    const session = await this.sessionStore.getSessionFromRequest(request);
    if (!session || (session.platform ?? platform) !== platform) throw new SmLoginAdapterError("Sesi tidak valid.", 401, "INVALID_SESSION", {});
    return this.withEmployeeLock(session.employeeId, async () => {
      const activeSession = await this.sessionStore.getActiveSessionByEmployeeId(session.employeeId, platform);
      if (activeSession?.sessionKey !== session.sessionKey) {
        throw new SmLoginAdapterError("Sesi telah digantikan. Silakan login kembali.", 401, "SESSION_REPLACED", {});
      }
      await this.adapter.invalidateNativeSession({ platform, employeeId: session.employeeId, deviceId: session.deviceId, refreshToken: session.refreshToken });
      return this.logoutCurrentSession(request);
    });
  }

  async logout(request: Request): Promise<string[]> {
    const session = await this.sessionStore.getSessionFromRequest(request);
    return session ? this.logoutForPlatform(request, "web") : this.sessionStore.buildLogoutCookies();
  }

  private async logoutCurrentSession(request: Request): Promise<string[]> {
    const session = await this.sessionStore.getSessionFromRequest(request);
    if (session) {
      await this.sessionStore.deleteSessionByKey(session.sessionKey);

      await this.auditService.log({
        actorId: session.user.employeeId,
        actorName: session.user.fullName,
        action: "auth.logout",
        module: "auth",
        recordId: session.user.employeeId,
        oldValue: {
          sessionKey: session.sessionKey,
        },
        ipAddress: getIpAddress(request),
      });
    }

    return this.sessionStore.buildLogoutCookies();
  }

  async refresh(request: Request): Promise<LoginResult> {
    return this.refreshForPlatform(request, "web");
  }

  async refreshNative(request: Request): Promise<LoginResult> {
    return this.refreshForPlatform(request, "mobile");
  }

  private async refreshForPlatform(request: Request, platform: "web" | "mobile"): Promise<LoginResult> {
    const refreshToken = getRefreshToken(request);
    if (!refreshToken) {
      throw new Error("REFRESH_TOKEN_REQUIRED");
    }

    const existingSession = await this.sessionStore.getSessionFromRequest(request);
    const deviceId = getDeviceId(request);
    if (existingSession && existingSession.platform !== platform) throw new SmLoginAdapterError("Sesi tidak valid.", 401, "INVALID_SESSION_PLATFORM", {});
    if (platform === "mobile" && existingSession && existingSession.deviceId !== deviceId) {
      throw new SmLoginAdapterError("Refresh token tidak cocok dengan perangkat ini.", 401, "DEVICE_MISMATCH", {});
    }
    const refresh = () => this.adapter.refresh({ refreshToken, deviceId, platform } satisfies RefreshWebParams);
    if (existingSession) return this.withEmployeeLock(existingSession.employeeId, async () =>
      this.publishRefreshedSession(request, platform, existingSession, deviceId, await refresh()));
    const mobileSession = await refresh();
    return this.withEmployeeLock(mobileSession.employeeId, () =>
      this.publishRefreshedSession(request, platform, existingSession, deviceId, mobileSession));
  }

  private async publishRefreshedSession(request: Request, platform: "web" | "mobile", existingSession: WebSession | null,
    deviceId: string, mobileSession: Awaited<ReturnType<SmLoginAdapter["refresh"]>>): Promise<LoginResult> {

    if (mobileSession.platform && mobileSession.platform !== platform) throw new SmLoginAdapterError("Sesi tidak valid.", 401, "INVALID_SESSION_PLATFORM", {});
    if (existingSession && existingSession.employeeId.toUpperCase() !== mobileSession.employeeId.toUpperCase()) {
      throw new SmLoginAdapterError("Refresh token tidak cocok dengan sesi ini.", 401, "INVALID_REFRESH_TOKEN", {});
    }

    const user = await this.authContextRepository.findByEmployeeId(
      mobileSession.employeeId,
    );
    if (!user) {
      if (platform === "mobile") throw new SmLoginAdapterError("Akun tidak aktif atau akses belum tersedia. Hubungi administrator.", 403, "ACCOUNT_INACTIVE", {});
      throw new Error("Authenticated user context was not found.");
    }
    assertPlatformAccess(user, platform);
    await this.adapter.assertEmployeeSession({ platform, employeeId: user.employeeId, deviceId, refreshToken: mobileSession.refreshToken });
    if (existingSession) await this.sessionStore.deleteSessionByKey(existingSession.sessionKey);

    const session = await this.sessionStore.createSession({
      platform,
      user,
      refreshToken: mobileSession.refreshToken,
      mobileSessionKey: mobileSession.mobileSessionKey,
      deviceId,
      userAgent: request.headers.get("user-agent"),
      ipAddress: getIpAddress(request),
    });

    await this.auditService.log({
      actorId: user.employeeId,
      actorName: user.fullName,
      action: "auth.refresh",
      module: "auth",
      recordId: user.employeeId,
      newValue: {
        employeeId: user.employeeId,
        sessionKey: session.sessionKey,
      },
      ipAddress: getIpAddress(request),
    });

    return {
      user: session.user,
      cookies: this.sessionStore.buildLoginCookies(session),
      ...(platform === "mobile" ? { legacyToken: mobileSession.mobileSessionKey } : {}),
    };
  }

  async getCurrentSession(request: Request): Promise<WebSession | null> {
    return this.sessionStore.getSessionFromRequest(request);
  }

  async getSessionRevocation(request: Request): Promise<SessionRevocation | null> {
    return this.sessionStore.getSessionRevocationFromRequest?.(request) ?? null;
  }

  async getCurrentUser(request: Request): Promise<AuthUser | null> {
    return (await this.getCurrentSession(request))?.user ?? null;
  }

  async updateCurrentUserEmail(request: Request, email: string): Promise<void> {
    const session = await this.getCurrentSession(request);
    if (!session) return;
    await this.sessionStore.updateSessionUser?.(session.sessionKey, { ...session.user, email });
  }

  async updateCurrentUserPhotoUrl(request: Request, photoUrl: string): Promise<void> {
    const session = await this.getCurrentSession(request);
    if (!session) {
      return;
    }

    await this.sessionStore.updateSessionUser?.(session.sessionKey, {
      ...session.user,
      photoUrl,
    });
  }

  async getCurrentPermissions(request: Request): Promise<string[] | null> {
    const user = await this.getCurrentUser(request);
    return user?.permissions ?? null;
  }
}
