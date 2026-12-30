import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  timingSafeEqual,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { AuthUser } from "@smsystem/contracts/auth";
import { createClient, type RedisClientType } from "redis";
import { getApiEnv, type ApiEnv } from "@/config/env";
import {
  buildCsrfCookie,
  buildDeviceCookie,
  buildExpiredCookie,
  buildRefreshCookie,
  buildSessionCookie,
  getCookie,
} from "@/http/cookies";
import { getRedisClient } from "@/redis/client";
import { normalizeReservedAuthUser } from "@/services/rbac/reserved-role";

export type SessionPlatform = "web" | "mobile";

export interface WebSession {
  platform?: SessionPlatform;
  sessionId: string;
  sessionKey: string;
  employeeId: string;
  refreshToken: string;
  csrfToken?: string;
  mobileSessionKey: string;
  deviceId: string;
  userAgentHash?: string;
  ipAddressHash?: string;
  user: AuthUser;
  createdAt: string;
}

export interface SessionRevocation {
  reason: "SESSION_REPLACED";
  message: string;
}

interface CreateSessionInput {
  platform?: SessionPlatform;
  user: AuthUser;
  refreshToken: string;
  mobileSessionKey: string;
  deviceId: string;
  userAgent: string | null;
  ipAddress: string | null;
}

export interface SessionStore {
  createSession(input: CreateSessionInput): Promise<WebSession>;
  getSessionFromRequest(request: Request): Promise<WebSession | null>;
  getSessionRevocationFromRequest?(request: Request): Promise<SessionRevocation | null>;
  getActiveSessionByEmployeeId(employeeId: string, platform?: SessionPlatform): Promise<WebSession | null>;
  updateSessionUser?(sessionKey: string, user: AuthUser): Promise<void>;
  deleteSessionByKey(sessionKey: string): Promise<void>;
  deleteActiveSessionByEmployeeId(employeeId: string, revocation?: SessionRevocation, platform?: SessionPlatform): Promise<void>;
  buildLoginCookies(session: WebSession): string[];
  buildLogoutCookies(): string[];
}

function getSessionSigningKey(env: ApiEnv): Buffer {
  return createHash("sha256")
    .update(`session-cookie:${getSessionCryptoKeyMaterial(env)}`)
    .digest();
}

function signSessionKey(sessionKey: string, env: ApiEnv): string {
  return createHmac("sha256", getSessionSigningKey(env))
    .update(sessionKey)
    .digest("base64url");
}

function secureEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function encodeSessionCookieValue(sessionKey: string, env: ApiEnv): string {
  return `v1.${Buffer.from(sessionKey, "utf8").toString("base64url")}.${signSessionKey(sessionKey, env)}`;
}

function decodeSignedSessionCookieValue(value: string, env: ApiEnv): string | null {
  const [version, encodedSessionKey, signature, extra] = value.split(".");
  if (version !== "v1" || !encodedSessionKey || !signature || extra !== undefined) {
    return null;
  }

  const sessionKey = Buffer.from(encodedSessionKey, "base64url").toString("utf8");
  return secureEqual(signature, signSessionKey(sessionKey, env)) ? sessionKey : null;
}

function getSessionCookieValue(request: Request, env: ApiEnv): string | null {
  const cookieValue = getCookie(request, "sm_session");
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    if (cookieValue) return null;
    const bearer = /^Bearer (v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/u.exec(authorization);
    return bearer ? decodeSignedSessionCookieValue(bearer[1], env) : null;
  }
  return cookieValue ? decodeSignedSessionCookieValue(cookieValue, env) : null;
}

function getRevokedSessionKey(sessionKey: string): string {
  return `session-revoked:${sessionKey}`;
}

function createCsrfToken(): string {
  return randomBytes(32).toString("base64url");
}

function getSessionCryptoKeyMaterial(env: ApiEnv): string {
  if (env.REFRESH_TOKEN_ENCRYPTION_KEY) {
    return env.REFRESH_TOKEN_ENCRYPTION_KEY;
  }

  if (env.NODE_ENV === "production") {
    throw new Error("REFRESH_TOKEN_ENCRYPTION_KEY_REQUIRED");
  }

  return "smsystem-dev-refresh-token-key";
}

export function assertSessionCryptoKeyConfigured(env: ApiEnv): void {
  getSessionCryptoKeyMaterial(env);
}

function getRefreshTokenEncryptionKey(env: ApiEnv): Buffer {
  const keyMaterial = getSessionCryptoKeyMaterial(env);
  return createHash("sha256").update(keyMaterial).digest();
}

function encryptRefreshToken(refreshToken: string, env: ApiEnv): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getRefreshTokenEncryptionKey(env), iv);
  const ciphertext = Buffer.concat([
    cipher.update(refreshToken, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    "v1",
    iv.toString("base64url"),
    authTag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decryptRefreshToken(refreshToken: string, env: ApiEnv): string {
  const [version, iv, authTag, ciphertext] = refreshToken.split(".");
  if (version !== "v1" || !iv || !authTag || !ciphertext) {
    return refreshToken;
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    getRefreshTokenEncryptionKey(env),
    Buffer.from(iv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(authTag, "base64url"));

  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export class RedisSessionStore implements SessionStore {
  constructor(
    private readonly clientFactory: () => Promise<RedisClientType> = getRedisClient,
    private readonly env: ApiEnv = getApiEnv(),
  ) {
    assertSessionCryptoKeyConfigured(env);
  }

  async createSession(input: CreateSessionInput): Promise<WebSession> {
    const platform = input.platform ?? "web";
    const normalizedUser = normalizeReservedAuthUser(input.user);
    const sessionId = randomUUID();
    const sessionKey = `session:${normalizedUser.employeeId}:${sessionId}`;
    const createdAt = new Date().toISOString();
    const session: WebSession = {
      platform,
      sessionId,
      sessionKey,
      employeeId: normalizedUser.employeeId,
      refreshToken: input.refreshToken,
      csrfToken: createCsrfToken(),
      mobileSessionKey: input.mobileSessionKey,
      deviceId: input.deviceId,
      user: normalizedUser,
      createdAt,
    };

    const storedSession: WebSession = {
      ...session,
      refreshToken: encryptRefreshToken(session.refreshToken, this.env),
    };

    const client = await this.clientFactory();
    const activePointer = `session-active:${normalizedUser.employeeId}:${platform}`;
    const previousSessionKey = await client.get(activePointer);
    if (previousSessionKey && previousSessionKey !== sessionKey) {
      await client.del(previousSessionKey);
    }

    // Migrate one pre-platform session without removing the other new platform.
    const legacyPointer = `session-active:${normalizedUser.employeeId}`;
    if (!previousSessionKey) {
      const legacySessionKey = await client.get(legacyPointer);
      if (legacySessionKey) {
        const legacyRaw = await client.get(legacySessionKey);
        let legacyPlatform: SessionPlatform | undefined;
        try {
          legacyPlatform = (JSON.parse(legacyRaw ?? "{}").platform as SessionPlatform | undefined);
        } catch {
          legacyPlatform = undefined;
        }
        if (!legacyPlatform || legacyPlatform === platform) {
          await client.del(legacySessionKey);
          await client.del(legacyPointer);
        }
      }
    }

    await client.set(sessionKey, JSON.stringify(storedSession), {
      expiration: { type: "EX", value: this.env.SESSION_TTL_SECONDS },
    });
    await client.set(activePointer, sessionKey, {
      expiration: { type: "EX", value: this.env.SESSION_TTL_SECONDS },
    });

    return session;
  }

  async getSessionFromRequest(request: Request): Promise<WebSession | null> {
    const sessionKey = getSessionCookieValue(request, this.env);
    if (!sessionKey) {
      return null;
    }

    const bearer = /^Bearer\s+/u.test(request.headers.get("authorization") ?? "");
    const requestPlatform: SessionPlatform = bearer ? "mobile" : "web";
    const deviceId = bearer ? request.headers.get("x-sm-device-id") : getCookie(request, "sm_device_id");
    const client = await this.clientFactory();
    const rawSession = await client.get(sessionKey);
    if (!rawSession) {
      return null;
    }

    const session = JSON.parse(rawSession) as WebSession;
    if (!session?.sessionKey || !session.user?.employeeId) {
      return null;
    }

    const sessionPlatform = session.platform ?? (session.deviceId.startsWith("web-") ? "web" : "mobile");
    if (sessionPlatform !== requestPlatform) return null;
    const activeKey = await client.get(`session-active:${session.employeeId}:${sessionPlatform}`);
    const legacyKey = await client.get(`session-active:${session.employeeId}`);
    // A legacy pointer is only a migration fallback; it must not keep an older
    // session alive after a platform-specific session has replaced it.
    if (activeKey ? activeKey !== sessionKey : legacyKey !== sessionKey) return null;

    if (!deviceId || session.deviceId !== deviceId) {
      return null;
    }

    if (bearer && session.user.roleProfile?.mobileEnabled === false) return null;

    return {
      ...session,
      platform: sessionPlatform,
      refreshToken: decryptRefreshToken(session.refreshToken, this.env),
      user: normalizeReservedAuthUser(session.user),
    };
  }

  async getSessionRevocationFromRequest(request: Request): Promise<SessionRevocation | null> {
    const sessionKey = getSessionCookieValue(request, this.env);
    if (!sessionKey) {
      return null;
    }

    const client = await this.clientFactory();
    const rawRevocation = await client.get(getRevokedSessionKey(sessionKey));
    if (!rawRevocation) {
      return null;
    }

    const revocation = JSON.parse(rawRevocation) as SessionRevocation;
    if (revocation.reason !== "SESSION_REPLACED" || !revocation.message) {
      return null;
    }

    return revocation;
  }

  async getActiveSessionByEmployeeId(employeeId: string, platform: SessionPlatform = "web"): Promise<WebSession | null> {
    const client = await this.clientFactory();
    const activeSessionKey = `session-active:${employeeId}:${platform}`;
    const sessionKey = await client.get(activeSessionKey);
    if (!sessionKey) {
      return null;
    }

    const rawSession = await client.get(sessionKey);
    if (!rawSession) {
      await this.deletePointer(activeSessionKey, sessionKey);
      return null;
    }

    const session = JSON.parse(rawSession) as WebSession;
    const storedPlatform = session?.platform ?? (session?.deviceId?.startsWith("web-") ? "web" : "mobile");
    if (!session?.sessionKey || session.employeeId !== employeeId || storedPlatform !== platform) {
      await this.deletePointer(activeSessionKey, sessionKey);
      return null;
    }

    return {
      ...session,
      platform,
      refreshToken: decryptRefreshToken(session.refreshToken, this.env),
      user: normalizeReservedAuthUser(session.user),
    };
  }

  async updateSessionUser(sessionKey: string, user: AuthUser): Promise<void> {
    if (!sessionKey) {
      return;
    }

    const client = await this.clientFactory();
    const rawSession = await client.get(sessionKey);
    if (!rawSession) {
      return;
    }

    const session = JSON.parse(rawSession) as WebSession;
    if (!session?.sessionKey || session.sessionKey !== sessionKey) {
      return;
    }

    const ttlSeconds = await client.ttl(sessionKey);
    const updatedSession: WebSession = {
      ...session,
      user: normalizeReservedAuthUser(user),
    };

    if (ttlSeconds > 0) {
      await client.set(sessionKey, JSON.stringify(updatedSession), {
        expiration: {
          type: "EX",
          value: ttlSeconds,
        },
      });
      return;
    }

    await client.set(sessionKey, JSON.stringify(updatedSession));
  }

  async deleteSessionByKey(sessionKey: string): Promise<void> {
    if (!sessionKey) {
      return;
    }

    const client = await this.clientFactory();
    const rawSession = await client.get(sessionKey);
    await client.del(sessionKey);

    if (!rawSession) {
      return;
    }

    const session = JSON.parse(rawSession) as Partial<WebSession>;
    if (session.employeeId) {
      const activeSessionKey = session.platform
        ? `session-active:${session.employeeId}:${session.platform}` : `session-active:${session.employeeId}`;
      await this.deletePointer(activeSessionKey, sessionKey);
    }
  }

  private async deletePointer(pointer: string, expected: string): Promise<void> {
    const client = await this.clientFactory();
    if (await client.get(pointer) === expected) {
      await client.del(pointer);
    }
  }

  async deleteActiveSessionByEmployeeId(employeeId: string, revocation?: SessionRevocation, platform?: SessionPlatform): Promise<void> {
    const client = await this.clientFactory();
    const pointers = platform ? [`session-active:${employeeId}:${platform}`]
      : [`session-active:${employeeId}:web`, `session-active:${employeeId}:mobile`, `session-active:${employeeId}`];
    for (const pointer of pointers) {
      const current = await client.get(pointer);
      if (current) {
        if (revocation) {
          await client.set(`session-revoked:${current}`, JSON.stringify(revocation), {
            expiration: { type: "EX", value: this.env.SESSION_TTL_SECONDS },
          });
        }
        await client.del(current);
        await client.del(pointer);
      }
    }
  }

  buildLoginCookies(session: WebSession): string[] {
    const csrfToken = session.csrfToken ?? createCsrfToken();

    return [
      buildSessionCookie(encodeSessionCookieValue(session.sessionKey, this.env), this.env),
      buildRefreshCookie(session.refreshToken, this.env),
      buildDeviceCookie(session.deviceId, this.env),
      buildCsrfCookie(csrfToken, this.env),
    ];
  }

  buildLogoutCookies(): string[] {
    return [
      buildExpiredCookie("sm_session", this.env),
      buildExpiredCookie("sm_refresh", this.env),
      buildExpiredCookie("sm_device_id", this.env),
      buildExpiredCookie("sm_csrf", this.env),
    ];
  }
}
