import { expect, test } from "bun:test";
import type { ApiEnv } from "@/config/env";
import type { Pool } from "mysql2/promise";
import type { AuthService } from "@/services/auth/auth.service";
import type { WebSession } from "@/services/auth/session.service";
import type { PanelMediaRecord, PanelMediaSource, PanelMediaDestination } from "@smsystem/contracts/panel-media";
import { panelMediaCollectionEnvelopeSchema } from "@smsystem/contracts/panel-media";
import { MySqlPanelMediaRepository, type PanelMediaRepository, type PanelMediaScope } from "@/repositories/units/panel-media.repo";
import { DefaultPanelMediaService, type PanelMediaService } from "@/services/units/panel-media.service";
import { handlePanelMediaRoute, handlePanelMediaUploadRoute, handleVendorMediaRoute } from "@/routes/units/panel-media.routes";

const context = { unitId: "CAR-A", panelId: 7, panelName: "Console box" };
const scope = { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
function session(permissions: string[] = ["CAR_PROGRESS_DETAIL", "unit_panel.manage", "GALLERY_VIEW", "GALLERY_PHOTO_MANAGE", "GALLERY_DOWNLOAD", "VENDOR_VIEW", "VENDOR_CREATE", "spf:admin"]): WebSession {
  return { sessionId: "test", sessionKey: "test", employeeId: "TEST", refreshToken: "", mobileSessionKey: "", deviceId: "test", createdAt: "2026-11-17", user: { employeeId: "TEST", fullName: "Test", email: null, roleId: null, roleName: "fixture", divisionId: null, divisionName: "", grade: "", permissions, scope } };
}
function destination(source: PanelMediaSource, sourceId: string, canUpload = true): PanelMediaDestination {
  return { id: `${source}:${sourceId}`, source, sourceId, label: source, date: null, processUrl: null, canUpload, reason: canUpload ? null : "Final", jobName: "Pasang", panelName: context.panelName };
}
function media(source: PanelMediaSource, sourceId: string, url = `https://fixture.invalid/${source}.jpg`): PanelMediaRecord {
  return { id: `${source}:1`, url, caption: null, source, sourceId, label: source, date: "2026-11-17", photoType: null, processUrl: null, canDownload: false, mediaType: "PHOTO" };
}
function fixture(overrides: Partial<PanelMediaRepository> = {}, failPut = false) {
  const calls: string[] = [];
  const repository: PanelMediaRepository = {
    findPanel: async (unitId, panelId) => unitId === context.unitId && panelId === context.panelId ? context : null,
    findVendorPanel: async () => context,
    listInitial: async () => { calls.push("INITIAL"); return { media: [media("INITIAL", "7")], destinations: [destination("INITIAL", "7")] }; },
    listJobs: async () => { calls.push("JOBDESC"); return { media: [media("JOBDESC", "actual-a"), media("JOBDESC", "actual-b", "https://fixture.invalid/day2.jpg")], destinations: [destination("JOBDESC", "actual-a"), destination("JOBDESC", "actual-b", false)] }; },
    listVendor: async () => { calls.push("VENDOR"); return { media: [media("VENDOR", "wov-a"), media("VENDOR", "wov-b")], destinations: [destination("VENDOR", "wov-a"), destination("VENDOR", "wov-b")] }; },
    listSpf: async () => { calls.push("SPF"); return { media: [media("SPF", "spf-a")], destinations: [destination("SPF", "spf-a")] }; },
    createInitial: async (input) => { calls.push(`write-initial:${input.unitId}:${input.panelId}`); return { id: "INITIAL:2" }; },
    createVendor: async (input) => { calls.push(`write-vendor:${input.sourceId}`); return { id: "VENDOR:2" }; },
    ...overrides,
  };
  const service = new DefaultPanelMediaService(repository, {
    createTicket: async (input) => { calls.push("ticket"); return { uploadUrl: "https://fixture.invalid/put", publicUrl: `https://fixture.invalid/${input.objectKey}`, objectKey: input.objectKey }; },
  }, { log: async () => { calls.push("audit"); } }, {
    storeUploadTicket: async () => { calls.push("store"); },
    consumeUploadTicketForPublicUrl: async () => { calls.push("consume"); return {} as never; },
  }, async () => { calls.push("put"); return new Response(null, { status: failPut ? 500 : 200 }); });
  return { service, repository, calls };
}

test("unit-level WOV documentation does not require a fabricated Master Panel", async () => {
  const { service } = fixture({ findVendorPanel: async () => ({ ...context, panelId: null, panelName: "WOV unit" }) as never });
  const collection = await service.getVendorCollection(session(), "wov-a");
  expect(collection?.panelId).toBeNull();
  expect(collection?.destinations.map(item => item.sourceId)).toEqual(["wov-a"]);
  expect(collection?.media.map(item => item.sourceId)).toEqual(["wov-a"]);
  expect(panelMediaCollectionEnvelopeSchema.safeParse({ success: true, message: "ready", data: collection }).success).toBe(true);
});

test("Catalog photos require catalog read permission and remain read-only", async () => {
  let reads = 0;
  const { service } = fixture({ listCatalog: async () => { reads++; return { media: [media("CATALOG", "7")], destinations: [] }; } });
  const without = await service.getCollection(session(["CAR_PROGRESS_DETAIL"]), "CAR-A", 7);
  expect(reads).toBe(0);
  expect(without?.media.some(photo => photo.source === "CATALOG")).toBe(false);
  const data = await service.getCollection(session(["CAR_PROGRESS_DETAIL", "UNIT_CATALOG_VIEW"]), "CAR-A", 7);
  expect(reads).toBe(1);
  expect(data?.media.some(photo => photo.source === "CATALOG")).toBe(true);
  expect(data?.destinations.some(item => item.source === "CATALOG")).toBe(false);
  expect(panelMediaCollectionEnvelopeSchema.safeParse({ success: true, message: "ready", data }).success).toBe(true);
});

test("unit-level WOV upload retains actor-bound ticket and file validation without a panel path", async () => {
  const { service, calls } = fixture({ findVendorPanel: async () => ({ ...context, panelId: null, panelName: "WOV unit" }) });
  const result = await service.uploadVendorFile(session(), "wov-a", { filename: "a.jpg", contentType: "image/jpeg", bytes: new Uint8Array([255, 216, 255, 0]) });
  expect(result.objectKey).toContain("vendor-media/wov-a/");
  expect(calls.slice(-3)).toEqual(["ticket", "store", "put"]);
  await expect(service.uploadVendorFile(session(["VENDOR_VIEW"]), "wov-a", { filename: "a.jpg", contentType: "image/jpeg", bytes: new Uint8Array([255, 216, 255, 0]) })).rejects.toThrow("FORBIDDEN");
  await expect(service.uploadVendorFile(session(), "wov-a", { filename: "a.jpg", contentType: "image/jpeg", bytes: new Uint8Array([0, 0, 0]) })).rejects.toThrow("INVALID_IMAGE_BYTES");
});

test("panel gallery includes all authorized actuals and sources, download follows DB permission", async () => {
  const { service } = fixture();
  const data = await service.getCollection(session(), "CAR-A", 7);
  expect(data?.media.map((p) => p.source).sort()).toEqual(["INITIAL", "JOBDESC", "JOBDESC", "SPF", "VENDOR", "VENDOR"]);
  expect(data?.destinations.find((item) => item.sourceId === "actual-b")?.canUpload).toBe(false);
  expect(data?.media.every((photo) => photo.canDownload)).toBe(true);
  expect(panelMediaCollectionEnvelopeSchema.safeParse({ success: true, message: "ready", data }).success).toBe(true);
});

test("source read and write permissions never follow role names", async () => {
  const { service, calls } = fixture();
  const user = session(["CAR_PROGRESS_DETAIL"]);
  user.user.roleName = "mis";
  const data = await service.getCollection(user, "CAR-A", 7);
  expect(calls).toEqual(["INITIAL"]);
  expect(data?.media.map((item) => item.source)).toEqual(["INITIAL"]);
  expect(data?.media[0]?.canDownload).toBe(false);
  expect(data?.destinations[0]?.canUpload).toBe(false);
  await expect(service.create(user, "CAR-A", 7, { source: "INITIAL", sourceId: "7", url: "https://drive.google.com/file/d/x/view", mediaType: "PHOTO" })).rejects.toThrow("FORBIDDEN");
});

test("shared file remains visible in each jobdesc photo stage while copied ledger photos collapse", async () => {
  const before = { ...media("JOBDESC", "actual-a"), photoType: "BEFORE" as const };
  const after = { ...before, id: "JOBDESC:after", photoType: "AFTER" as const };
  const { service } = fixture({ listJobs: async () => ({ media: [before, { ...before, id: "JOBDESC:ledger-copy" }, after], destinations: [] }) });
  const data = await service.getCollection(session(), "CAR-A", 7);
  expect(data?.media.filter((photo) => photo.source === "JOBDESC").map((photo) => photo.photoType)).toEqual(["BEFORE", "AFTER"]);
});

test("vendor write permission requires vendor read access too", async () => {
  const { service, calls } = fixture();
  await expect(service.create(session(["CAR_PROGRESS_DETAIL", "VENDOR_CREATE"]), "CAR-A", 7, { source: "VENDOR", sourceId: "wov-a", url: "https://drive.google.com/file/d/x/view", mediaType: "PHOTO" })).rejects.toThrow("FORBIDDEN");
  expect(calls).toEqual([]);
});

test("initial photos allocate an explicit ID and roll back a wrong unit before inserting", async () => {
  const events: string[] = [];
  let hasPanel = true;
  const connection = {
    beginTransaction: async () => { events.push("begin"); },
    query: async (sql: string) => {
      events.push(sql);
      return [sql.includes("master_panels") ? (hasPanel ? [{ id: 7 }] : []) : [{ nextId: "42", sortOrder: 3 }], []];
    },
    execute: async (sql: string, values: unknown[]) => { events.push(sql); expect(values).toEqual(["42", 7, "https://fixture.invalid/a.jpg", "Awal", 3]); return [{ affectedRows: 1 }, []]; },
    commit: async () => { events.push("commit"); }, rollback: async () => { events.push("rollback"); }, release: () => { events.push("release"); },
  };
  const repo = new MySqlPanelMediaRepository({} as ApiEnv, () => ({ getConnection: async () => connection }) as unknown as Pool, { findUnitSummary: async () => null });
  expect(await repo.createInitial({ ...context, url: "https://fixture.invalid/a.jpg", caption: "Awal" })).toEqual({ id: "INITIAL:42" });
  expect(events.at(-2)).toBe("commit");
  expect(events[2]).toContain("FOR UPDATE");
  events.length = 0; hasPanel = false;
  await expect(repo.createInitial({ ...context, unitId: "WRONG", url: "https://fixture.invalid/a.jpg", caption: null })).rejects.toThrow("PANEL_MEDIA_NOT_FOUND");
  expect(events.slice(-2)).toEqual(["rollback", "release"]);
  expect(events.some((sql) => sql.startsWith("INSERT"))).toBe(false);
});

test("out-of-scope and wrong unit/panel have no photo reads or writes", async () => {
  const { service, calls } = fixture();
  expect(await service.getCollection(session(), "CAR-B", 7)).toBeNull();
  await expect(service.create(session(), "CAR-A", 8, { source: "INITIAL", sourceId: "7", url: "https://drive.google.com/file/d/x/view", mediaType: "PHOTO" })).rejects.toThrow("PANEL_MEDIA_NOT_FOUND");
  expect(calls).toEqual([]);
});

test("unrelated vendor or initial destination cannot consume a ticket or write", async () => {
  const { service, calls } = fixture();
  await expect(service.create(session(), "CAR-A", 7, { source: "VENDOR", sourceId: "wov-other-panel", url: "https://fixture.invalid/new.jpg", mediaType: "PHOTO" })).rejects.toThrow("PANEL_MEDIA_NOT_FOUND");
  await expect(service.create(session(), "CAR-A", 7, { source: "INITIAL", sourceId: "8", url: "https://fixture.invalid/new.jpg", mediaType: "PHOTO" })).rejects.toThrow("PANEL_MEDIA_NOT_FOUND");
  expect(calls.some((value) => value === "consume" || value.startsWith("write"))).toBe(false);
});

test("vendor detail only contains the selected vendor's attachments", async () => {
  const { service } = fixture();
  const data = await service.getVendorCollection(session(), "wov-a");
  expect(data?.media.map((photo) => photo.sourceId)).toEqual(["wov-a"]);
  expect(data?.destinations.map((item) => item.sourceId)).toEqual(["wov-a"]);
});

test("unit-level WOV media retains a real null panel instead of inventing a Master Panel", async () => {
  const pool = { query: async (sql: string) => {
    if (sql.includes("information_schema")) return [[{ tableName: "vnd_wo_vendor_media", columnName: "wov_id" }], []];
    if (sql.includes("FROM sm_employee e")) return [[{ employee_id: "E", is_active: 1, role_id: null, division_id: null }], []];
    if (sql.includes("SELECT sp.permission_code")) return [[{ permission_code: "VENDOR_VIEW" }], []];
    if (sql.includes("w.car_id AS unitId")) return [[{ unitId: "CAR-A", panelId: null, panelName: "WOV unit" }], []];
    return [[], []];
  } } as unknown as Pool;
  const repo = new MySqlPanelMediaRepository({ PURCHASE_DB_NAME: "purchase" } as ApiEnv, () => pool, { findUnitSummary: async () => null });
  expect(await repo.findVendorPanel("wov-unit", "E", scope)).toMatchObject({ unitId: "CAR-A", panelId: null });
});

test("missing optional source schema is explicit and initial photos stay usable", async () => {
  const { service } = fixture({ listSpf: async () => { throw Object.assign(new Error("missing"), { code: "ER_NO_SUCH_TABLE" }); } });
  const data = await service.getCollection(session(), "CAR-A", 7);
  expect(data?.warnings[0]).toContain("SPF");
  expect(data?.media.some((photo) => photo.source === "INITIAL")).toBe(true);
});

test("unavailable vendor migration rejects upload instead of saving fake metadata", async () => {
  const { service, calls } = fixture({ listVendor: async () => ({ media: [], destinations: [destination("VENDOR", "wov-a", false)] }) });
  await expect(service.uploadFile(session(), "CAR-A", 7, { source: "VENDOR", sourceId: "wov-a", filename: "a.jpg", contentType: "image/jpeg", bytes: new Uint8Array([255, 216, 255]) })).rejects.toThrow("PANEL_MEDIA_NOT_READY");
  expect(calls).toEqual([]);
});

test("invalid source URLs are excluded and reported before rendering", async () => {
  const { service } = fixture({ listInitial: async () => ({ media: [media("INITIAL", "7", "javascript:alert(1)")], destinations: [] }) });
  const data = await service.getCollection(session(["CAR_PROGRESS_DETAIL"]), "CAR-A", 7);
  expect(data?.media).toEqual([]);
  expect(data?.warnings.length).toBe(1);
});

test("file signatures and failed storage writes never attach a photo", async () => {
  const { service, calls } = fixture();
  await expect(service.uploadFile(session(), "CAR-A", 7, { source: "INITIAL", sourceId: "7", filename: "bad.jpg", contentType: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) })).rejects.toThrow("INVALID_IMAGE_BYTES");
  expect(calls).not.toContain("ticket");
  expect(calls.some((value) => value.startsWith("write"))).toBe(false);
  const failed = fixture({}, true);
  await expect(failed.service.uploadFile(session(), "CAR-A", 7, { source: "INITIAL", sourceId: "7", filename: "a.jpg", contentType: "image/jpeg", bytes: new Uint8Array([255, 216, 255, 0]) })).rejects.toThrow("GALLERY_UPLOAD_FAILED");
  expect(failed.calls).toContain("put");
  expect(failed.calls.some((value) => value.startsWith("write"))).toBe(false);
});

test("valid uploads use server PUT and creation retains original source", async () => {
  const { service, calls } = fixture();
  const ticket = await service.uploadFile(session(), "CAR-A", 7, { source: "INITIAL", sourceId: "7", filename: "initial.jpg", contentType: "image/jpeg", bytes: new Uint8Array([255, 216, 255, 0]) });
  expect(ticket.objectKey).toContain("panel-media/CAR-A/7/initial/7/");
  expect(calls).toContain("put");
  await service.create(session(), "CAR-A", 7, { source: "INITIAL", sourceId: "7", url: ticket.publicUrl, caption: "Awal", mediaType: "PHOTO" });
  expect(calls.slice(-3)).toEqual(["consume", "write-initial:CAR-A:7", "audit"]);
  await service.create(session(), "CAR-A", 7, { source: "VENDOR", sourceId: "wov-a", url: "https://drive.google.com/file/d/vendor/view", mediaType: "PHOTO" });
  expect(calls.at(-1)).toBe("write-vendor:wov-a");
});

function auth(current: WebSession | null): AuthService {
  return { getCurrentSession: async () => current } as AuthService;
}
test("routes require session and DB view permission", async () => {
  const { service } = fixture();
  const request = new Request("http://localhost/api/units/CAR-A/master-panels/7/media");
  expect((await handlePanelMediaRoute(request, "CAR-A", 7, auth(null), service)).status).toBe(401);
  expect((await handlePanelMediaRoute(request, "CAR-A", 7, auth(session([])), service)).status).toBe(403);
  expect((await handleVendorMediaRoute(request, "wov-a", auth(session(["CAR_PROGRESS_DETAIL"])), service)).status).toBe(403);
});

test("vendor-only permissions can save and upload WOV media without unit screen permission", async () => {
  const { service } = fixture();
  const user = auth(session(["VENDOR_VIEW", "VENDOR_CREATE"]));
  const base = "http://localhost/api/units/CAR-A/master-panels/7/media";
  expect((await handlePanelMediaRoute(new Request(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "VENDOR", sourceId: "wov-a", url: "https://drive.google.com/file/d/test/view" }) }), "CAR-A", 7, user, service)).status).toBe(201);
  expect((await handlePanelMediaUploadRoute(new Request(`${base}/upload?source=VENDOR&sourceId=wov-a&filename=a.jpg`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: new Uint8Array([255,216,255,0]) }), "CAR-A", 7, user, service)).status).toBe(200);
  expect((await handlePanelMediaRoute(new Request(base), "CAR-A", 7, user, service)).status).toBe(403);
  expect((await handlePanelMediaRoute(new Request(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "INITIAL", sourceId: "7", url: "https://drive.google.com/file/d/test/view" }) }), "CAR-A", 7, user, service)).status).toBe(403);
});

test("upload route rejects invalid type, missing destination, and mismatched byte length", async () => {
  const { service } = fixture();
  const base = "http://localhost/api/units/CAR-A/master-panels/7/media/upload";
  const request = (url: string, headers: HeadersInit = { "Content-Type": "image/jpeg" }) => new Request(url, { method: "POST", headers, body: new Uint8Array([255, 216, 255, 0]) });
  expect((await handlePanelMediaUploadRoute(request(base), "CAR-A", 7, auth(session()), service)).status).toBe(400);
  expect((await handlePanelMediaUploadRoute(request(`${base}?source=INITIAL&sourceId=7&filename=a.jpg`, { "Content-Type": "image/svg+xml" }), "CAR-A", 7, auth(session()), service)).status).toBe(400);
  expect((await handlePanelMediaUploadRoute(request(`${base}?source=INITIAL&sourceId=7&filename=a.jpg`, { "Content-Type": "image/jpeg", "Content-Length": "8" }), "CAR-A", 7, auth(session()), service)).status).toBe(400);
});

test("repository uses exact master panel and unit association and scopes all actual IDs", async () => {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const pool = { query: async (sql: string, values: unknown[]) => {
    queries.push({ sql, values });
    if (sql.includes("FROM sm_jobdesc_actual")) return [[{ actualId: "a", jobName: "Cek", description: "", employeeName: "A", workDate: "2026-11-17", submitted: 0 }, { actualId: "b", jobName: "Cek", description: "", employeeName: "B", workDate: "2026-11-16", submitted: 1 }], []];
    if (sql.includes("FROM masterpanel_images")) return [[], []];
    return [[{ id: "TEMP:1", sourceId: "a", url: "https://fixture.invalid/a.jpg", caption: null, date: null, photoType: "BEFORE" }], []];
  } } as unknown as Pool;
  const repo = new MySqlPanelMediaRepository({ CLIENT_DB_NAME: "client", PURCHASE_DB_NAME: "purchase" } as ApiEnv, () => pool, { findUnitSummary: async () => null });
  const params: PanelMediaScope = { ...context, employeeId: "E", scope: { ...scope, canViewAllUnits: false, divisionIds: [3] } };
  expect(await repo.findPanel("CAR-A", 7, "E", params.scope)).toBeNull();
  expect(queries.length).toBe(0);
  await repo.listInitial(params);
  expect(queries[0]!.values).toEqual(["CAR-A", 7]);
  const data = await repo.listJobs(params);
  expect(queries[1]!.sql).toContain("cd.car_id = ? AND cd.panel_id = ?");
  expect(queries[1]!.values).toEqual(["CAR-A", 7, 3]);
  expect(queries[2]!.values).toEqual(["a", "b", "a", "b"]);
  expect(data.destinations[1]!.canUpload).toBe(false);
  expect(data.media[0]!.sourceId).toBe("a");
});

test("vendor reads retain available canonical parent columns and database access is required for writes", async () => {
  for (const columns of [
    [{ tableName: "pur_pr_header", columnName: "panel_id" }],
    [{ tableName: "vnd_wo_vendor", columnName: "master_panel_id" }, { tableName: "pur_pr_header", columnName: "master_panel_id" }],
    [],
  ]) {
    const queries: string[] = [];
    const pool = {
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.includes("information_schema")) return [[...columns, { tableName: "vnd_wo_vendor_media", columnName: "wov_id" }], []];
        return [[], []];
      },
      execute: async (sql: string) => { queries.push(sql); return [{ insertId: 1, affectedRows: 1 }, []]; },
    } as unknown as Pool;
    const repo = new MySqlPanelMediaRepository({ PURCHASE_DB_NAME: "purchase" } as ApiEnv, () => pool, { findUnitSummary: async () => null });
    const params = { ...context, employeeId: "E", scope };
    await repo.listVendor(params);
    await expect(repo.findVendorPanel("wov-a", "E", scope)).rejects.toThrow("FORBIDDEN");
    await expect(repo.createVendor({ ...context, sourceId: "wov-a", url: "https://fixture.invalid/a.jpg", caption: null, mediaType: "PHOTO", employeeId: "E" })).rejects.toThrow("FORBIDDEN");
    const sourceQueries = queries.filter((sql) => sql.includes("FROM `purchase`.`vnd_wo_vendor` w"));
    expect(sourceQueries.length).toBe(1);
    for (const sql of sourceQueries) {
      expect(sql.includes("w.master_panel_id")).toBe(columns.some((column) => column.tableName === "vnd_wo_vendor"));
      expect(sql.includes("pr.master_panel_id")).toBe(columns.some((column) => column.tableName === "pur_pr_header" && column.columnName === "master_panel_id"));
      expect(sql.includes("pr.panel_id")).toBe(columns.some((column) => column.tableName === "pur_pr_header" && column.columnName === "panel_id"));
    }
  }
});

test("SPF destinations preserve period lock and scope through their actual ledger source", async () => {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const pool = { query: async (sql: string, values: unknown[]) => {
    queries.push({ sql, values });
    if (sql.includes("FROM `client`.`sm_progress_items`")) return [[{ id: "spf-a", label: "Report", date: "2026-11-17", editable: 0 }], []];
    return [[{ id: "media-a", sourceId: "spf-a", url: "https://fixture.invalid/spf.jpg", caption: null, date: null }], []];
  } } as unknown as Pool;
  const repo = new MySqlPanelMediaRepository({ CLIENT_DB_NAME: "client" } as ApiEnv, () => pool, { findUnitSummary: async () => null });
  const data = await repo.listSpf({ ...context, employeeId: "E", scope: { ...scope, canViewAllUnits: false, divisionIds: [3], managedDivisionIds: [4] } });
  expect(queries[0]!.values).toEqual(["CAR-A", 7, 3, 4]);
  expect(queries[0]!.sql).toContain("COALESCE(i.master_panel_id, i.panel_id) = ?");
  expect(queries[0]!.sql).toContain("l.id COLLATE utf8mb4_unicode_ci = i.source_id COLLATE utf8mb4_unicode_ci");
  expect(queries[0]!.sql).toContain("('DRAFT', 'REJECTED')");
  expect(data.destinations[0]!.canUpload).toBe(false);
  expect(data.media[0]!.processUrl).toBe("/spf/items/spf-a");
});

test("survey-only staff can read and attach initial photos while retaining source and unit scope", async () => {
  const { service, calls } = fixture();
  const user = auth(session(["UNIT_CATALOG_SURVEY"]));
  const base = "http://localhost/api/units/CAR-A/master-panels/7/media";
  const read = await handlePanelMediaRoute(new Request(base), "CAR-A", 7, user, service);
  expect(read.status).toBe(200);
  expect((await read.json()).data.destinations).toMatchObject([{ source: "INITIAL", canUpload: true }]);
  for (let i = 0; i < 2; i++) {
    expect((await handlePanelMediaRoute(new Request(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "INITIAL", sourceId: "7", url: `https://drive.google.com/file/d/photo-${i}/view`, caption: `Temuan ${i}` }) }), "CAR-A", 7, user, service)).status).toBe(201);
  }
  expect((await handlePanelMediaUploadRoute(new Request(`${base}/upload?source=INITIAL&sourceId=7&filename=a.jpg`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: new Uint8Array([255, 216, 255, 0]) }), "CAR-A", 7, user, service)).status).toBe(200);
  expect(calls.filter(c => c === "write-initial:CAR-A:7")).toHaveLength(2);
  expect(calls).not.toContain("JOBDESC"); expect(calls).not.toContain("VENDOR");
  for (const source of ["VENDOR", "JOBDESC", "SPF", "CATALOG"]) {
    expect((await handlePanelMediaRoute(new Request(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source, sourceId: "7", url: "https://drive.google.com/file/d/a/view" }) }), "CAR-A", 7, user, service)).status).toBeGreaterThanOrEqual(400);
  }
  expect((await handlePanelMediaRoute(new Request(base), "CAR-B", 7, user, service)).status).toBe(404);
  expect((await handlePanelMediaUploadRoute(new Request(`${base}/upload?source=INITIAL&sourceId=8&filename=a.jpg`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: new Uint8Array([255, 216, 255, 0]) }), "CAR-A", 7, user, service)).status).toBe(404);
});

test("survey photo lookup follows Pendataan unit access but related work and vendor queries keep actor scope", async () => {
  const actor = session(["UNIT_CATALOG_SURVEY", "GALLERY_VIEW", "VENDOR_VIEW"]);
  actor.user.scope = {canViewAllUnits:false,canViewAssignedUnits:false,divisionIds:[],managedDivisionIds:[],unitIds:[]};
  const original = actor.user.scope;
  let lookups=0;
  const {service} = fixture({
    findPanel: async (unitId,panelId,employeeId,access) => {
      expect(access.canViewAllUnits).toBe(true);expect(employeeId).toBe(actor.user.employeeId);lookups++;
      return unitId===context.unitId && panelId===7 ? context : null;
    },
    listJobs: async params => { expect(params.scope).toBe(original);return {media:[],destinations:[]}; },
    listVendor: async params => { expect(params.scope).toBe(original);return {media:[],destinations:[]}; },
  });
  expect((await service.getCollection(actor,"CAR-A",7))?.panelId).toBe(7);
  await service.create(actor,"CAR-A",7,{source:"INITIAL",sourceId:"7",url:"https://drive.google.com/file/d/real-reference/view",mediaType:"PHOTO"});
  expect(lookups).toBe(2);expect(actor.user.scope).toBe(original);expect(original.canViewAllUnits).toBe(false);
});
