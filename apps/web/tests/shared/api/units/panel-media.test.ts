import { afterEach, expect, mock, test } from "bun:test";
import type { PanelMediaDestination } from "@smsystem/contracts/panel-media";
import { fetchPanelMedia, savePanelMedia } from "../../../../shared/api/units/panel-media";

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });
const destination = (source: PanelMediaDestination["source"]): PanelMediaDestination => ({
  id: `${source}:target`, source, sourceId: "target", label: "Pengerjaan", date: null,
  processUrl: null, canUpload: true, reason: null, jobName: "Overhaul", panelName: "Mesin",
});
const base = { unitId: "CAR-1", panelId: 12, photoType: "AFTER" as const, caption: "Hasil akhir" };

test("collection fetch keeps panel and vendor scopes separate", async () => {
  const urls: string[] = [];
  global.fetch = mock(async (url: unknown) => {
    urls.push(String(url));
    return Response.json({ success: true, message: "ok", data: { unitId: "CAR-1", panelId: 12, panelName: "Mesin", media: [], destinations: [] } });
  }) as typeof fetch;
  expect((await fetchPanelMedia({ unitId: "CAR-1", panelId: 12 })).panelId).toBe(12);
  await fetchPanelMedia({ vendorId: "wov-1" });
  expect(new URL(urls[0]).pathname).toBe("/api/units/CAR-1/master-panels/12/media");
  expect(new URL(urls[1]).pathname).toBe("/api/vendor/wov-1/media");
});

test("a locked destination never uploads or creates media", async () => {
  const request = mock(async () => Response.json({}));
  global.fetch = request as typeof fetch;
  await expect(savePanelMedia({ ...base, destination: { ...destination("SPF"), canUpload: false, reason: "Periode terkunci" }, url: "https://drive.google.com/file/d/test/view" })).rejects.toThrow("Periode terkunci");
  expect(request).not.toHaveBeenCalled();
});

test("jobdesc uploads attach to selected actual and photo stage", async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const photo = { photoId: "photo-1", actualId: "target", photoType: "AFTER", photoUrl: "https://example.r2.dev/photo.png", caption: base.caption, source: "TEMP", uploadedBy: null, uploadedByName: null, uploadedAt: "2026-11-17", canEdit: true, canDelete: true };
  global.fetch = mock(async (url: unknown, init?: RequestInit) => {
    requests.push({ url: String(url), init });
    return Response.json(requests.length === 1 ? { data: { publicUrl: photo.photoUrl, objectKey: "photo.png" } } : { success: true, message: "ok", data: { photo } });
  }) as typeof fetch;
  const file = new File(["photo"], "photo.png", { type: "image/png" });
  await savePanelMedia({ ...base, destination: destination("JOBDESC"), file });
  expect(requests).toHaveLength(2);
  expect(requests[0].url).toContain("/api/gallery/upload?actualId=target&photoType=AFTER");
  expect(JSON.parse(String(requests[1].init?.body))).toMatchObject({ actualId: "target", photoType: "AFTER", caption: base.caption, photoUrl: photo.photoUrl });
});

test("SPF link writes to selected SPF item without creating a jobdesc photo", async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  global.fetch = mock(async (url: unknown, init?: RequestInit) => {
    requests.push({ url: String(url), init });
    return Response.json({ success: true, data: {} });
  }) as typeof fetch;
  await savePanelMedia({ ...base, destination: destination("SPF"), url: "https://drive.google.com/file/d/test/view", mediaType: "VIDEO" });
  expect(requests).toHaveLength(1);
  expect(requests[0].url).toBe("/api/spf/item");
  expect(JSON.parse(String(requests[0].init?.body))).toMatchObject({ mode: "ADD_MEDIA_URL", item_id: "target", caption: base.caption, media_type: "VIDEO" });
});

test("initial and vendor uploads persist to their selected source, retaining media type", async () => {
  for (const source of ["INITIAL", "VENDOR"] as const) {
    const requests: { url: string; init?: RequestInit }[] = [];
    global.fetch = mock(async (url: unknown, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return Response.json(requests.length === 1 ? { data: { publicUrl: "https://example.r2.dev/photo.mp4", objectKey: "photo.mp4" } } : { success: true, data: { id: "new" } });
    }) as typeof fetch;
    await savePanelMedia({ ...base, destination: destination(source), file: new File(["video"], "photo.mp4", { type: "video/mp4" }) });
    expect(requests[0].url).toContain(source === "VENDOR" ? "/api/vendor/target/media/upload?source=VENDOR&sourceId=target" : "/master-panels/12/media/upload?source=INITIAL&sourceId=target");
    expect(JSON.parse(String(requests[1].init?.body))).toMatchObject({ source, sourceId: "target", caption: base.caption, mediaType: "VIDEO" });
  }
});

test("unit-level WOV upload never constructs a null or fake Master Panel URL", async () => {
  const requests: string[] = [];
  global.fetch = mock(async (url: unknown) => { requests.push(String(url)); return Response.json({ success: true, data: { id: "media" } }); }) as typeof fetch;
  await savePanelMedia({ ...base, panelId: null, destination: destination("VENDOR"), url: "https://drive.google.com/file/d/test/view" });
  expect(requests.length).toBe(1);
  expect(new URL(requests[0]).pathname).toBe("/api/vendor/target/media");
});

test("storage failure does not create a media record", async () => {
  const request = mock(async () => Response.json({ success: false, message: "Storage gagal" }, { status: 502 }));
  global.fetch = request as typeof fetch;
  await expect(savePanelMedia({ ...base, destination: destination("INITIAL"), file: new File(["photo"], "photo.png", { type: "image/png" }) })).rejects.toThrow("Storage gagal");
  expect(request).toHaveBeenCalledTimes(1);
});
