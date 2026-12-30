import { parseGridFilterToken, parseGridQueryParams } from "@smsystem/contracts/grid";
import {
  countdownCreateRequestSchema,
  countdownBatchCreateRequestSchema,
  countdownRevisionDecisionSchema,
  countdownRevisionRequestSchema,
  countdownStatusSchema,
  countdownTaskCategorySchema,
  countdownUpdateRequestSchema,
  countdownTargetReductionSchema,
} from "@smsystem/contracts/countdown";
import { permissionCodes } from "@smsystem/permissions";
import { errorResponse, successResponse, withCors } from "@/http/response";
import { parseJsonBody } from "@/http/request";
import { requireSession } from "@/middleware/auth.middleware";
import { requireAnyPermission, requirePermission } from "@/middleware/permission.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import { canCreateCountdown, countdownCapabilities, type CountdownService } from "@/services/countdown/countdown.service";
import type { WebSession } from "@/services/auth/session.service";

function canManageCountdown(session: WebSession): boolean {
  return (
    session.user.scope.canViewAllUnits &&
    session.user.permissions.includes(permissionCodes.countdownUpdate)
  );
}

async function requireViewCountdownSession(
  request: Request,
  authService: AuthService,
) {
  const sessionResult = await requireSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult;
  }

  const permissionResult = requirePermission(
    request,
    sessionResult.session,
    permissionCodes.viewCountdown,
  );
  if ("response" in permissionResult) {
    return permissionResult;
  }

  return { session: sessionResult.session };
}

async function requireManageCountdownSession(
  request: Request,
  authService: AuthService,
  permissionCode: string,
) {
  const sessionResult = await requireSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult;
  }

  if (!sessionResult.session.user.scope.canViewAllUnits || !sessionResult.session.user.permissions.includes(permissionCode)) {
    return {
      response: errorResponse(
        request,
        "Aksi pengelolaan countdown memerlukan akses perencanaan global.",
        403,
        "COUNTDOWN_MANAGE_FORBIDDEN",
      ),
    };
  }

  return { session: sessionResult.session };
}

function mapCountdownError(request: Request, error: unknown): Response {
  if (error instanceof Error) {
    if (error.message === "OPERATION_CONFLICT") return errorResponse(request, "Isian pengajuan berbeda dari percobaan sebelumnya. Muat ulang sebelum mengirim kembali.", 409, error.message);
    if (error.message === "INVALID_FILTER_FIELD") return errorResponse(request, "Kolom filter tidak valid.", 400, error.message);
    if (error.message === "COUNTDOWN_REVISION_REQUIRED") return errorResponse(request, "Target awal tetap disimpan. Gunakan pengajuan revisi atau pemangkasan untuk mengubah target jam.", 409, error.message);
    if (error.message === "COUNTDOWN_MONITORING_NOT_IN_PROGRESS") return errorResponse(request, "Pengajuan dari Monitoring hanya tersedia untuk pekerjaan yang sedang berjalan.", 409, error.message);
    if (error.message === "COUNTDOWN_MONITORING_CONTEXT_INVALID") return errorResponse(request, "Pekerjaan monitoring tidak sesuai Countdown yang dipilih.", 400, error.message);
    if (error.message === "COUNTDOWN_BALANCE_SYNC_PENDING") return errorResponse(request,
      "Target sudah tersimpan. Sinkronisasi saldo Tugas tertunda; coba simpan kembali dengan isian yang sama.", 503, error.message,
      (error as Error & { data?: Record<string, unknown> }).data);
    if (error.message === "COUNTDOWN_TARGET_PARTIAL") return errorResponse(request,
      "Jam Plan sudah direvisi. Pemangkasan Countdown belum tersimpan; coba simpan kembali dengan isian yang sama.", 409, error.message,
      (error as Error & { data?: Record<string, unknown> }).data);
    if (["COUNTDOWN_STALE_TARGET", "COUNTDOWN_PLAN_STALE", "COUNTDOWN_COMMAND_CONFLICT"].includes(error.message)) return errorResponse(request, "Target atau Plan sudah berubah. Muat ulang sebelum menyimpan revisi.", 409, error.message);
    if (["COUNTDOWN_REDUCTION_INVALID", "COUNTDOWN_PLAN_MISMATCH"].includes(error.message)) return errorResponse(request, "Sisa waktu baru atau Plan yang dipilih tidak sesuai.", 400, error.message);
    if (error.message === "COUNTDOWN_PLAN_UNAVAILABLE") return errorResponse(request, "Layanan Plan belum bisa dihubungi. Isian revisi belum dihapus.", 503, error.message);
    if (error.message === "COUNTDOWN_PLAN_REDUCTION_FAILED") return errorResponse(request, "Jam Plan belum dapat direvisi. Muat ulang Plan dan periksa tahap persetujuannya.", 409, error.message);
    if (error.message === "UNIT_ON_HOLD") return errorResponse(request, "Unit sedang HOLD. Jobdesc baru tidak dapat dibuat.", 409, "UNIT_ON_HOLD");
    if (error.message === "SCOPE_FORBIDDEN") {
      return errorResponse(
        request,
        "Akses countdown di luar scope user aktif.",
        403,
        "SCOPE_FORBIDDEN",
      );
    }

    if (error.message === "COUNTDOWN_REVISION_FORBIDDEN") {
      return errorResponse(request, "Akses proses revisi ditolak.", 403, "COUNTDOWN_REVISION_FORBIDDEN");
    }

    if (
      error.message === "COUNTDOWN_NOT_FOUND" ||
      error.message === "COUNTDOWN_CAR_NOT_FOUND" ||
      error.message === "COUNTDOWN_DIVISION_NOT_FOUND" ||
      error.message === "COUNTDOWN_PANEL_NOT_FOUND" ||
      error.message === "COUNTDOWN_JOB_TYPE_NOT_FOUND" ||
      error.message === "COUNTDOWN_PREREQUISITE_NOT_FOUND" ||
      error.message === "COUNTDOWN_REF_WO_NOT_FOUND"
    ) {
      return errorResponse(request, "Countdown tidak ditemukan.", 404, "COUNTDOWN_NOT_FOUND");
    }


    if (
      error.message === "COUNTDOWN_REVISION_STATUS_INVALID" ||
      error.message === "COUNTDOWN_REVISION_ALREADY_REQUESTED"
    ) {
      return errorResponse(request, "Status pengajuan revisi tidak valid.", 400, error.message);
    }

    if (error.message === "COUNTDOWN_UNIT_BUDGET_NOT_FOUND") {
      return errorResponse(
        request,
        "Anggaran unit belum tersedia. Atur anggaran sebelum persetujuan MO.",
        409,
        error.message,
      );
    }

    if (
      error.message === "COUNTDOWN_IMPORT_FILE_INVALID" ||
      error.message === "COUNTDOWN_CAR_REQUIRED" ||
      error.message === "COUNTDOWN_DIVISION_REQUIRED" ||
      error.message === "COUNTDOWN_SECTION_REQUIRED" ||
      error.message === "COUNTDOWN_TARGET_HOURS_INVALID" ||
      error.message === "COUNTDOWN_DEADLINE_INVALID" ||
      error.message === "COUNTDOWN_TASK_CATEGORY_INVALID" ||
      error.message === "COUNTDOWN_STATUS_INVALID" ||
      error.message === "COUNTDOWN_PANEL_INVALID" ||
      error.message === "COUNTDOWN_FINDING_INVALID"
    ) {
      return errorResponse(
        request,
        "Payload countdown tidak valid.",
        400,
        "COUNTDOWN_INVALID_PAYLOAD",
      );
    }
  }

  return errorResponse(
    request,
    "Terjadi kesalahan internal pada countdown module.",
    500,
    "COUNTDOWN_MODULE_FAILED",
  );
}

export async function handleCountdownListRoute(
  request: Request,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireViewCountdownSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const filterTokens = new URL(request.url).searchParams.getAll("filter");
    if (filterTokens.some(token => /^[^:]+:(in|notIn):/u.test(token) && !parseGridFilterToken(token))) return errorResponse(request, "Pilihan filter tidak valid.", 400, "INVALID_FILTER_VALUES");
    const query = parseGridQueryParams(new URL(request.url).searchParams);
    const url = new URL(request.url);
    const field = url.searchParams.get("filterValues");
    if (field !== null) {
      const search = url.searchParams.get("valueSearch") ?? "";
      if (field.length > 50 || search.length > 100 || !countdownService.filterValues) return errorResponse(request, "Permintaan daftar nilai tidak valid.", 400, "INVALID_FILTER_FIELD");
      return withCors(request, Response.json({ success: true, message: "Daftar nilai filter", data: await countdownService.filterValues(sessionResult.session, query, field, search) }));
    }
    const result = await countdownService.list(sessionResult.session, query);

    return withCors(
      request,
      Response.json({
        success: true,
        message: "Countdown board ready",
        data: result.data,
        references: result.references,
        canManage: result.canManage,
        ...countdownCapabilities(sessionResult.session),
        meta: result.meta,
        query: result.query,
      }),
    );
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownDetailRoute(
  request: Request,
  countdownId: string,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireViewCountdownSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const countdown = await countdownService.detail(sessionResult.session, countdownId);
    if (!countdown) {
      return errorResponse(
        request,
        "Countdown tidak ditemukan.",
        404,
        "COUNTDOWN_NOT_FOUND",
      );
    }

    const { canRequestRevision, canApproveRevision, canApproveMoRevision, canReduceTarget, ...countdownData } = countdown;
    return withCors(
      request,
      Response.json({
        success: true,
        message: "Countdown detail ready",
        data: {
          countdown: countdownData,
        },
        canManage: canManageCountdown(sessionResult.session),
        ...countdownCapabilities(sessionResult.session),
        canRequestRevision,
        canApproveRevision,
        canApproveMoRevision,
        canReduceTarget,
      }),
    );
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownRevisionRequestRoute(
  request: Request,
  countdownId: string,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireViewCountdownSession(request, authService);
  if ("response" in sessionResult) return sessionResult.response;
  const permissionResult = requirePermission(request, sessionResult.session, permissionCodes.countdownRequestRevision);
  if ("response" in permissionResult) return permissionResult.response;
  const body = await parseJsonBody(request, countdownRevisionRequestSchema);
  if (!body.success) return body.response;
  try {
    const revision = await countdownService.requestRevision(sessionResult.session, countdownId, body.data);
    return successResponse(request, "Pengajuan revisi berhasil dikirim.", { revision });
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownTargetReductionContextRoute(request: Request, countdownId: string, authService: AuthService, countdownService: CountdownService): Promise<Response> {
  const session = await requireSession(request, authService);
  if ("response" in session) return session.response;
  const permission = requirePermission(request, session.session, permissionCodes.countdownReduceTarget);
  if ("response" in permission) return permission.response;
  try {
    const detail = await countdownService.detail(session.session, countdownId);
    if (!detail) return errorResponse(request, "Countdown tidak ditemukan.", 404, "COUNTDOWN_NOT_FOUND");
    const { countdownId: id, carId, divisionId, panelName, sectionName, jobTypeName, status,
      targetHoursInitial, timeExtensionHours, targetHoursRevised, totalActualHours, remainingHours } = detail;
    return successResponse(request, "Konteks pemangkasan target siap.", {
      countdown: { countdownId: id, carId, divisionId, panelName, sectionName, jobTypeName, status,
        targetHoursInitial, timeExtensionHours, targetHoursRevised, totalActualHours, remainingHours },
      canReduceTarget: detail.canReduceTarget,
    });
  } catch (error) { return mapCountdownError(request, error); }
}

export async function handleCountdownTargetReductionRoute(request: Request, countdownId: string, authService: AuthService, countdownService: CountdownService): Promise<Response> {
  const session = await requireSession(request, authService);
  if ("response" in session) return session.response;
  const permission = requirePermission(request, session.session, permissionCodes.countdownReduceTarget);
  if ("response" in permission) return permission.response;
  const body = await parseJsonBody(request, countdownTargetReductionSchema);
  if (!body.success) return body.response;
  try {
    const reduction = await countdownService.reduceTarget(session.session, countdownId, body.data);
    return successResponse(request, "Target Countdown berhasil dipangkas.", { reduction });
  } catch (error) { return mapCountdownError(request, error); }
}

export async function handleCountdownRevisionApprovalRoute(
  request: Request,
  countdownId: string,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireViewCountdownSession(request, authService);
  if ("response" in sessionResult) return sessionResult.response;
  const permissionResult = requireAnyPermission(request, sessionResult.session, [permissionCodes.countdownSubmitApproval, permissionCodes.countdownApproveRevisionFinal]);
  if ("response" in permissionResult) return permissionResult.response;
  const body = await parseJsonBody(request, countdownRevisionDecisionSchema);
  if (!body.success) return body.response;
  try {
    const revision = await countdownService.decideRevision(sessionResult.session, countdownId, body.data);
    return successResponse(request, "Keputusan revisi berhasil diproses.", { revision });
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownTemplateRoute(
  request: Request,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireViewCountdownSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  const access = requireAnyPermission(request, sessionResult.session, [permissionCodes.countdownImport]);
  if ("response" in access) return access.response;

  try {
    const workbook = await countdownService.buildTemplateWorkbook();

    return withCors(
      request,
      new Response(
        new Blob([Uint8Array.from(workbook)], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        {
          status: 200,
          headers: {
            "Content-Type":
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": 'attachment; filename="countdown-template.xlsx"',
          },
        },
      ),
    );
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownDownloadRoute(
  request: Request,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireViewCountdownSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  const access = requireAnyPermission(request, sessionResult.session, [permissionCodes.countdownExport]);
  if ("response" in access) return access.response;

  const searchParams = new URL(request.url).searchParams;
  const unitId = searchParams.get("unitId")?.trim();
  if (!unitId) {
    return errorResponse(request, "unitId wajib diisi.", 400, "COUNTDOWN_UNIT_REQUIRED");
  }
  const divisionId = searchParams.get("divisionId")?.trim();
  if (
    divisionId &&
    (!/^\d+$/u.test(divisionId) || !Number.isSafeInteger(Number(divisionId)) || Number(divisionId) <= 0)
  ) {
    return errorResponse(request, "divisionId tidak valid.", 400, "COUNTDOWN_DIVISION_INVALID");
  }
  const statusValue = searchParams.get("status")?.trim();
  const status = statusValue ? countdownStatusSchema.safeParse(statusValue) : null;
  if (status && !status.success) {
    return errorResponse(request, "status tidak valid.", 400, "COUNTDOWN_STATUS_INVALID");
  }
  const categoryValue = searchParams.get("taskCategory")?.trim();
  const category = categoryValue ? countdownTaskCategorySchema.safeParse(categoryValue) : null;
  if (category && !category.success) return errorResponse(request, "Asal pekerjaan tidak valid.", 400, "COUNTDOWN_CATEGORY_INVALID");

  try {
    const workbook = await countdownService.download(sessionResult.session, {
      unitId,
      ...(divisionId ? { divisionId } : {}),
      ...(status?.success ? { status: status.data } : {}),
      ...(category?.success ? { taskCategory: category.data } : {}),
    });
    return withCors(
      request,
      new Response(new Uint8Array(workbook).buffer, {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="countdown-${unitId.replace(/[^a-zA-Z0-9_-]/gu, "_")}.xlsx"`,
        },
      }),
    );
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownBatchCreateRoute(request: Request, authService: AuthService, countdownService: CountdownService): Promise<Response> {
  const session = await requireSession(request, authService);
  if ("response" in session) return session.response;
  if (!canCreateCountdown(session.session)) return errorResponse(request, "Anda tidak memiliki izin membuat Countdown.", 403, "COUNTDOWN_CREATE_FORBIDDEN");
  const parsed = await parseJsonBody(request, countdownBatchCreateRequestSchema);
  if (!parsed.success) return parsed.response;
  try {
    const countdownIds = await countdownService.createBatch(session.session, parsed.data);
    return withCors(request, Response.json({ success: true, message: `${countdownIds.length} Countdown berhasil dibuat.`, data: { countdownIds } }, { status: 201 }));
  } catch (error) { return mapCountdownError(request, error); }
}

export async function handleCountdownCreateRoute(
  request: Request,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }
  if (!canCreateCountdown(sessionResult.session)) {
    return errorResponse(request, "Anda tidak memiliki izin membuat Countdown.", 403, "COUNTDOWN_CREATE_FORBIDDEN");
  }

  const parsedBody = await parseJsonBody(request, countdownCreateRequestSchema);
  if (!parsedBody.success) {
    return parsedBody.response;
  }

  try {
    const countdown = await countdownService.create(sessionResult.session, parsedBody.data);
    return withCors(
      request,
      Response.json(
        {
          success: true,
          message: "Countdown berhasil dibuat.",
          data: {
            countdown,
          },
          canManage: canManageCountdown(sessionResult.session),
          ...countdownCapabilities(sessionResult.session),
          canCreate: true,
        },
        { status: 201 },
      ),
    );
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownUpdateRoute(
  request: Request,
  countdownId: string,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireManageCountdownSession(request, authService, permissionCodes.countdownUpdate);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  const parsedBody = await parseJsonBody(request, countdownUpdateRequestSchema);
  if (!parsedBody.success) {
    return parsedBody.response;
  }

  try {
    const countdown = await countdownService.update(
      sessionResult.session,
      countdownId,
      parsedBody.data,
    );
    if (!countdown) {
      return errorResponse(
        request,
        "Countdown tidak ditemukan.",
        404,
        "COUNTDOWN_NOT_FOUND",
      );
    }

    return withCors(
      request,
      Response.json({
        success: true,
        message: "Countdown berhasil diperbarui.",
        data: {
          countdown,
        },
        canManage: true,
      }),
    );
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownDeleteRoute(
  request: Request,
  countdownId: string,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireManageCountdownSession(request, authService, permissionCodes.countdownDelete);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const deleted = await countdownService.remove(sessionResult.session, countdownId);
    if (!deleted) {
      return errorResponse(
        request,
        "Countdown tidak ditemukan.",
        404,
        "COUNTDOWN_NOT_FOUND",
      );
    }

    return withCors(
      request,
      Response.json({
        success: true,
        message: "Countdown berhasil dihapus.",
        data: {
          countdownId,
        },
        canManage: true,
      }),
    );
  } catch (error) {
    return mapCountdownError(request, error);
  }
}

export async function handleCountdownImportRoute(
  request: Request,
  authService: AuthService,
  countdownService: CountdownService,
): Promise<Response> {
  const sessionResult = await requireManageCountdownSession(request, authService, permissionCodes.countdownImport);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  let file: File | null = null;
  let unitId = "";

  try {
    const formData = await request.formData();
    unitId = String(formData.get("unitId") ?? "").trim();
    const candidate = formData.get("file");
    if (candidate instanceof File) {
      file = candidate;
    }
  } catch {
    return errorResponse(
      request,
      "Payload upload tidak valid.",
      400,
      "INVALID_UPLOAD_PAYLOAD",
    );
  }

  if (!unitId) {
    return errorResponse(request, "unitId wajib diisi.", 400, "COUNTDOWN_UNIT_REQUIRED");
  }

  if (!file) {
    return errorResponse(
      request,
      "File upload wajib diisi pada field 'file'.",
      400,
      "FILE_REQUIRED",
    );
  }

  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    return errorResponse(
      request,
      "File import harus berformat .xlsx.",
      400,
      "COUNTDOWN_IMPORT_FILE_INVALID",
    );
  }

  if (file.size <= 0) {
    return errorResponse(
      request,
      "File upload kosong.",
      400,
      "FILE_EMPTY",
    );
  }

  if (file.size > 10 * 1024 * 1024) {
    return errorResponse(
      request,
      "Ukuran file maksimal 10MB.",
      413,
      "FILE_TOO_LARGE",
    );
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const result = await countdownService.importWorkbook(
      sessionResult.session,
      file.name,
      new Uint8Array(arrayBuffer),
      unitId,
    );

    return successResponse(
      request,
      "Import countdown selesai diproses.",
      result,
      { status: 201 },
    );
  } catch (error) {
    return mapCountdownError(request, error);
  }
}
