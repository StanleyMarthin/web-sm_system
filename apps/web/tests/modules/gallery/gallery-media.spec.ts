import { expect, test } from "bun:test";
import {
  galleryDownloadName,
  galleryDefaultCaption,
  galleryDriveEmbedUrl,
  galleryMediaUrl,
  galleryPreviewUrl,
  galleryTextClass,
  isDriveUrl,
  validateGalleryFile,
} from "../../../modules/gallery/gallery-media";

test("gallery display stays compact and makes long text smaller without clipping", () => {
  expect(galleryTextClass("A".repeat(100))).toContain("text-xs");
  expect(galleryTextClass("A".repeat(101))).toContain("text-[11px]");
  expect(galleryTextClass(null)).toContain("text-xs");
  expect(galleryTextClass("  pendek  ")).toContain("text-xs");
  expect(galleryTextClass("A".repeat(255))).toContain("whitespace-pre-wrap break-words");
  expect(galleryTextClass("A".repeat(255))).not.toMatch(/truncate|line-clamp/);
});

test("automatic captions follow mobile jobdesc and panel filenames", () => {
  expect(galleryDefaultCaption("Overhaul", "Mesin", "BEFORE")).toBe("Overhaul Mesin_bef");
  expect(galleryDefaultCaption("Overhaul", "Mesin", "PROCESS")).toBe("Overhaul Mesin_pro");
  expect(galleryDefaultCaption("Overhaul", "Mesin", "AFTER")).toBe("Overhaul Mesin_aft");
  expect(galleryDefaultCaption("Overhaul", "Mesin", "DEFECT")).toBe("Overhaul Mesin_def");
  expect(galleryDefaultCaption("  Bongkar/pasang  ", "Panel (A)", "PROCESS")).toBe("Bongkar-pasang Panel _A__pro");
  expect(galleryDefaultCaption("", "", "BEFORE")).toBe("JOB_bef");
  expect(galleryDefaultCaption("Cek", "", "AFTER")).toBe("Cek_aft");
  const long = galleryDefaultCaption("A".repeat(300), "Panel", "AFTER");
  expect(long.length).toBe(255);
  expect(long.endsWith("_aft")).toBe(true);
});

test("uploads and replacements use the same media limits", () => {
  expect(() =>
    validateGalleryFile({ type: "image/jpeg", size: 10 * 1024 * 1024 }),
  ).not.toThrow();
  expect(() =>
    validateGalleryFile({ type: "image/jpeg", size: 11 * 1024 * 1024 }),
  ).toThrow();
  expect(() =>
    validateGalleryFile({ type: "video/mp4", size: 25 * 1024 * 1024 }),
  ).not.toThrow();
  expect(() =>
    validateGalleryFile({ type: "image/svg+xml", size: 5 }),
  ).toThrow();
  expect(() => validateGalleryFile({ type: "image/jpeg", size: 0 })).toThrow();
});
test("video uses the authenticated media proxy while Drive links stay external", () => {
  const video = new URL(galleryMediaUrl("https://demo.r2.dev/proses.MP4?token=1"));
  expect(video.pathname).toBe("/api/proxy/media");
  expect(video.searchParams.get("url")).toBe("https://demo.r2.dev/proses.MP4?token=1");
  expect(galleryMediaUrl("https://demo.r2.dev/foto.jpg")).toContain(
    "/api/proxy/image?",
  );
  expect(isDriveUrl("https://drive.google.com/file/d/1/view")).toBe(true);
  expect(isDriveUrl("https://drive.google.com.evil.test/file/d/1/view")).toBe(
    false,
  );
});

test("Drive player only embeds file links and preserves resource keys", () => {
  expect(galleryDriveEmbedUrl("https://drive.google.com/file/d/video_1/view?resourcekey=abc")).toBe("https://drive.google.com/file/d/video_1/preview?resourcekey=abc");
  expect(galleryDriveEmbedUrl("https://drive.google.com/drive/shared-with-me")).toBeNull();
  expect(galleryDriveEmbedUrl("https://evil.test/file/d/video_1/view")).toBeNull();
});
test("download filename excludes URL tokens and tolerates malformed escaping", () => {
  expect(
    galleryDownloadName({
      photoId: "1",
      photoUrl: "https://example.test/foto%20proses.jpg?token=private",
    }),
  ).toBe("foto proses.jpg");
  expect(
    galleryDownloadName({
      photoId: "1",
      photoUrl: "https://example.test/bad%photo.jpg",
    }),
  ).toBe("bad%photo.jpg");
});

test("Drive file and open links preview directly while preserving resource keys", () => {
  const file = new URL(
    galleryPreviewUrl(
      "https://drive.google.com/file/d/abc_DEF-123/view?usp=sharing&resourcekey=0-private-key",
    )!,
  );
  expect(file.origin + file.pathname).toBe(
    "https://drive.google.com/thumbnail",
  );
  expect(file.searchParams.get("id")).toBe("abc_DEF-123");
  expect(file.searchParams.get("sz")).toBe("w1600");
  expect(file.searchParams.get("resourcekey")).toBe("0-private-key");
  expect(
    galleryPreviewUrl("https://drive.google.com/open?id=abc_DEF-123"),
  ).toBe("https://drive.google.com/thumbnail?id=abc_DEF-123&sz=w1600");
  expect(
    galleryPreviewUrl("https://docs.google.com/file/d/abc_DEF-123/view"),
  ).toContain("id=abc_DEF-123");
});

test("Drive preview never treats arbitrary URLs or document/folder links as photo IDs", () => {
  expect(
    galleryPreviewUrl("https://drive.google.com/drive/folders/abc_DEF-123"),
  ).toBeNull();
  expect(
    galleryPreviewUrl("https://docs.google.com/document/d/abc_DEF-123/edit"),
  ).toBeNull();
  expect(
    galleryPreviewUrl("https://drive.google.com/open?id=../../secret"),
  ).toBeNull();
  expect(galleryPreviewUrl("https://drive.google.com/open?id=")).toBeNull();
  expect(
    galleryPreviewUrl(
      "https://drive.google.com.evil.test/file/d/abc_DEF-123/view",
    ),
  ).toBe("https://drive.google.com.evil.test/file/d/abc_DEF-123/view");
  expect(galleryPreviewUrl("https://demo.r2.dev/foto.jpg")).toContain(
    "/api/proxy/image?",
  );
});
