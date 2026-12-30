import { z, ZodError } from "zod";
import { errorResponse, successResponse } from "@/http/response";
import { parseJsonBody } from "@/http/request";
import { requireSession } from "@/middleware/auth.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import { approvalReferenceSchema, canApproveStage, type ApprovalCoordinator, type ApprovalRun } from "@/services/approval/approval.service";

const decisionSchema = z.object({ decision: z.enum(["APPROVED", "REJECTED"]), input: z.unknown().optional() }).strict();

export async function handleApprovalRoute(request: Request, authService: AuthService, coordinator: ApprovalCoordinator | (() => ApprovalCoordinator)): Promise<Response> {
  const authenticated = await requireSession(request, authService);
  if ("response" in authenticated) return authenticated.response;
  const actor = authenticated.session.user;
  const approvals = typeof coordinator === "function" ? coordinator() : coordinator;
  const present = (run: ApprovalRun) => ({ ...run, canDecide: run.status === "PENDING"
    && !!run.policy.stages[run.stageIndex] && canApproveStage(actor, run.policy.stages[run.stageIndex], run.makerId, run.policy.makerChecker),
    canReplay: run.status === "FINALIZING" && run.finalizerId === actor.employeeId });
  const url = new URL(request.url);
  try {
    if (request.method === "POST" && url.pathname === "/api/approval/runs/start") {
      const body = await parseJsonBody(request, approvalReferenceSchema);
      if (!body.success) return body.response;
      return successResponse(request, "Approval diajukan.", present(await approvals.start(body.data, actor)));
    }
    if (request.method === "GET" && url.pathname === "/api/approval/status") {
      const reference = approvalReferenceSchema.parse(Object.fromEntries(url.searchParams));
      return successResponse(request, "Status approval.", await approvals.statusForSubject(reference, actor));
    }
    const match = /^\/api\/approval\/runs\/([a-f0-9]{64})(\/decisions)?$/u.exec(url.pathname);
    if (match && request.method === "GET" && !match[2]) return successResponse(request, "Approval runtime.", present(await approvals.get(match[1], actor)));
    if (match && request.method === "POST" && match[2]) {
      const body = await parseJsonBody(request, decisionSchema);
      if (!body.success) return body.response;
      return successResponse(request, "Keputusan approval diproses.", present(await approvals.decide(match[1], actor, body.data.decision, body.data.input)));
    }
    return errorResponse(request, "Route tidak ditemukan.", 404, "NOT_FOUND");
  } catch (error) {
    if (error instanceof ZodError) return errorResponse(request, "Referensi approval tidak valid.", 400, "INVALID_APPROVAL_REFERENCE");
    const code = error instanceof Error ? error.message : "INTERNAL_ERROR";
    if (error instanceof Error && "status" in error && error.status === 403) return errorResponse(request, "Akses approval ditolak.", 403, code);
    if(code==="APPROVAL_ACTOR_REVOKED")return errorResponse(request,"Kewenangan approval telah berubah.",403,code);
    if (code.endsWith("_FORBIDDEN")) return errorResponse(request, "Akses approval ditolak.", 403, code);
    if (code.endsWith("_NOT_FOUND")) return errorResponse(request, "Dokumen tidak ditemukan.", 404, code);
    if (/^(APPROVAL_|INVALID_APPROVAL_|IDEMPOTENCY_|OPERATION_)/u.test(code)) return errorResponse(request, "Approval belum dapat diproses. Muat ulang status atau periksa kebijakan dokumen.", 409, code);
    throw error;
  }
}
