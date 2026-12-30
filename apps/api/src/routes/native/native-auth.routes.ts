import { z } from "zod";
import { parseJsonBody } from "@/http/request";
import { errorResponse, withCors } from "@/http/response";
import type { AuthService } from "@/services/auth/auth.service";
import { handleLoginRoute, handleRefreshRoute } from "@/routes/auth/auth.routes";
import { SmLoginAdapterError } from "@/services/auth/sm-login.adapter";

const nativeCredentials = z.object({
  deviceId: z.string().trim().min(8).max(200).regex(/^[A-Za-z0-9_.:-]+$/u),
  employeeId: z.string().trim().min(1).max(50).optional(),
  password: z.string().min(1).max(255).optional(),
  refreshToken: z.string().min(1).max(8192).optional(),
  fcmToken: z.string().max(4096).optional(),
  force: z.boolean().optional(),
}).strict();

export async function handleNativeAuthRoute(request: Request, authService: AuthService): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/auth/logout") {
    const session = await authService.getCurrentSession(request);
    if (!session) return errorResponse(request, "Sesi tidak valid.", 401, "INVALID_SESSION");
    if (!authService.logoutNative) return errorResponse(request, "Native logout belum tersedia.", 503, "NATIVE_AUTH_UNAVAILABLE");
    try {
      await authService.logoutNative(request);
    } catch (error) {
      if (error instanceof SmLoginAdapterError) return errorResponse(request, error.message, error.status, error.errorCode, error.data);
      throw error;
    }
    return withCors(request, Response.json({ success: true, message: "Logout berhasil." }));
  }
  const parsed = await parseJsonBody(request.clone(), nativeCredentials);
  if (!parsed.success) return parsed.response;
  const body = parsed.data;
  const login = path === "/auth/login";
  if (login ? !body.employeeId || !body.password : !body.refreshToken) return errorResponse(request, "Credential tidak lengkap.", 400, "INVALID_REQUEST");
  if (login && !/^Bearer [^\s]+$/u.test(request.headers.get("authorization") ?? "")) return errorResponse(request, "Verifikasi perangkat diperlukan. Buka ulang aplikasi.", 401, "MISSING_TOKEN");
  const headerDeviceId = request.headers.get("x-sm-device-id");
  if (headerDeviceId && headerDeviceId !== body.deviceId) return errorResponse(request, "Identitas perangkat tidak sesuai.", 401, "DEVICE_MISMATCH");
  if (!authService.loginNative || !authService.refreshNative) return errorResponse(request, "Native authentication belum tersedia.", 503, "NATIVE_AUTH_UNAVAILABLE");
  const headers = new Headers(request.headers);
  headers.set("x-sm-device-id", body.deviceId);
  headers.set("cookie", `sm_device_id=${encodeURIComponent(body.deviceId)}${body.refreshToken ? `; sm_refresh=${encodeURIComponent(body.refreshToken)}` : ""}`);
  const nativeRequest = new Request(request.url, { method: "POST", headers,
    body: JSON.stringify({ employeeId: body.employeeId, password: body.password, force: body.force }) });
  const service = Object.create(authService) as AuthService;
  let legacyToken: string | undefined;
  service.login = async (loginRequest, credentials) => {
    const result = await authService.loginNative!(loginRequest, { ...credentials, ...(body.fcmToken === undefined ? {} : { fcmToken: body.fcmToken }) });
    legacyToken = result.legacyToken;
    return result;
  };
  service.refresh = async refreshRequest => {
    const result = await authService.refreshNative!(refreshRequest);
    legacyToken = result.legacyToken;
    return result;
  };
  const response = login ? await handleLoginRoute(nativeRequest, service) : await handleRefreshRoute(nativeRequest, service);
  if (!response.ok) return response;
  const payload = await response.json() as { data: { user: Record<string, unknown> } };
  const cookies = response.headers.getSetCookie();
  const cookie = (name: string) => decodeURIComponent(cookies.find(value => value.startsWith(`${name}=`))?.split(";")[0].slice(name.length + 1) ?? "");
  const token = cookie("sm_session"), refreshToken = cookie("sm_refresh");
  if (!token || !refreshToken || !legacyToken) return errorResponse(request, "Sesi native gagal dibuat.", 500, "NATIVE_AUTH_FAILED");
  const user = payload.data.user;
  return withCors(request, Response.json({ success: true, data: { token, refreshToken, legacyToken, user: { ...user,
    userId: user.employeeId, fullname: user.fullName, division: user.divisionName } } }));
}
