import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getApiEnv } from "@/config/env";
import { errorResponse, withCors } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import { MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES } from "@/security/upload-ticket";
import { getR2Client } from "@/services/storage/r2.client";

function stripTrailingSlash(value: string): string {
  return value.replace(/\/$/u, "");
}

async function handleStorageProxyRoute(
  request: Request,
  authService: AuthService,
  allowVideo: boolean,
): Promise<Response> {
  const sessionResult = await requireSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  const urlObj = new URL(request.url);
  const targetUrl = urlObj.searchParams.get("url");

  if (!targetUrl) {
    return withCors(request, new Response("Missing url parameter", { status: 400 }));
  }

  const env = getApiEnv();
  if (
    !env.R2_PUBLIC_URL ||
    !env.R2_ENDPOINT_URL ||
    !env.R2_BUCKET_NAME ||
    !env.R2_ACCESS_KEY_ID ||
    !env.R2_SECRET_ACCESS_KEY
  ) {
    return withCors(request, new Response("Storage not configured", { status: 503 }));
  }

  let parsedTargetUrl: URL;
  let publicBaseUrl: URL;
  try {
    parsedTargetUrl = new URL(targetUrl);
    publicBaseUrl = new URL(stripTrailingSlash(env.R2_PUBLIC_URL));
  } catch {
    return withCors(request, new Response("Invalid url parameter", { status: 400 }));
  }

  if (parsedTargetUrl.protocol !== "https:") {
    return withCors(request, new Response("Forbidden", { status: 403 }));
  }

  const publicBasePath = publicBaseUrl.pathname.replace(/\/$/u, "");
  const pathAllowed = publicBasePath
    ? parsedTargetUrl.pathname.startsWith(`${publicBasePath}/`)
    : parsedTargetUrl.pathname.startsWith("/");

  if (parsedTargetUrl.origin !== publicBaseUrl.origin || !pathAllowed) {
    return withCors(request, new Response("Forbidden", { status: 403 }));
  }

  let objectKey: string;
  try {
    objectKey = decodeURIComponent(publicBasePath
      ? parsedTargetUrl.pathname.slice(publicBasePath.length + 1)
      : parsedTargetUrl.pathname.replace(/^\//u, ""));
  } catch {
    return withCors(request, new Response("Invalid key", { status: 400 }));
  }

  if (!objectKey) {
    return withCors(request, new Response("Invalid key", { status: 400 }));
  }

  const s3 = getR2Client(env);

  try {
    const head = await s3.send(
      new HeadObjectCommand({
        Bucket: env.R2_BUCKET_NAME,
        Key: objectKey,
      }),
    );
    const rawContentLength = head.ContentLength;
    if (
      typeof rawContentLength !== "number" ||
      !Number.isSafeInteger(rawContentLength) ||
      rawContentLength <= 0
    ) {
      return withCors(request, new Response("Invalid object metadata", { status: 502 }));
    }
    const contentLength = rawContentLength;
    const contentType = (head.ContentType || "image/jpeg").toLowerCase();
    const video = allowVideo && contentType.split(";")[0]?.trim() === "video/mp4";
    if (contentLength > (video ? MAX_VIDEO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES)) {
      return errorResponse(
        request,
        video ? "Ukuran video maksimal 25MB." : "Ukuran gambar maksimal 10MB.",
        413,
        video ? "VIDEO_TOO_LARGE" : "IMAGE_TOO_LARGE",
      );
    }

    if (!contentType.startsWith("image/") && !video) {
      return withCors(request, new Response("Unsupported media type", { status: 415 }));
    }

    let range: string | undefined;
    let start = 0;
    let end = contentLength - 1;
    const requestedRange = allowVideo ? request.headers.get("range") : null;
    if (requestedRange) {
      const match = /^bytes=(\d*)-(\d*)$/u.exec(requestedRange);
      if (!match || (!match[1] && !match[2]))
        return withCors(request, new Response(null, { status: 416, headers: { "Content-Range": `bytes */${contentLength}` } }));
      if (match[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(Number(match[2]), end);
      } else {
        const suffix = Number(match[2]);
        if (!Number.isSafeInteger(suffix) || suffix <= 0)
          return withCors(request, new Response(null, { status: 416, headers: { "Content-Range": `bytes */${contentLength}` } }));
        start = Math.max(0, contentLength - suffix);
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end)
        return withCors(request, new Response(null, { status: 416, headers: { "Content-Range": `bytes */${contentLength}` } }));
      range = `bytes=${start}-${end}`;
    }
    const command = new GetObjectCommand({
      Bucket: env.R2_BUCKET_NAME,
      Key: objectKey,
      ...(range ? { Range: range } : {}),
    });

    const res = await s3.send(command);
    const body = res.Body;
    if (!body || typeof body.transformToWebStream !== "function") {
      return withCors(request, new Response("Failed to fetch image", { status: 502 }));
    }

    return withCors(request, new Response(body.transformToWebStream(), {
      status: range ? 206 : 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(end - start + 1),
        "Cache-Control": "private, max-age=3600",
        ...(allowVideo ? { "Accept-Ranges": "bytes" } : {}),
        ...(range ? { "Content-Range": `bytes ${start}-${end}/${contentLength}` } : {}),
      },
    }));
  } catch (error) {
    console.error("[proxy] media fetch failed");
    return withCors(request, new Response("Failed to fetch media", { status: 500 }));
  }
}

export async function handleImageProxyRoute(request: Request, authService: AuthService) {
  return handleStorageProxyRoute(request, authService, false);
}

export async function handleMediaProxyRoute(request: Request, authService: AuthService) {
  return handleStorageProxyRoute(request, authService, true);
}
