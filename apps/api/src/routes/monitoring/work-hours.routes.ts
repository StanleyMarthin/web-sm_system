import { z } from "zod";
import { deleteWorkHoursControlSchema, saveWorkHoursControlSchema, workHoursDateSchema } from "@smsystem/contracts/monitoring";
import { permissionCodes } from "@smsystem/permissions";
import { errorResponse, successResponse } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import type { WorkHoursService } from "@/services/monitoring/work-hours.service";
import { canManageWorkHours, WorkHoursError } from "@/repositories/monitoring/work-hours.repo";

async function authorize(request: Request, auth: AuthService, write = false) {
  const result = await requireSession(request, auth);
  if ("response" in result) return result;
  if (!result.session.user.permissions.includes(permissionCodes.listCarProgress) || (write && !canManageWorkHours(result.session))) {
    return { response: errorResponse(request, "Anda tidak memiliki akses jam karyawan ini.", 403, "WORK_HOURS_FORBIDDEN") };
  }
  return result;
}

function failure(request: Request, error: unknown) {
  if (error instanceof z.ZodError || error instanceof SyntaxError) return errorResponse(request, error instanceof z.ZodError ? error.issues[0]?.message ?? "Data tidak valid." : "Data JSON tidak valid.", 400, "WORK_HOURS_INVALID_INPUT");
  if (error instanceof WorkHoursError) return errorResponse(request, error.message, error.status, error.code);
  return errorResponse(request, "Jam karyawan belum bisa diproses. Coba lagi.", 500, "WORK_HOURS_FAILED");
}

export async function handleWorkHoursRoute(request: Request, auth: AuthService, service: WorkHoursService) {
  const result = await authorize(request, auth);
  if ("response" in result) return result.response;
  try {
    const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const date = workHoursDateSchema.parse(new URL(request.url).searchParams.get("date") ?? today);
    return successResponse(request, "Jam karyawan berhasil dimuat.", await service.getMetadata(result.session, date));
  } catch (error) { return failure(request, error); }
}

export async function handleMonitoringHistoryRoute(request: Request, auth: AuthService, service: WorkHoursService) {
  const result = await authorize(request, auth);
  if ("response" in result) return result.response;
  try {
    const planId = z.string().trim().min(1).max(100).parse(new URL(request.url).searchParams.get("planId"));
    return successResponse(request, "Riwayat monitoring berhasil dimuat.", { entries: await service.getMonitoringHistory(result.session, planId) });
  } catch (error) { return failure(request, error); }
}

export async function handleWorkHoursControlSaveRoute(request: Request, auth: AuthService, service: WorkHoursService) {
  const result = await authorize(request, auth, true);
  if ("response" in result) return result.response;
  try {
    const input = saveWorkHoursControlSchema.parse(await request.json());
    return successResponse(request, "Total jam harian disimpan.", { control: await service.saveControl(result.session, input) });
  } catch (error) { return failure(request, error); }
}

export async function handleWorkHoursControlDeleteRoute(request: Request, id: string, auth: AuthService, service: WorkHoursService) {
  const result = await authorize(request, auth, true);
  if ("response" in result) return result.response;
  try {
    const { expectedVersion } = deleteWorkHoursControlSchema.parse(await request.json());
    await service.deleteControl(result.session, id, expectedVersion);
    return successResponse(request, "Catatan jam kontrol dihapus. Jam jobdesc tetap tersimpan.", {});
  } catch (error) { return failure(request, error); }
}
