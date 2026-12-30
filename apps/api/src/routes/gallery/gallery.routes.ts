import { parseGridQueryParams } from "@smsystem/contracts/grid";
import {
  createGalleryPhotoRequestSchema,
  galleryPhotoTypeSchema,
  updateGalleryPhotoRequestSchema,
} from "@smsystem/contracts/gallery";
import { permissionCodes } from "@smsystem/permissions";
import { parseJsonBody } from "@/http/request";
import { errorResponse, successResponse, withCors } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import { requirePermission } from "@/middleware/permission.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import type { GalleryService } from "@/services/gallery/gallery.service";
import { sanitizeGalleryGridQuery } from "@/services/gallery/query";
import {
  normalizeAllowedGalleryMediaContentType,
  parseGalleryMediaContentLength,
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
} from "@/security/upload-ticket";

async function requireGalleryViewSession(request: Request, authService: AuthService) {
  const sessionResult = await requireSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult;
  }

  const permissionResult = requirePermission(
    request,
    sessionResult.session,
    permissionCodes.galleryView,
  );
  if ("response" in permissionResult) {
    return permissionResult;
  }

  return { session: sessionResult.session };
}

async function requireGalleryManageSession(request: Request, authService: AuthService) {
  const sessionResult = await requireGalleryViewSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult;
  }

  const permissionResult = requirePermission(
    request,
    sessionResult.session,
    permissionCodes.galleryPhotoManage,
  );
  if ("response" in permissionResult) {
    return permissionResult;
  }

  return { session: sessionResult.session };
}

function mapGalleryError(request: Request, error: unknown): Response {
  if (error instanceof Error) {
    if (error.message === "ACTUAL_NOT_FOUND" || error.message === "PHOTO_NOT_FOUND") {
      return errorResponse(request, "Data foto tidak ditemukan.", 404, error.message);
    }

    if (error.message === "PHOTO_MUTATION_LOCKED") {
      return errorResponse(
        request,
        "Foto final tidak bisa diubah lagi dari galeri ini.",
        409,
        "PHOTO_MUTATION_LOCKED",
      );
    }

    if (error.message === "RUNTIME_PHOTO_READ_ONLY") {
      return errorResponse(
        request,
        "Foto pekerjaan ini hanya dapat dilihat dan diunduh.",
        409,
        "RUNTIME_PHOTO_READ_ONLY",
      );
    }

    if (error.message === "GALLERY_RUNTIME_UNAVAILABLE" || error.message === "GALLERY_MERGE_LIMIT_EXCEEDED") {
      return errorResponse(
        request,
        "Data pekerjaan berjalan belum bisa dibaca. Coba muat ulang beberapa saat lagi.",
        503,
        error.message,
      );
    }

    if (error.message === "GALLERY_UPLOAD_FAILED") {
      return errorResponse(request, "File belum berhasil diunggah ke penyimpanan. Coba lagi.", 502, "GALLERY_UPLOAD_FAILED");
    }
    if (error.message === "INVALID_IMAGE_BYTES") {
      return errorResponse(request, "Isi file tidak sesuai jenis gambar yang dipilih.", 400, "INVALID_IMAGE_BYTES");
    }
    if (error.message === "GALLERY_UPLOAD_NOT_CONFIGURED") {
      return errorResponse(
        request,
        "Upload foto belum siap di server saat ini.",
        503,
        "GALLERY_UPLOAD_NOT_CONFIGURED",
      );
    }

    if (error.message === "INVALID_UPLOAD_CONTENT_TYPE") {
      return errorResponse(
        request,
        "Tipe file upload tidak diizinkan.",
        400,
        "INVALID_UPLOAD_CONTENT_TYPE",
      );
    }

    if (
      error.message === "UPLOAD_SIZE_REQUIRED" ||
      error.message === "INVALID_UPLOAD_SIZE"
    ) {
      return errorResponse(
        request,
        "Ukuran file upload tidak valid.",
        400,
        error.message,
      );
    }

    if (error.message === "UPLOAD_TOO_LARGE") {
      return errorResponse(
        request,
        "Ukuran foto maksimal 10MB dan video 25MB.",
        413,
        "UPLOAD_TOO_LARGE",
      );
    }

    if (error.message === "INVALID_UPLOAD_TICKET") {
      return errorResponse(
        request,
        "Upload ticket tidak valid atau sudah kedaluwarsa.",
        400,
        "INVALID_UPLOAD_TICKET",
      );
    }

    if (error.message === "INVALID_EXTERNAL_MEDIA_URL") {
      return errorResponse(
        request,
        "Link media harus berasal dari Google Drive.",
        400,
        "INVALID_EXTERNAL_MEDIA_URL",
      );
    }
  }

  return errorResponse(
    request,
    "Terjadi kesalahan internal pada galeri foto.",
    500,
    "GALLERY_MODULE_FAILED",
  );
}

export async function handleGalleryListRoute(
  request: Request,
  authService: AuthService,
  galleryService: GalleryService,
): Promise<Response> {
  const sessionResult = await requireGalleryViewSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const url = new URL(request.url);
    const query = sanitizeGalleryGridQuery({
      ...parseGridQueryParams(url.searchParams),
      date: url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10),
      unitId: url.searchParams.get("unitId"),
      divisionId: url.searchParams.get("divisionId"),
      panelId: url.searchParams.get("panelId"),
      status: url.searchParams.get("status"),
      part: url.searchParams.get("part") ?? "",
      jobSearch: url.searchParams.get("jobSearch") ?? "",
    });
    const result = await galleryService.listGallery(sessionResult.session, query);

    return withCors(
      request,
      Response.json({
        success: true,
        message: "Gallery grid ready",
        data: result.data,
        meta: result.meta,
        references: result.references,
        query: result.query,
      }),
    );
  } catch (error) {
    return mapGalleryError(request, error);
  }
}

export async function handleGalleryPhotosRoute(
  request: Request,
  actualId: string,
  authService: AuthService,
  galleryService: GalleryService,
): Promise<Response> {
  const sessionResult = await requireGalleryViewSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    let decodedActualId = actualId;
    try {
      decodedActualId = decodeURIComponent(actualId);
    } catch {
      decodedActualId = actualId;
    }
    const result = await galleryService.getPhotos(sessionResult.session, decodedActualId);
    if (!result) {
      return errorResponse(request, "Data foto tidak ditemukan.", 404, "ACTUAL_NOT_FOUND");
    }

    return successResponse(request, "Gallery photos ready", result);
  } catch (error) {
    return mapGalleryError(request, error);
  }
}

export async function handleGalleryUploadTicketRoute(
  request: Request,
  authService: AuthService,
  galleryService: GalleryService,
): Promise<Response> {
  const sessionResult = await requireGalleryManageSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const url = new URL(request.url);
    const actualId = url.searchParams.get("actualId")?.trim() ?? "";
    const photoType = url.searchParams.get("photoType")?.trim() ?? "";
    const filename = url.searchParams.get("filename")?.trim() ?? "";
    const contentType = url.searchParams.get("contentType")?.trim() ?? "image/jpeg";

    if (!actualId || !photoType || !filename) {
      return errorResponse(
        request,
        "actualId, photoType, dan filename wajib diisi.",
        400,
        "MISSING_UPLOAD_TICKET_PARAM",
      );
    }

    const parsedPhotoType = galleryPhotoTypeSchema.safeParse(photoType);
    if (!parsedPhotoType.success) {
      return errorResponse(
        request,
        "Jenis foto yang dipilih belum valid.",
        400,
        "INVALID_GALLERY_PHOTO_TYPE",
      );
    }

    const allowedContentType = normalizeAllowedGalleryMediaContentType(contentType);
    const contentLength = parseGalleryMediaContentLength(
      url.searchParams.get("size") ?? url.searchParams.get("contentLength"),
      allowedContentType,
    );

    const ticket = await galleryService.createUploadTicket(
      sessionResult.session,
      {
        actualId,
        photoType: parsedPhotoType.data,
        filename,
        contentType: allowedContentType,
        contentLength,
      },
    );

    return successResponse(request, "Gallery upload ticket ready", ticket);
  } catch (error) {
    return mapGalleryError(request, error);
  }
}

export async function handleGalleryUploadRoute(request: Request, authService: AuthService, galleryService: GalleryService): Promise<Response> {
  const sessionResult = await requireGalleryManageSession(request, authService);
  if ("response" in sessionResult) return sessionResult.response;
  try {
    const params = new URL(request.url).searchParams;
    const actualId = params.get("actualId")?.trim();
    const filename = params.get("filename")?.trim();
    const photoType = galleryPhotoTypeSchema.safeParse(params.get("photoType"));
    if (!actualId || !filename || !photoType.success) return errorResponse(request, "Pekerjaan, jenis foto, dan nama file wajib diisi.", 400, "INVALID_UPLOAD_METADATA");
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
    return successResponse(request, "File berhasil diunggah.", await galleryService.uploadFile(sessionResult.session, { actualId, filename, photoType: photoType.data, contentType, bytes }));
  } catch (error) { return mapGalleryError(request, error); }
}

export async function handleGalleryCreatePhotoRoute(
  request: Request,
  authService: AuthService,
  galleryService: GalleryService,
): Promise<Response> {
  const sessionResult = await requireGalleryManageSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  const parsedBody = await parseJsonBody(request, createGalleryPhotoRequestSchema);
  if (!parsedBody.success) {
    return parsedBody.response;
  }

  try {
    const photo = await galleryService.createPhoto(sessionResult.session, parsedBody.data);
    return successResponse(
      request,
      "Foto berhasil ditambahkan.",
      { photo },
      { status: 201 },
    );
  } catch (error) {
    return mapGalleryError(request, error);
  }
}

export async function handleGalleryUpdatePhotoRoute(
  request: Request,
  photoId: string,
  authService: AuthService,
  galleryService: GalleryService,
): Promise<Response> {
  const sessionResult = await requireGalleryManageSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  const parsedBody = await parseJsonBody(request, updateGalleryPhotoRequestSchema);
  if (!parsedBody.success) {
    return parsedBody.response;
  }

  try {
    const photo = await galleryService.updatePhoto(sessionResult.session, photoId, parsedBody.data);
    return successResponse(request, "Foto berhasil diperbarui.", { photo });
  } catch (error) {
    return mapGalleryError(request, error);
  }
}

export async function handleGalleryDeletePhotoRoute(
  request: Request,
  photoId: string,
  authService: AuthService,
  galleryService: GalleryService,
): Promise<Response> {
  const sessionResult = await requireGalleryManageSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const result = await galleryService.deletePhoto(sessionResult.session, photoId);
    return successResponse(request, "Foto berhasil dihapus.", result);
  } catch (error) {
    return mapGalleryError(request, error);
  }
}
