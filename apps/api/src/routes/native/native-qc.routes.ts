import { ZodError } from "zod";
import { permissionCodes } from "@smsystem/permissions";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { errorResponse, withCors } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import { PurchaseQcService, purchaseQcInspectSchema } from "@/services/purchase/purchase-qc.service";
import { PurchaseError } from "@/services/purchase/purchase-policy";
import { InventoryError } from "@/services/inventory/inventory-engine";

type GatewayEnv = Pick<ApiEnv, "SM_LOGIN_BASE_URL" | "SM_LOGIN_INTERNAL_TOKEN" | "SM_QC_BASE_URL">;

export async function handleNativeQcRoute(request: Request, auth: AuthService, service?: PurchaseQcService,
  fetcher: (request: Request) => Promise<Response> = fetch, env: GatewayEnv = getApiEnv()): Promise<Response> {
  const session = await requireSession(request, auth);
  if ("response" in session) return session.response;
  const actor = session.session.user, url = new URL(request.url);
  if (!actor.permissions.includes(permissionCodes.qcView)) return errorResponse(request, "Anda tidak memiliki akses QC.", 403, "FORBIDDEN");
  const mutation = request.method !== "GET", upload = url.pathname === "/sm/qc/upload-ticket";
  if ((mutation || upload) && !actor.permissions.includes(permissionCodes.qcSubmit)) return errorResponse(request, "Anda tidak memiliki izin mengirim hasil QC.", 403, "FORBIDDEN");
  try {
    if (url.pathname.startsWith("/sm/qc/purchase")) {
      if (request.method === "GET" && url.pathname === "/sm/qc/purchase") return withCors(request, Response.json({ success: true, data: await (service ?? new PurchaseQcService()).queue(actor, Object.fromEntries(url.searchParams)) }, { headers: { "Cache-Control": "private, no-store" } }));
      if (request.method === "GET" && url.pathname === "/sm/qc/purchase/detail") return withCors(request, Response.json({ success: true, data: await (service ?? new PurchaseQcService()).detail(actor, Object.fromEntries(url.searchParams)) }, { headers: { "Cache-Control": "private, no-store" } }));
      if (request.method === "POST" && url.pathname === "/sm/qc/purchase/inspect") {
        const body = purchaseQcInspectSchema.parse(await request.json());
        return withCors(request, Response.json({ success: true, data: await (service ?? new PurchaseQcService()).inspect(actor, body) }));
      }
      return errorResponse(request, "Rute QC tidak ditemukan.", 404, "NOT_FOUND");
    }
    const allowed = request.method === "POST" ? url.pathname === "/sm/qc" || /^\/sm\/qc\/v2\/[^/]+$/u.test(url.pathname)
      : request.method === "GET" && ["/sm/qc/monitoring", "/sm/qc/history", "/sm/qc/upload-ticket", "/sm/qc/v2/queue"].includes(url.pathname);
    if (!allowed) return errorResponse(request, "Rute QC tidak ditemukan.", 404, "NOT_FOUND");
    if (!env.SM_LOGIN_INTERNAL_TOKEN) return errorResponse(request, "Koneksi QC belum dikonfigurasi. Hubungi admin.", 503, "QC_GATEWAY_NOT_CONFIGURED");
    const upstream = new URL(url.pathname, env.SM_QC_BASE_URL ?? env.SM_LOGIN_BASE_URL);
    upstream.search = url.search;
    upstream.searchParams.set("userId", actor.employeeId);
    const headers = new Headers({ "X-SM-Internal-Token": env.SM_LOGIN_INTERNAL_TOKEN, "X-SM-Actor-ID": actor.employeeId });
    let body: string | undefined;
    if (mutation) {
      const input: unknown = await request.json();
      if (!input || typeof input !== "object" || Array.isArray(input)) return errorResponse(request, "Data QC tidak valid.", 400, "INVALID_QC_REQUEST");
      body = JSON.stringify({ ...input, userId: actor.employeeId });
      headers.set("Content-Type", "application/json");
    }
    const response = await fetcher(new Request(upstream, { method: request.method, headers, body, signal: AbortSignal.timeout(20_000), redirect: "error" }));
    return withCors(request, new Response(response.body, { status: response.status, headers: { "Content-Type": response.headers.get("content-type") ?? "application/json", "Cache-Control": "private, no-store" } }));
  } catch (error) {
    if (error instanceof ZodError || error instanceof SyntaxError) return errorResponse(request, "Periksa identitas dan jumlah pemeriksaan QC.", 400, "INVALID_QC_REQUEST");
    if (error instanceof PurchaseError || error instanceof InventoryError) return errorResponse(request, error.code, error.status, error.code);
    return errorResponse(request, "QC belum dapat diproses. Coba lagi dengan data yang sama.", 503, "QC_UNAVAILABLE");
  }
}
