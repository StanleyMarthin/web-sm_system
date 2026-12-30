import { z } from "zod";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { fetchWithTimeout } from "@/http/fetch-with-timeout";

const mobileEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  errorCode: z.string().optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});

const loginSuccessSchema = z.object({
  platform: z.enum(["web", "mobile"]).optional(),
  token: z.string(),
  refreshToken: z.string(),
  user: z.object({
    employeeId: z.string(),
  }),
});

const refreshSuccessSchema = z.object({
  platform: z.enum(["web", "mobile"]).optional(),
  token: z.string(),
  refreshToken: z.string(),
  user: z.object({
    employeeId: z.string(),
  }),
});

export interface LoginWebParams {
  employeeId: string;
  password: string;
  deviceId: string;
  force: boolean;
}

export interface LoginMobileParams extends LoginWebParams {
  fcmToken?: string;
}

export interface RefreshWebParams {
  platform: "web" | "mobile";
  refreshToken: string;
  deviceId: string;
}

export interface MobileAuthSuccess {
  platform?: "web" | "mobile";
  employeeId: string;
  mobileSessionKey: string;
  refreshToken: string;
}

export interface EmployeeSessionBinding {
  platform: "web" | "mobile";
  employeeId: string;
  deviceId: string;
  refreshToken: string;
}

export class SmLoginAdapterError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errorCode: string,
    readonly data: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface SmLoginAdapter {
  loginWeb(params: LoginWebParams): Promise<MobileAuthSuccess>;
  loginMobile(params: LoginMobileParams, tempToken: string): Promise<MobileAuthSuccess>;
  refresh(params: RefreshWebParams): Promise<MobileAuthSuccess>;
  syncEmployeeSessions(employeeIds: readonly string[]): Promise<void>;
  invalidateEmployeeSessions(employeeIds: readonly string[]): Promise<void>;
  assertEmployeeSession(binding: EmployeeSessionBinding): Promise<void>;
  invalidateNativeSession(binding: EmployeeSessionBinding): Promise<void>;
}

async function parseEnvelope(response: Response) {
  const payload = await response.json();
  return mobileEnvelopeSchema.parse(payload);
}

function buildSuccess(payload: z.infer<typeof loginSuccessSchema>, platform: "web" | "mobile"): MobileAuthSuccess {
  return {
    platform: payload.platform ?? platform,
    employeeId: payload.user.employeeId,
    mobileSessionKey: payload.token,
    refreshToken: payload.refreshToken,
  };
}

export class HttpSmLoginAdapter implements SmLoginAdapter {
  constructor(
    private readonly envFactory: () => Pick<ApiEnv, "SM_LOGIN_BASE_URL" | "SM_LOGIN_INTERNAL_TOKEN"> = getApiEnv,
    private readonly fetcher: typeof fetchWithTimeout = fetchWithTimeout,
  ) {}

  private async updateEmployeeSessions(
    operation: "sync" | "invalidate",
    employeeIds: readonly string[],
  ): Promise<void> {
    const uniqueEmployeeIds = [...new Set(employeeIds.map((employeeId) => employeeId.trim().toUpperCase()).filter(Boolean))];
    if (uniqueEmployeeIds.length === 0) {
      return;
    }

    await this.sendInternalSessionCommand(operation, { employeeIds: uniqueEmployeeIds });
  }

  private async sendInternalSessionCommand(operation: "sync" | "invalidate" | "validate" | "invalidate-native", body: object): Promise<void> {
    const env = this.envFactory();
    if (!env.SM_LOGIN_INTERNAL_TOKEN) {
      throw new SmLoginAdapterError(
        "Sinkronisasi sesi belum dikonfigurasi.",
        503,
        "SM_LOGIN_INTERNAL_TOKEN_MISSING",
        {},
      );
    }

    const response = await this.fetcher(`${env.SM_LOGIN_BASE_URL}/api/v1/auth/internal/sessions/${operation}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SM-Internal-Token": env.SM_LOGIN_INTERNAL_TOKEN,
      },
      body: JSON.stringify(body),
    });
    const envelope = await parseEnvelope(response);
    if (!response.ok || !envelope.success) {
      throw new SmLoginAdapterError(
        envelope.message,
        response.status,
        envelope.errorCode ?? "AUTH_SESSION_SYNC_FAILED",
        envelope.data,
      );
    }
  }

  async loginWeb(params: LoginWebParams): Promise<MobileAuthSuccess> {
    const env = this.envFactory();
    const response = await this.fetcher(`${env.SM_LOGIN_BASE_URL}/api/v1/auth/login-web`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(params),
    });

    const envelope = await parseEnvelope(response);
    if (!response.ok || !envelope.success) {
      throw new SmLoginAdapterError(
        envelope.message,
        response.status,
        envelope.errorCode ?? "AUTH_LOGIN_FAILED",
        envelope.data,
      );
    }

    return buildSuccess(loginSuccessSchema.parse(envelope.data), "web");
  }

  async loginMobile(params: LoginMobileParams, tempToken: string): Promise<MobileAuthSuccess> {
    if (!tempToken || /\s/u.test(tempToken)) {
      throw new SmLoginAdapterError("Verifikasi perangkat diperlukan. Buka ulang aplikasi.", 401, "MISSING_TOKEN", {});
    }
    const env = this.envFactory();
    const response = await this.fetcher(`${env.SM_LOGIN_BASE_URL}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tempToken}` },
      body: JSON.stringify(params),
    });
    const envelope = await parseEnvelope(response);
    if (!response.ok || !envelope.success) {
      throw new SmLoginAdapterError(envelope.message, response.status, envelope.errorCode ?? "AUTH_LOGIN_FAILED", envelope.data);
    }
    return buildSuccess(loginSuccessSchema.parse(envelope.data), "mobile");
  }

  async refresh(params: RefreshWebParams): Promise<MobileAuthSuccess> {
    const env = this.envFactory();
    const response = await this.fetcher(`${env.SM_LOGIN_BASE_URL}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(params),
    });

    const envelope = await parseEnvelope(response);
    if (!response.ok || !envelope.success) {
      throw new SmLoginAdapterError(
        envelope.message,
        response.status,
        envelope.errorCode ?? "AUTH_REFRESH_FAILED",
        envelope.data,
      );
    }

    return buildSuccess(refreshSuccessSchema.parse(envelope.data), params.platform);
  }

  async syncEmployeeSessions(employeeIds: readonly string[]): Promise<void> {
    await this.updateEmployeeSessions("sync", employeeIds);
  }

  async invalidateEmployeeSessions(employeeIds: readonly string[]): Promise<void> {
    await this.updateEmployeeSessions("invalidate", employeeIds);
  }

  async assertEmployeeSession(binding: EmployeeSessionBinding): Promise<void> {
    await this.sendInternalSessionCommand("validate", binding);
  }

  async invalidateNativeSession(binding: EmployeeSessionBinding): Promise<void> {
    await this.sendInternalSessionCommand("invalidate-native", binding);
  }
}
