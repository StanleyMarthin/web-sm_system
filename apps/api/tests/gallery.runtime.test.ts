import type { AuthUser } from "@smsystem/contracts/auth";
import type { GalleryRecord } from "@smsystem/contracts/gallery";
import { galleryQuerySchema } from "@smsystem/contracts/gallery";
import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import { describe, expect, test } from "bun:test";
import type {
  GalleryPhotoContext,
  GalleryPlanContext,
  GalleryRepository,
} from "@/repositories/gallery/gallery.repo";
import type { WebSession } from "@/services/auth/session.service";
import { DefaultGalleryService } from "@/services/gallery/gallery.service";
import type { JobPlanRuntimeReadModel } from "@/services/job-plan/job-plan-runtime-read-model";

const DATE = "2026-12-07";
const user: AuthUser = {
  employeeId: "EMP-1", fullName: "Viewer", email: null, roleId: 1, roleName: "mis", divisionId: 1,
  divisionName: "MIS", grade: "MIS", permissions: ["GALLERY_VIEW"],
  scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] },
};
const session = { sessionId: "s", sessionKey: "k", employeeId: "EMP-1", refreshToken: "r", mobileSessionKey: "m", deviceId: "d", user, createdAt: "x" } as WebSession;
const query = (extra: Record<string, unknown> = {}) => galleryQuerySchema.parse({ date: DATE, ...extra });

function item(id: string, state: JobPlanRuntimeReadItem["execution_state"], photos: Partial<Record<"before" | "process" | "after", string[]>>, extra: Partial<JobPlanRuntimeReadItem> = {}): JobPlanRuntimeReadItem {
  return {
    plan_id: id, core_id: `CORE-${id}`, car_id: `CAR-${id}`, panel_id: 7, division_id: 4, employee_id: "EMP-9",
    task_date: DATE, planned_start_minute: 480, planned_finish_minute: 540, planned_work_minutes: 60,
    approval_state: "APPROVED", execution_state: state, ledger_state: "UNMATERIALIZED", legacy_status: null,
    urgent: false, is_rework: false, is_overtime: false, is_priority: false, note: null, source: "V2_REDIS",
    unit_name: `Unit ${id}`, panel_name: "Panel", division_name: "Mekanik", employee_name: "Budi", countdown_name: "Job Native",
    jobdescription: `Kerja ${id}`, accumulated_work_minutes: 0, persisted_work_minutes: 0, unverified_work_minutes: 0,
    monitoring_history: [], live_state_available: true, read_only: false,
    photos: { before: [], process: [], after: [], ...photos }, ...extra,
  } as JobPlanRuntimeReadItem;
}

function planContext(id: string, extra: Partial<GalleryPlanContext> = {}): GalleryPlanContext {
  return {
    planId: id, countdownId: `CORE-${id}`, workDate: DATE, carId: `CAR-${id}`,
    unitName: `Unit ${id}`, customerName: `Customer ${id}`, divisionId: 4, divisionName: "Mekanik",
    panelId: 7, panelName: "Fender", partName: `Part ${id}`, jobTypeId: "JT-1", jobName: `Job ${id}`,
    jobDescription: `Kerja ${id}`, employeeId: "EMP-9", employeeName: "Budi", countdownStatus: "PROSES",
    ...extra,
  };
}

class Repo implements GalleryRepository {
  rows: GalleryRecord[] = [];
  totalOverride: number | null = null;
  contexts: GalleryPlanContext[] = [];
  materialized: Array<{ planId: string; actualId: string }> = [];
  urls: Array<{ actualId: string; photoType: "BEFORE" | "PROCESS" | "AFTER" | "DEFECT"; photoUrl: string }> = [];
  writes = 0;

  async listRows() {
    return { rows: this.rows, total: this.totalOverride ?? this.rows.length };
  }
  async listReferences() {
    return { units: [], divisions: [], panels: [], statuses: [] };
  }
  async listPlanContextsByPlanIds({ planIds }: { planIds: string[] }) {
    return this.contexts.filter((c) => planIds.includes(c.planId));
  }
  async findActualIdsByPlanIds(ids: string[]) {
    return this.materialized.filter((m) => ids.includes(m.planId));
  }
  async listPhotoUrlsByActualIds(actualIds: string[]) {
    return this.urls.filter((u) => actualIds.includes(u.actualId));
  }
  async getActualContext({ actualId }: { actualId: string }): Promise<GalleryPhotoContext | null> {
    const row = this.rows.find((r) => r.actualId === actualId);
    return row ? { ...row, submittedToLedger: row.submittedToLedger, countdownStatus: row.countdownStatus } as unknown as GalleryPhotoContext : null;
  }
  async listPhotosByActualId({ actualId }: { actualId: string }) {
    return this.urls.filter((u) => u.actualId === actualId).map((u, i) => ({
      photoId: `sql-${actualId}-${i}`, actualId, photoType: u.photoType, photoUrl: u.photoUrl, caption: null, source: "TEMP" as const,
      uploadedBy: "EMP-9", uploadedByName: "Budi", uploadedAt: "2026-12-07 08:00:00", canEdit: true, canDelete: true,
    }));
  }
  async findPhotoById() { return null; }
  async createPhoto(): Promise<never> { this.writes++; throw new Error("no"); }
  async updatePhoto(): Promise<never> { this.writes++; throw new Error("no"); }
  async deletePhoto() { this.writes++; }
}

function runtime(items: JobPlanRuntimeReadItem[], opts: { fail?: boolean } = {}) {
  const calls: string[] = [];
  const model: JobPlanRuntimeReadModel = {
    async listByCoreIds() { return []; },
    async listByDate(userId, date) { calls.push(`list:${userId}:${date}`); if (opts.fail) throw new Error("down"); return items; },
    async getByPlanId(userId, planId) { calls.push(`get:${userId}:${planId}`); if (opts.fail) throw new Error("down"); return items.find((i) => i.plan_id === planId) ?? null; },
  };
  return { model, calls };
}

const service = (repo: Repo, model: JobPlanRuntimeReadModel) =>
  new DefaultGalleryService(repo, { async createTicket() { throw new Error("no"); } }, { async log() {} }, model);

const fixture = [
  item("A", "RUNNING", { before: ["https://p/a-b.jpg"] }),
  item("B", "FINISHED_PENDING_VALIDATION", { before: ["https://p/b-b.jpg"], process: ["https://p/b-p.jpg"], after: ["https://p/b-a.jpg"] }, { progress_percent: 100 }),
  item("C", "NOT_STARTED", {}),
  item("D", "HOLD", {}), // day-end never-started HOLD: no start/segments/minutes -> excluded
  item("E", "HOLD", { before: ["https://p/e-b.jpg"] }, { accumulated_work_minutes: 25, actual_start: "2026-12-07T02:00:00+00:00" }),
];

describe("gallery runtime read path", () => {
  test("preserves per-photo captions before SQL materialization", async () => {
    const repo = new Repo();
    repo.contexts = [planContext("CAPTION")];
    const url = "https://p/before.jpg";
    const caption = "Busa bagian samping terlepas.\nPerlu direkatkan kembali.";
    const svc = service(repo, runtime([
      item("CAPTION", "RUNNING", { before: [url] }, { photo_captions: { [url]: caption } }),
    ]).model);
    const result = await svc.getPhotos(session, "runtime:CAPTION");
    expect(result?.photos[0]).toMatchObject({ photoUrl: url, caption, source: "RUNTIME" });
    expect(repo.writes).toBe(0);
  });

  test("shows started runtime tasks with scoped SQL metadata, excludes unstarted and never-played HOLD", async () => {
    const repo = new Repo();
    repo.contexts = [planContext("A"), planContext("B"), planContext("C"), planContext("D"), planContext("E")];
    const { model, calls } = runtime(fixture);
    const result = await service(repo, model).listGallery(session, query());
    expect(result.data.map((r) => r.actualId).sort()).toEqual(["runtime:A", "runtime:B", "runtime:E"]);
    const b = result.data.find((r) => r.actualId === "runtime:B")!;
    expect(b).toMatchObject({
      photoCount: 3, beforeCount: 1, processCount: 1, afterCount: 1,
      actualStatus: "done", partName: "Part B", jobName: "Job B", customerName: "Customer B",
      canUploadPhotos: false, recordSource: "RUNTIME", latestPhotoAt: null, submittedToLedger: false,
    });
    const e = result.data.find((r) => r.actualId === "runtime:E")!;
    expect(e).toMatchObject({ actualStatus: "pending", photoCount: 1 });
    expect(result.meta.total).toBe(3);
    expect(result.references.units.map((u) => u.value).sort()).toEqual(["CAR-A", "CAR-B", "CAR-E"]);
    expect(calls).toEqual([`list:EMP-1:${DATE}`]);
    expect(repo.writes).toBe(0);
  });

  test("enforces SQL AuthScope for runtime-only rows and detail (never trusts native alone)", async () => {
    const repo = new Repo();
    repo.contexts = [planContext("A")]; // Plan B is outside SQL AuthScope
    const svc = service(repo, runtime(fixture).model);
    const list = await svc.listGallery(session, query());
    expect(list.data.map((r) => r.planId)).toEqual(["A"]);
    expect(await svc.getPhotos(session, "runtime:A")).not.toBeNull();
    expect(await svc.getPhotos(session, "runtime:B")).toBeNull();
  });

  test("maps RUNNING with stale done status to onprogress and partial VALIDATED to onprogress", async () => {
    const repo = new Repo();
    repo.contexts = [planContext("R1"), planContext("V1")];
    const items = [
      item("R1", "RUNNING", { before: ["https://p/r1.jpg"] }, { execution_status: "done", progress_percent: 100 }),
      item("V1", "VALIDATED", { before: ["https://p/v1.jpg"] }, { execution_status: "onprogress", progress_percent: 60 }),
    ];
    const res = await service(repo, runtime(items).model).listGallery(session, query());
    expect(res.data.find((r) => r.planId === "R1")?.actualStatus).toBe("onprogress");
    expect(res.data.find((r) => r.planId === "V1")?.actualStatus).toBe("onprogress");
  });

  test("filters, sorts and paginates across the merged set without truncating", async () => {
    const repo = new Repo();
    repo.contexts = [planContext("A"), planContext("B")];
    const svc = service(repo, runtime(fixture.slice(0, 2)).model);
    expect((await svc.listGallery(session, query({ unitId: "CAR-A" }))).data.map((r) => r.planId)).toEqual(["A"]);
    expect((await svc.listGallery(session, query({ status: "done" }))).data.map((r) => r.planId)).toEqual(["B"]);
    expect((await svc.listGallery(session, query({ part: "part b" }))).data.map((r) => r.planId)).toEqual(["B"]);
    expect((await svc.listGallery(session, query({ search: "kerja b" }))).data.map((r) => r.planId)).toEqual(["B"]);
    const page2 = await svc.listGallery(session, query({ sortBy: "photoCount", sortDirection: "desc", limit: 1, page: 2 }));
    expect(page2.data.map((r) => r.planId)).toEqual(["A"]);
    expect(page2.meta).toMatchObject({ total: 2, totalPages: 2, hasPrev: true, hasNext: false });

    repo.totalOverride = 5001;
    await expect(svc.listGallery(session, query())).rejects.toThrow("GALLERY_MERGE_LIMIT_EXCEEDED");
  });

  test("attaches runtime extras to ONE primary actual when same plan has multiple SQL actuals, and resolves runtime ID after materialization even if runtime evicted", async () => {
    const repo = new Repo();
    const baseRow = (actualId: string): GalleryRecord => ({
      actualId, planId: "A", countdownId: "CORE-A", workDate: DATE, latestPhotoAt: null,
      carId: "CAR-A", unitName: "Unit A", customerName: null, divisionId: 4, divisionName: "Mekanik",
      panelId: 7, panelName: "Panel", partName: "Part", jobTypeId: null, jobName: "J", jobDescription: "D",
      employeeId: "EMP-9", employeeName: "Budi", actualStatus: "onprogress", countdownStatus: "PLAN",
      progressPercent: 0, photoCount: 1, beforeCount: 1, processCount: 0, afterCount: 0, defectCount: 0,
      submittedToLedger: false, canUploadPhotos: true, recordSource: "ACTUAL",
    });
    repo.rows = [baseRow("ACT-A-LATEST"), baseRow("ACT-A-OLDER")];
    repo.materialized = [{ planId: "A", actualId: "ACT-A-LATEST" }];
    repo.urls = [
      { actualId: "ACT-A-LATEST", photoType: "BEFORE", photoUrl: "https://p/a-b.jpg" },
      { actualId: "ACT-A-OLDER", photoType: "BEFORE", photoUrl: "https://p/a-old.jpg" },
    ];
    const withMore = [item("A", "RUNNING", { before: ["https://p/a-b.jpg"], process: ["https://p/a-p.jpg"] })];
    const svc = service(repo, runtime(withMore).model);

    const list = await svc.listGallery(session, query());
    expect(list.data).toHaveLength(2);
    expect(list.data.find((r) => r.actualId === "ACT-A-LATEST")).toMatchObject({ photoCount: 2, processCount: 1 });
    expect(list.data.find((r) => r.actualId === "ACT-A-OLDER")).toMatchObject({ photoCount: 1, processCount: 0 });

    const latestDetail = await svc.getPhotos(session, "ACT-A-LATEST");
    expect(latestDetail!.photos.map((p) => `${p.source}:${p.photoType}`)).toEqual(["TEMP:BEFORE", "RUNTIME:PROCESS"]);
    const olderDetail = await svc.getPhotos(session, "ACT-A-OLDER");
    expect(olderDetail!.photos.map((p) => `${p.source}:${p.photoType}`)).toEqual(["TEMP:BEFORE"]);

    // Old runtime selection resolves to materialized SQL actual EVEN when native runtime is evicted (returns null)
    const evictedSvc = service(repo, runtime([]).model);
    const resolved = await evictedSvc.getPhotos(session, "runtime:A");
    expect(resolved!.actual.actualId).toBe("ACT-A-LATEST");
    expect(resolved!.photos).toHaveLength(1);
    expect(resolved!.photos[0]!.source).toBe("TEMP");
  });

  test("runtime-only detail is read-only with stable ids, unknown/unstarted absent, and mutations rejected explicitly", async () => {
    const repo = new Repo();
    repo.contexts = [planContext("A"), planContext("B"), planContext("C")];
    const svc = service(repo, runtime(fixture).model);
    const first = await svc.getPhotos(session, "runtime:B");
    const second = await svc.getPhotos(session, "runtime:B");
    expect(first!.photos.map((p) => p.photoId)).toEqual(second!.photos.map((p) => p.photoId));
    expect(first!.photos.every((p) => p.source === "RUNTIME" && !p.canEdit && !p.canDelete && p.uploadedAt === "")).toBe(true);
    expect(first!.actual).toMatchObject({ canUploadPhotos: false, recordSource: "RUNTIME", submittedToLedger: false });
    expect(await svc.getPhotos(session, "runtime:C")).toBeNull();
    expect(await svc.getPhotos(session, "runtime:D")).toBeNull();
    expect(await svc.getPhotos(session, "runtime:NOPE")).toBeNull();

    await expect(svc.createPhoto(session, { actualId: "runtime:A", photoType: "AFTER", photoUrl: "https://drive.google.com/file/d/x/view" }))
      .rejects.toThrow("RUNTIME_PHOTO_READ_ONLY");
    await expect(svc.createUploadTicket(session, { actualId: "runtime:A", photoType: "AFTER", filename: "a.jpg", contentType: "image/jpeg", contentLength: 100 }))
      .rejects.toThrow("RUNTIME_PHOTO_READ_ONLY");
    expect(repo.writes).toBe(0);
  });

  test("forbidden/absent native retains SQL rows, upstream failure errors rather than empty gallery", async () => {
    const repo = new Repo();
    repo.rows = [{
      actualId: "ACT-SQL", planId: "SQL-1", countdownId: "CORE-SQL", workDate: DATE, latestPhotoAt: "2026-12-07 08:00:00",
      carId: "CAR-1", unitName: "Unit 1", customerName: null, divisionId: 4, divisionName: "Mekanik",
      panelId: 7, panelName: "Panel", partName: "Part", jobTypeId: null, jobName: "J", jobDescription: "D",
      employeeId: "EMP-9", employeeName: "Budi", actualStatus: "done", countdownStatus: "DONE",
      progressPercent: 100, photoCount: 1, beforeCount: 1, processCount: 0, afterCount: 0, defectCount: 0,
      submittedToLedger: false, canUploadPhotos: true, recordSource: "ACTUAL",
    }];
    repo.urls = [{ actualId: "ACT-SQL", photoType: "BEFORE", photoUrl: "https://p/sql.jpg" }];
    const emptyNativeSvc = service(repo, runtime([]).model);
    expect((await emptyNativeSvc.listGallery(session, query())).data.map((r) => r.actualId)).toEqual(["ACT-SQL"]);
    expect((await emptyNativeSvc.getPhotos(session, "ACT-SQL"))?.photos).toHaveLength(1);

    const down = service(repo, runtime(fixture, { fail: true }).model);
    await expect(down.listGallery(session, query())).rejects.toThrow("GALLERY_RUNTIME_UNAVAILABLE");
    await expect(down.getPhotos(session, "runtime:A")).rejects.toThrow("GALLERY_RUNTIME_UNAVAILABLE");
  });

  test("multi-actual plan keeps list photoCount and detail photos identical on primary actual without fallback", async () => {
    const repo = new Repo();
    const rowFor = (actualId: string, beforeCount: number, processCount: number): GalleryRecord => ({
      actualId, planId: "MULTI", countdownId: "CORE-M", workDate: DATE, latestPhotoAt: null,
      carId: "CAR-M", unitName: "Unit M", customerName: null, divisionId: 4, divisionName: "Mekanik",
      panelId: 7, panelName: "Panel", partName: "Part", jobTypeId: null, jobName: "J", jobDescription: "D",
      employeeId: "EMP-9", employeeName: "Budi", actualStatus: "onprogress", countdownStatus: "PLAN",
      progressPercent: 50, photoCount: beforeCount + processCount, beforeCount, processCount, afterCount: 0, defectCount: 0,
      submittedToLedger: false, canUploadPhotos: true, recordSource: "ACTUAL",
    });
    repo.rows = [rowFor("ACT-PRIMARY", 0, 1), rowFor("ACT-OLDER", 1, 0)];
    repo.materialized = [{ planId: "MULTI", actualId: "ACT-PRIMARY" }];
    repo.urls = [
      { actualId: "ACT-OLDER", photoType: "BEFORE", photoUrl: "https://p/beforeA.jpg" },
      { actualId: "ACT-PRIMARY", photoType: "PROCESS", photoUrl: "https://p/processB.jpg" },
    ];
    const items = [
      item("MULTI", "RUNNING", {
        before: ["https://p/beforeA.jpg"],
        process: ["https://p/processB.jpg"],
        after: ["https://p/afterC.jpg"],
      }),
    ];
    const svc = service(repo, runtime(items).model);

    const list = await svc.listGallery(session, query());
    const primaryRow = list.data.find((r) => r.actualId === "ACT-PRIMARY")!;
    const olderRow = list.data.find((r) => r.actualId === "ACT-OLDER")!;
    const primaryDetail = await svc.getPhotos(session, "ACT-PRIMARY");
    const olderDetail = await svc.getPhotos(session, "ACT-OLDER");

    expect(primaryRow.photoCount).toBe(3);
    expect(primaryDetail!.photos).toHaveLength(3);
    expect(olderRow.photoCount).toBe(1);
    expect(olderDetail!.photos).toHaveLength(1);

    // When canonical primary is absent from listRows, non-primary row must NOT receive runtime extras
    repo.rows = [rowFor("ACT-OLDER", 1, 0)];
    const listWithoutPrimary = await svc.listGallery(session, query());
    expect(listWithoutPrimary.data[0]!.photoCount).toBe(1);
  });
});
