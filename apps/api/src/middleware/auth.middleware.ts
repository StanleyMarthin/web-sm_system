import type { AuthService } from "@/services/auth/auth.service";
import { errorResponse } from "@/http/response";
import type { WebSession } from "@/services/auth/session.service";

export async function requireSession(
  request: Request,
  authService: AuthService,
): Promise<{ session: WebSession } | { response: Response }> {
  const session = await authService.getCurrentSession(request);
  if (!session) {
    const revocation = await authService.getSessionRevocation?.(request);
    if (revocation) {
      return {
        response: errorResponse(
          request,
          revocation.message,
          401,
          revocation.reason,
        ),
      };
    }

    return {
      response: errorResponse(
        request,
        "Sesi tidak valid atau sudah berakhir.",
        401,
        "INVALID_SESSION",
      ),
    };
  }

  const native = request.headers.has("authorization");
  if (native && session.user.roleProfile?.mobileEnabled === false) {
    return { response: errorResponse(request, "Role ini tidak diaktifkan untuk Mobile.", 403, "MOBILE_ACCESS_DISABLED") };
  }
  if (!native && session.user.roleProfile?.webEnabled === false) {
    return { response: errorResponse(request, "Role ini tidak diaktifkan untuk Web.", 403, "WEB_ACCESS_DISABLED") };
  }

  return { session };
}
