import { canCorrectJobActual, permissionCodes } from "@smsystem/permissions";
import { getApiEnv } from "@/config/env";
import { errorResponse, withCors } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import type { AuthService } from "@/services/auth/auth.service";

const DEFAULT_JOB_PLAN_RUNTIME_BASE_URL = "http://108.136.189.225:8083";

type Fetcher = typeof fetch;

function baseUrl(input?: string) {
  return (input?.trim() || getApiEnv().JOB_PLAN_RUNTIME_BASE_URL || DEFAULT_JOB_PLAN_RUNTIME_BASE_URL).replace(/\/$/u, "");
}

async function bodyWithSessionUser(request: Request, userId: string) {
  if (request.method === "GET" || request.method === "HEAD") return undefined;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    throw new Error("INVALID_JSON");
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("INVALID_PAYLOAD");
  }

  return JSON.stringify({
    ...payload,
    userId,
  });
}

function hasJobPlanRuntimeAccess(permissions: readonly string[]) {
  return (
    permissions.includes(permissionCodes.createTask) ||
    permissions.includes(permissionCodes.taskCheckpoint) ||
    permissions.includes(permissionCodes.taskSubmit) ||
    permissions.includes(permissionCodes.taskBreak) ||
    permissions.includes(permissionCodes.taskPending) ||
    permissions.includes(permissionCodes.listCarProgress) ||
    permissions.includes(permissionCodes.unitDetailView) ||
    permissions.includes(permissionCodes.updatePlan) ||
    permissions.includes(permissionCodes.taskExecute) ||
    permissions.includes(permissionCodes.taskView) ||
    permissions.includes(permissionCodes.reviewTask)
  );
}

export async function handleJobPlanRuntimeProxyRoute(
  request: Request,
  path: string,
  authService: AuthService,
  fetcher: Fetcher = fetch,
  upstreamBaseUrl?: string,
): Promise<Response> {
  const sessionResult = await requireSession(request, authService);
  if ("response" in sessionResult) return sessionResult.response;

  const user = sessionResult.session.user;
  if (!hasJobPlanRuntimeAccess(user.permissions)) {
    return errorResponse(request, "Anda belum memiliki akses Job Plan.", 403, "JOB_PLAN_FORBIDDEN");
  }

  const url = new URL(request.url);
  if (request.method === "GET" || request.method === "HEAD") {
    url.searchParams.set("userId", user.employeeId);
  } else {
    url.searchParams.delete("userId");
  }
  const upstreamPath = path ? `/${path.replace(/^\/+/u, "")}` : "";
  const upstreamUrl = `${baseUrl(upstreamBaseUrl)}/sm/job-plans/v2${upstreamPath}${url.search}`;

  let body: BodyInit | undefined;
  try {
    body = await bodyWithSessionUser(request, user.employeeId);
  } catch (error) {
    const code = error instanceof Error ? error.message : "INVALID_JSON";
    return errorResponse(
      request,
      code === "INVALID_PAYLOAD" ? "Payload request tidak valid." : "Request body tidak valid.",
      400,
      code,
    );
  }

  if (body) {
    const payload = JSON.parse(String(body)) as Record<string, unknown>;
    const has = (...codes: string[]) => codes.some(code => user.permissions.includes(code));
    const create = has(permissionCodes.createTask);
    const selfRequest = has(permissionCodes.taskExecute, permissionCodes.taskSubmit);
    const action = String(payload.action ?? "").trim().toLowerCase();
    let permitted = false;
    if (!path) permitted = create || (payload.urgent === true && selfRequest);
    else if (path.endsWith("/recap")) permitted = has(permissionCodes.taskCheckpoint) && has(permissionCodes.listCarProgress);
    else if (/\/(monitor|validate|manual-execution)$/u.test(path)) permitted = has(permissionCodes.taskCheckpoint);
    else if (path.endsWith("/execution")) {
      const code = {start: permissionCodes.taskExecute, resume: permissionCodes.taskExecute,
        hold: permissionCodes.taskBreak, finish: permissionCodes.taskSubmit}[action];
      permitted = Boolean(code && has(code));
      if (action === "finish" && ["pending", "cancel"].includes(String(payload.status ?? "").trim().toLowerCase())) {
        permitted = permitted && has(permissionCodes.taskPending);
      }
    } else if (/^drafts\/[^/]+\/cancel$/u.test(path)) permitted = create || selfRequest;
    else if (request.method === "PUT" && !path.includes("/")) {
      permitted = ["approve", "correct", "reject"].includes(action)
        ? has(permissionCodes.reviewTask) : create || selfRequest;
    }
    if (payload.correctActual === true && (!path.endsWith("/monitor") || !canCorrectJobActual(user.roleName, user.permissions))) permitted = false;
    if (!permitted) return errorResponse(request, "Permission tidak tersedia untuk tindakan Job Plan ini.", 403, "JOB_PLAN_FORBIDDEN");
  }

  const upstream = await fetcher(upstreamUrl, {
    method: request.method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body,
  });

  return withCors(
    request,
    new Response(await upstream.text(), {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") ?? "application/json",
      },
    }),
  );
}
