import { createPanelMediaRequestSchema } from "@smsystem/contracts/panel-media";
import { permissionCodes } from "@smsystem/permissions";
import { parseJsonBody } from "@/http/request";
import { errorResponse, successResponse } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import { requireAnyPermission, requirePermission } from "@/middleware/permission.middleware";
import { MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES, normalizeAllowedGalleryMediaContentType, parseGalleryMediaContentLength } from "@/security/upload-ticket";
import type { AuthService } from "@/services/auth/auth.service";
import type { PanelMediaService } from "@/services/units/panel-media.service";

function mapError(request: Request, error: unknown) {
  const code = error instanceof Error ? error.message : "PANEL_MEDIA_FAILED";
  if (code === "FORBIDDEN") return errorResponse(request, "Tidak memiliki izin untuk proses ini.", 403, code);
  if (code === "PANEL_MEDIA_NOT_FOUND") return errorResponse(request, "Panel atau proses tujuan foto tidak ditemukan dalam akses Anda.", 404, code);
  if (code === "PANEL_MEDIA_NOT_READY") return errorResponse(request, "Lampiran untuk proses ini belum diaktifkan.", 409, code);
  if (code === "UPLOAD_TOO_LARGE") return errorResponse(request, "Foto maksimal 10 MB dan video maksimal 25 MB.", 413, code);
  if (["INVALID_UPLOAD_SIZE", "UPLOAD_SIZE_REQUIRED", "INVALID_UPLOAD_CONTENT_TYPE", "INVALID_IMAGE_BYTES", "INVALID_UPLOAD_TICKET", "INVALID_EXTERNAL_MEDIA_URL"].includes(code)) return errorResponse(request, "File atau tautan unggahan tidak valid.", 400, code);
  if (code === "GALLERY_UPLOAD_NOT_CONFIGURED") return errorResponse(request, "Penyimpanan unggahan belum dikonfigurasi.", 503, code);
  if (code === "GALLERY_UPLOAD_FAILED") return errorResponse(request, "File belum berhasil diunggah. Coba lagi.", 502, code);
  return errorResponse(request, "Dokumentasi panel belum bisa diproses. Coba lagi.", 500, "PANEL_MEDIA_FAILED");
}

async function viewSession(request: Request, auth: AuthService, permission: string = permissionCodes.unitDetailView) {
  const session = await requireSession(request, auth);
  if ("response" in session) return session;
  const allowed = permission === permissionCodes.unitDetailView
    ? requireAnyPermission(request, session.session, [permissionCodes.unitDetailView, permissionCodes.unitCatalogSurvey, permissionCodes.unitCatalogManage])
    : requirePermission(request, session.session, permission);
  return "response" in allowed ? allowed : session;
}

export async function handlePanelMediaRoute(request: Request, unitId: string, panelId: number, auth: AuthService, service: PanelMediaService) {
  const session = await requireSession(request, auth);
  if ("response" in session) return session.response;
  if (!Number.isSafeInteger(panelId) || panelId <= 0) return errorResponse(request, "Panel tidak valid.", 400, "INVALID_PANEL_ID");
  try {
    if (request.method === "POST") {
      const body = await parseJsonBody(request, createPanelMediaRequestSchema);
      if (!body.success) return body.response;
      const permission = body.data.source === "INITIAL"
        ? requireAnyPermission(request, session.session, [permissionCodes.unitDetailView, permissionCodes.unitCatalogSurvey, permissionCodes.unitCatalogManage])
        : requirePermission(request, session.session, body.data.source === "VENDOR" ? permissionCodes.vendorView : permissionCodes.unitDetailView);
      if ("response" in permission) return permission.response;
      return successResponse(request, "Foto tersimpan pada proses yang dipilih.", await service.create(session.session, unitId, panelId, body.data), { status: 201 });
    }
    const permission = requireAnyPermission(request, session.session, [permissionCodes.unitDetailView, permissionCodes.unitCatalogSurvey, permissionCodes.unitCatalogManage]);
    if ("response" in permission) return permission.response;
    const collection = await service.getCollection(session.session, unitId, panelId);
    if (!collection) throw new Error("PANEL_MEDIA_NOT_FOUND");
    return successResponse(request, "Dokumentasi panel siap.", collection);
  } catch (error) { return mapError(request, error); }
}

export async function handleVendorMediaRoute(request: Request, wovId: string, auth: AuthService, service: PanelMediaService) {
  const session = await viewSession(request, auth, permissionCodes.vendorView);
  if ("response" in session) return session.response;
  try {
    if (request.method === "POST") {
      const body = await parseJsonBody(request, createPanelMediaRequestSchema);
      if (!body.success) return body.response;
      return successResponse(request, "Dokumentasi WOV tersimpan.", await service.createVendorDocument(session.session, wovId, body.data), { status: 201 });
    }
    const collection = await service.getVendorCollection(session.session, wovId);
    if (!collection) throw new Error("PANEL_MEDIA_NOT_FOUND");
    return successResponse(request, "Lampiran vendor siap.", collection);
  } catch (error) { return mapError(request, error); }
}

export async function handleVendorMediaUploadRoute(request: Request, wovId: string, auth: AuthService, service: PanelMediaService) {
  const session = await viewSession(request, auth, permissionCodes.vendorView);
  if ("response" in session) return session.response;
  const filename = new URL(request.url).searchParams.get("filename")?.trim();
  if (!filename || filename.length > 255) return errorResponse(request, "Nama file wajib diisi.", 400, "INVALID_UPLOAD_METADATA");
  try {
    return successResponse(request, "File diunggah.", await service.uploadVendorFile(session.session, wovId, { filename, ...await readUploadBytes(request) }));
  } catch (error) { return mapError(request, error); }
}

async function readUploadBytes(request: Request) {
  const contentType = normalizeAllowedGalleryMediaContentType(request.headers.get("content-type") ?? "");
  const limit = contentType === "video/mp4" ? MAX_VIDEO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES;
  const declared = request.headers.get("content-length");
  if (declared) parseGalleryMediaContentLength(declared, contentType);
  const reader = request.body?.getReader();
  if (!reader) throw new Error("INVALID_UPLOAD_SIZE");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > limit) { await reader.cancel(); throw new Error("UPLOAD_TOO_LARGE"); }
    chunks.push(chunk.value);
  }
  parseGalleryMediaContentLength(String(total), contentType);
  if (declared && Number(declared) !== total) throw new Error("INVALID_UPLOAD_SIZE");
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return { contentType, bytes };
}

export async function handlePanelMediaUploadRoute(request: Request, unitId: string, panelId: number, auth: AuthService, service: PanelMediaService) {
  const query = new URL(request.url).searchParams;
  const session = await viewSession(request, auth, query.get("source") === "VENDOR" ? permissionCodes.vendorView : permissionCodes.unitDetailView);
  if ("response" in session) return session.response;
  try {
    const source = query.get("source");
    const sourceId = query.get("sourceId")?.trim();
    const filename = query.get("filename")?.trim();
    if (!Number.isSafeInteger(panelId) || panelId <= 0 || !["INITIAL", "VENDOR"].includes(source ?? "") || !sourceId || sourceId.length > 100 || !filename || filename.length > 255) return errorResponse(request, "Tujuan dan nama file wajib dipilih.", 400, "INVALID_UPLOAD_METADATA");
    return successResponse(request, "File diunggah.", await service.uploadFile(session.session, unitId, panelId, { source: source as "INITIAL" | "VENDOR", sourceId, filename, ...await readUploadBytes(request) }));
  } catch (error) { return mapError(request, error); }
}
