import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { galleryQuerySchema } from "@smsystem/contracts/gallery";
import { MySqlGalleryRepository } from "@/repositories/gallery/gallery.repo";
import { resetApiEnvForTests } from "@/config/env";

const fixtureEnv = { DB_HOST: "127.0.0.1", DB_PORT: "3306", DB_USER: "tester", DB_PASS: "tester", DB_NAME: "gallery_test", REDIS_HOST: "127.0.0.1", REDIS_PORT: "6379" };
let previousEnv: Record<string, string | undefined>;

const scope = { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
const actor = { employeeId: "EMP-1", scope };
const actual = {
  actualId: "ACT-1", planId: "PLAN-1", countdownId: "CORE-1", carId: "CAR-1",
  unitName: "Unit A", divisionId: 4, divisionName: "MECHANIC", panelName: "Panel",
  partName: "Part", jobName: "Job", jobDescription: "Work", employeeId: "EMP-1",
  employeeName: "Worker", workDate: "2026-11-17", actualStatus: " DoNe ",
  countdownStatus: "DONE", submittedToLedger: 1,
};
const photo = {
  photoId: "PHOTO-1", actualId: "ACT-1", photoType: " pRoCeSs ",
  photoUrl: "https://storage.example/photo.jpg", caption: null, source: "TEMP",
  uploadedBy: "EMP-1", uploadedByName: "Worker", uploadedAt: "2026-11-17 08:00:00",
  canEdit: 1, canDelete: 1,
};

function repository(options: { locked?: boolean; affectedRows?: number; status?: string } = {}) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const repo = new MySqlGalleryRepository(() => ({
    query: async (sql: string, params: unknown[]) => {
      statements.push({ sql, params });
      if (sql.includes("COUNT(*) AS total")) return [[{ total: 1 }]];
      if (sql.includes("a.id AS actualId")) return [[{ ...actual, actualStatus: options.status ?? actual.actualStatus }]];
      if (sql.includes("WHERE tp.id = ? AND COALESCE(a.submitted_to_ledger, 0) = 0")) return [options.locked ? [] : [photo]];
      return [[photo]];
    },
    execute: async (sql: string, params: unknown[]) => {
      statements.push({ sql, params });
      return [{ affectedRows: options.affectedRows ?? 0 }];
    },
  }) as never);
  return { repo, statements };
}

describe("gallery repository boundaries", () => {
  beforeEach(() => {
    previousEnv = Object.fromEntries(Object.keys(fixtureEnv).map(key => [key, process.env[key]]));
    Object.assign(process.env, fixtureEnv);
    resetApiEnvForTests();
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetApiEnvForTests();
  });
  test("normalizes stored enum casing and masks TEMP photo mutations on final actuals", async () => {
    const { repo } = repository();
    const context = await repo.getActualContext({ ...actor, actualId: "ACT-1" });
    expect(context?.actualStatus).toBe("done");
    const photos = await repo.listPhotosByActualId({ ...actor, actualId: "ACT-1" });
    expect(photos[0]).toMatchObject({ photoType: "PROCESS", canEdit: false, canDelete: false });
    expect(await repo.findPhotoById({ ...actor, photoId: "PHOTO-1" })).toMatchObject({ canEdit: false, canDelete: false });
  });

  test("filters status and counts photo categories without relying on database collation", async () => {
    const { repo, statements } = repository();
    await repo.listRows({ ...actor, query: galleryQuerySchema.parse({ date: "2026-11-17", status: " dOnE " }) });
    for (const statement of statements) {
      expect(statement.sql).toContain("LOWER(TRIM(a.status)) = ?");
      expect(statement.params).toContain("done");
    }
    expect(statements[1].sql).toContain("UPPER(TRIM(tp.photo_type)) AS photoType");
    expect(statements[1].sql).toContain("UPPER(TRIM(lp.photo_type)) AS photoType");
  });

  test("guards SQL mutations when finalization races the service lookup", async () => {
    const { repo, statements } = repository({ locked: true });
    await expect(repo.updatePhoto("PHOTO-1", { caption: "changed" })).rejects.toThrow("PHOTO_MUTATION_LOCKED");
    await expect(repo.deletePhoto("PHOTO-1")).rejects.toThrow("PHOTO_MUTATION_LOCKED");
    await expect(repo.createPhoto({ actualId: "ACT-1", photoType: "PROCESS", photoUrl: photo.photoUrl, uploadedBy: "EMP-1", uploadedByName: "Worker" }))
      .rejects.toThrow("PHOTO_MUTATION_LOCKED");
    for (const statement of statements) {
      expect(statement.sql).toContain("COALESCE(a.submitted_to_ledger, 0) = 0");
      expect(statement.params).toContain(statement.sql.includes("INSERT INTO") ? "ACT-1" : "PHOTO-1");
    }
  });

  test("allows unchanged or empty updates when the actual is still editable", async () => {
    const { repo, statements } = repository({ affectedRows: 0 });
    expect((await repo.updatePhoto("PHOTO-1", { caption: null })).photoId).toBe("PHOTO-1");
    expect((await repo.updatePhoto("PHOTO-1", {})).photoId).toBe("PHOTO-1");
    expect(statements.filter(statement => statement.sql.includes("UPDATE "))).toHaveLength(1);
  });

  test("does not report a successful write as failed when finalization follows the write", async () => {
    const { repo } = repository({ locked: true, affectedRows: 1 });
    expect((await repo.updatePhoto("PHOTO-1", { caption: "saved before finalization" })).photoId).toBe("PHOTO-1");
  });

  test("rejects unknown actual status instead of inventing a valid state", async () => {
    const { repo } = repository({ status: "archived" });
    await expect(repo.getActualContext({ ...actor, actualId: "ACT-1" })).rejects.toThrow();
  });

  test("scopes plan metadata lookup and picks latest primary actual per plan", async () => {
    const statements: { sql: string; params: unknown[] }[] = [];
    const repo = new MySqlGalleryRepository(() => ({
      query: async (sql: string, params: unknown[]) => {
        statements.push({ sql, params });
        if (sql.includes("FROM `gallery_test`.`sm_jobdesc_plan` p")) {
          return [[{
            planId: "PLAN-1", countdownId: "CORE-1", workDate: "2026-12-07", carId: "CAR-1",
            unitName: "MB 500", customerName: "Client", divisionId: 4, divisionName: "MECHANIC",
            panelId: 9, panelName: "Fender", partName: "Left", jobTypeId: "JT-1", jobName: "Bongkar",
            jobDescription: "Desc", employeeId: "EMP-1", employeeName: "Budi", countdownStatus: "PROSES",
          }]];
        }
        return [[
          { planId: "PLAN-1", actualId: "ACT-LATEST" },
          { planId: "PLAN-1", actualId: "ACT-OLDER" },
        ]];
      },
      execute: async () => [{ affectedRows: 0 }],
    }) as never);

    const scoped = await repo.listPlanContextsByPlanIds({
      employeeId: "EMP-2",
      scope: { canViewAllUnits: false, canViewAssignedUnits: true, divisionIds: [4], managedDivisionIds: [], unitIds: ["CAR-1"] },
      planIds: ["PLAN-1", "PLAN-1"],
    });
    expect(scoped).toHaveLength(1);
    expect(scoped[0]).toMatchObject({ planId: "PLAN-1", partName: "Left", jobName: "Bongkar", customerName: "Client" });
    expect(statements[0]!.sql).toContain("car_project_assignment");
    expect(statements[0]!.sql).toContain("cd.division_id IN");
    expect(statements[0]!.sql).toContain("cd.car_id IN");

    const primaries = await repo.findActualIdsByPlanIds(["PLAN-1"]);
    expect(primaries).toEqual([{ planId: "PLAN-1", actualId: "ACT-LATEST" }]);
    expect(statements[1]!.sql).toContain("ORDER BY a.created_at DESC, a.id DESC");
  });
});
