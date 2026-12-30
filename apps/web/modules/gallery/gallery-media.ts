import type { GalleryPhotoRecord, GalleryPhotoType } from "@smsystem/contracts/gallery";
import { getApiBaseUrl, getProxiedImageUrl, getProxiedMediaUrl } from "@/shared/api/config/config";

export const galleryPhotoLabels = {
  BEFORE: "Sebelum",
  PROCESS: "Proses",
  AFTER: "Sesudah",
  DEFECT: "Temuan",
};

export function galleryTextClass(value?: string | null) {
  return `whitespace-pre-wrap break-words ${
    (value?.trim().length ?? 0) > 100
      ? "text-[11px] leading-4"
      : "text-xs leading-5"
  }`;
}

export function galleryDefaultCaption(
  jobName: string,
  panelName: string,
  photoType: GalleryPhotoType,
) {
  const clean = (value: string) =>
    value.trim().replace(/\//gu, "-").replace(/[^a-zA-Z0-9_\- ]/gu, "_").trim();
  const job = clean(jobName) || "JOB";
  const panel = clean(panelName);
  const suffix = { BEFORE: "bef", PROCESS: "pro", AFTER: "aft", DEFECT: "def" }[photoType];
  return `${[job, panel].filter(Boolean).join(" ").slice(0, 251)}_${suffix}`;
}

export function isDriveUrl(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    ["drive.google.com", "docs.google.com"].includes(url.hostname.toLowerCase())
  );
}

export function isVideoUrl(value: string) {
  return (
    URL.canParse(value) &&
    new URL(value).pathname.toLowerCase().endsWith(".mp4")
  );
}

export function galleryPreviewUrl(value: string): string | null {
  if (!isDriveUrl(value)) return galleryMediaUrl(value);
  const source = new URL(value);
  const id =
    source.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)(?:\/|$)/u)?.[1] ??
    (["/open", "/uc", "/thumbnail"].includes(source.pathname)
      ? source.searchParams.get("id")
      : null);
  if (!id || !/^[A-Za-z0-9_-]{1,256}$/u.test(id)) return null;
  const preview = new URL("https://drive.google.com/thumbnail");
  preview.searchParams.set("id", id);
  preview.searchParams.set("sz", "w1600");
  const resourceKey = source.searchParams.get("resourcekey");
  if (resourceKey) preview.searchParams.set("resourcekey", resourceKey);
  return preview.toString();
}

export function galleryMediaUrl(value: string) {
  if (isDriveUrl(value)) return value;
  return (isVideoUrl(value) ? getProxiedMediaUrl(value) : getProxiedImageUrl(value))!;
}

export function galleryDriveEmbedUrl(value: string): string | null {
  if (!isDriveUrl(value)) return null;
  const thumbnail = galleryPreviewUrl(value);
  if (!thumbnail) return null;
  const source = new URL(thumbnail);
  const url = new URL(`https://drive.google.com/file/d/${source.searchParams.get("id")}/preview`);
  const resourceKey = source.searchParams.get("resourcekey");
  if (resourceKey) url.searchParams.set("resourcekey", resourceKey);
  return url.toString();
}

export function validateGalleryFile(file: Pick<File, "type" | "size">) {
  if (
    !["image/jpeg", "image/png", "image/webp", "video/mp4"].includes(file.type)
  )
    throw new Error("Gunakan JPG, PNG, WEBP, atau MP4.");
  const video = file.type === "video/mp4";
  if (!file.size || file.size > (video ? 25 : 10) * 1024 * 1024)
    throw new Error(
      `Ukuran ${video ? "video" : "foto"} harus lebih dari 0 dan maksimal ${video ? 25 : 10} MB.`,
    );
}

export function galleryDownloadName(
  photo: Pick<GalleryPhotoRecord, "photoUrl" | "photoId">,
) {
  const path =
    new URL(photo.photoUrl).pathname.split("/").pop() || `${photo.photoId}.jpg`;
  let name = path;
  try {
    name = decodeURIComponent(path);
  } catch {
    /* Malformed legacy filename still remains downloadable. */
  }
  return name.replace(/[/\\\x00-\x1f]/gu, "_");
}

export async function downloadGalleryPhoto(
  photo: Pick<GalleryPhotoRecord, "photoUrl" | "photoId">,
) {
  const url = galleryMediaUrl(photo.photoUrl);
  const apiOrigin = new URL(getApiBaseUrl()).origin;
  const response = await fetch(url, {
    credentials: new URL(url).origin === apiOrigin ? "include" : "omit",
  });
  if (!response.ok) throw new Error("Foto belum bisa diunduh. Coba lagi.");
  const objectUrl = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = galleryDownloadName(photo);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
