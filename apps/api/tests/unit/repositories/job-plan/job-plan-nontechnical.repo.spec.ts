import { describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { createJobPlanAdditionalCountdownRequestSchema } from "@smsystem/contracts/job-plan";
import { MySqlJobPlanRepository } from "../../../../src/repositories/job-plan/job-plan.repo";
import { sanitizeJobPlanGridQuery } from "../../../../src/services/job-plan/query";

const scope = { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
const actor = { employeeId: "EMP-1", actorId: "EMP-1", actorName: "Tester", scope };

function harness(input: { existingType?: unknown; selectedId?: boolean; duplicateType?: unknown; missingPanel?: boolean;
  invalidPic?: boolean; workshopRows?: unknown[] } = {}) {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  let rolledBack = false;
  let committed = false;
  let coreId = "CD-1";
  let insertedJobType = "JOB-1";
  let insertAttempted = false;
  const connection = {
    beginTransaction: async () => undefined,
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => undefined,
    query: async (sql: string, values: unknown[] = []) => {
      statements.push({ sql, values });
      if (sql.includes("FROM sm_divisi selected_division") && sql.includes("sm_employee")) {
        return [input.invalidPic ? [] : [{ divisionId: values[0] }]];
      }
      if (sql.includes("FROM cars") && sql.includes("unit_type AS unitType")) return [input.workshopRows ?? [{
        id: "431eaa03-b131-5800-875b-f00da74e45f1", unitName: "Workshop", unitType: "VIRTUAL",
      }]];
      if (sql.includes("UPPER(job_name)")) {
        if (input.existingType !== undefined) return [[{ id: "JOB-EXISTING", isTeknis: input.existingType }]];
        if (insertAttempted && input.duplicateType !== undefined) return [[{ id: "JOB-WINNER", isTeknis: input.duplicateType }]];
        return [[]];
      }
      if (sql.includes("INSERT INTO master_job_types")) {
        insertAttempted = true;
        insertedJobType = String(values[0]);
        if (input.duplicateType !== undefined) throw Object.assign(new Error("Duplicate name"), { code: "ER_DUP_ENTRY" });
        return [{}];
      }
      if (sql.includes("FROM master_job_types") && !sql.includes("FROM master_job_types mjt")) {
        return [[{ id: values[0], isTeknis: input.existingType !== undefined ? input.existingType : input.duplicateType ?? 0 }]];
      }
      if (sql.includes("FROM master_job_types mjt")) return [[{ id: insertedJobType }]];
      if (sql.includes("FROM cars c")) return [input.missingPanel ? [] : [{
        carId: values[3], unitName: "Unit A", panelId: values[1], panelName: values[1] ? "Panel A" : null,
        divisionId: values[0], divisionName: "BODY WORK", jobTypeId: insertedJobType, jobName: "Aktivitas non-produksi",
      }]];
      if (sql.includes("FROM sm_jobdesc_countdown jc")) return [[{
        coreId, carId: "CAR-1", unitName: "Unit A", panelId: 11,
        divisionId: 10, divisionName: "BODY WORK", remainingHours: 8,
        currentStatus: "PLAN", progressPercent: 0,
      }]];
      return [[]];
    },
    execute: async (sql: string, values: unknown[] = []) => {
      statements.push({ sql, values });
      if (sql.includes("INSERT INTO sm_jobdesc_countdown")) coreId = String(values[0]);
      return [{}];
    },
  };
  const repository = new MySqlJobPlanRepository(() => ({ getConnection: async () => connection }) as never);
  const request = createJobPlanAdditionalCountdownRequestSchema.parse({
    carId: "CAR-1", divisionId: 10, panelId: 11, jobTypeId: input.selectedId ? "JOB-SELECTED" : null,
    jobTypeName: "Cleanup", taskDate: "2026-11-04", deadlineDate: "2026-11-04",
    targetHours: 1, jobDescription: "Cleanup", isNonTechnicalJob: true, picPlan: "EMP-1",
  });
  return { repository, statements, request, rollback: () => rolledBack, commit: () => committed };
}

describe("additional Job Plan nontechnical classification", () => {
  it("keeps the nontechnical request flag and defaults old callers to technical", () => {
    const { request } = harness();
    expect(request.isNonTechnicalJob).toBe(true);
    const { isNonTechnicalJob: _flag, ...legacy } = request;
    expect(createJobPlanAdditionalCountdownRequestSchema.parse(legacy).isNonTechnicalJob).toBe(false);
    expect(createJobPlanAdditionalCountdownRequestSchema.safeParse({ ...legacy, isNonTechnicalJob: "true" }).success).toBe(false);
  });

  it("creates a nontechnical job type and its countdown without changing another job type", async () => {
    const h = harness();
    await h.repository.createAdditionalCountdown(actor, h.request);
    const insert = h.statements.find(({ sql }) => sql.includes("INSERT INTO master_job_types"));
    expect(insert?.values[3]).toBe(0);
    expect(insert?.values[2]).toBe("Aktivitas non-produksi");
    expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_countdown"))).toBe(true);
    expect(h.statements.some(({ sql }) => /UPDATE\s+master_job_types/u.test(sql))).toBe(false);
    expect(h.commit()).toBe(true);
  });

  it("keeps the technical default for a new job type", async () => {
    const h = harness();
    await h.repository.createAdditionalCountdown(actor, { ...h.request, isNonTechnicalJob: false });
    expect(h.statements.find(({ sql }) => sql.includes("INSERT INTO master_job_types"))?.values[3]).toBe(1);
  });

  it("reuses the generic nontechnical type without inserting another job type", async () => {
    const h = harness({ existingType: 0 });
    await h.repository.createAdditionalCountdown(actor, h.request);
    expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO master_job_types"))).toBe(false);
    expect(h.commit()).toBe(true);
  });

  it("preserves legacy selected types when the checkbox is unchecked", async () => {
    const h = harness({ existingType: 1, selectedId: true });
    await h.repository.createAdditionalCountdown(actor, { ...h.request, isNonTechnicalJob: false });
    expect(h.commit()).toBe(true);
    expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO master_job_types"))).toBe(false);
  });

  for (const existingType of [0, "0", false]) {
    it(`validates selected nontechnical type then uses the generic type (${String(existingType)})`, async () => {
      const h = harness({ existingType, selectedId: true });
      await h.repository.createAdditionalCountdown(actor, h.request);
      expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO master_job_types"))).toBe(false);
      const lookup = h.statements.find(({ sql }) => sql.includes("UPPER(job_name)"));
      expect(lookup?.values).toEqual([10, "Aktivitas non-produksi"]);
      expect(h.commit()).toBe(true);
    });
  }

  for (const selectedId of [false, true]) {
    for (const existingType of [1, true, null]) {
      it(`rejects an existing technical ${selectedId ? "selected ID" : "generic name"} (${String(existingType)}) before countdown creation`, async () => {
        const h = harness({ existingType, selectedId });
        await rejects(h.repository.createAdditionalCountdown(actor, h.request), /JOB_TYPE_CLASSIFICATION_MISMATCH/u);
        expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_countdown"))).toBe(false);
        expect(h.rollback()).toBe(true);
      });
    }
  }

  it("checks the winning job type after a duplicate-name race", async () => {
    const h = harness({ duplicateType: 1 });
    await rejects(h.repository.createAdditionalCountdown(actor, h.request), /JOB_TYPE_CLASSIFICATION_MISMATCH/u);
    expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_countdown"))).toBe(false);
    expect(h.rollback()).toBe(true);
  });

  it("allows a matching nontechnical winner after a duplicate-name race", async () => {
    const h = harness({ duplicateType: 0 });
    await h.repository.createAdditionalCountdown(actor, h.request);
    expect(h.commit()).toBe(true);
  });

  it("rejects a missing Master Panel context before provisioning an additional countdown", async () => {
    const h = harness({ missingPanel: true });
    await rejects(h.repository.createAdditionalCountdown(actor, h.request), /ADDITIONAL_REFERENCE_INCOMPLETE/u);
    expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_countdown"))).toBe(false);
    expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_plan"))).toBe(false);
    expect(h.rollback()).toBe(true);
  });

  it("creates panel-free activity under the stable Workshop and preserves its title and panel text", async () => {
    const h = harness();
    await h.repository.createAdditionalCountdown({ ...actor, scope: { ...scope, canViewAllUnits: false } }, {
      ...h.request, carId: null, panelId: null, panelCustomNote: "Meja kerja", jobDescription: "Bersihkan meja",
    });
    const workshop = h.statements.find(({ sql }) => sql.includes("INSERT INTO cars"));
    expect(workshop?.values[0]).toBe("431eaa03-b131-5800-875b-f00da74e45f1");
    expect(workshop?.sql).toContain("ON DUPLICATE KEY UPDATE id = id");
    const inserted = h.statements.find(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_countdown"));
    expect(inserted?.values[1]).toBe("431eaa03-b131-5800-875b-f00da74e45f1");
    expect(inserted?.values[8]).toBe(null);
    expect(inserted?.values[9]).toBe("Bersihkan meja");
    expect(inserted?.values[18]).toBe("Meja kerja");
    expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO master_panels"))).toBe(false);
    expect(h.commit()).toBe(true);
  });

  it("resolves blank Workshop before checking its HOLD gate", async () => {
    const h = harness();
    await h.repository.createAdditionalCountdown(actor, { ...h.request, carId: "  ", panelId: null });
    const guard = h.statements.find(({ sql }) => sql.includes("SELECT status FROM cars"));
    expect(guard?.values).toEqual(["431eaa03-b131-5800-875b-f00da74e45f1"]);
  });

  for (const workshopRows of [[], [{ id: "other", unitName: "Workshop", unitType: "VIRTUAL" }],
    [{ id: "431eaa03-b131-5800-875b-f00da74e45f1", unitName: "Workshop", unitType: "PHYSICAL" }],
    [{ id: "431eaa03-b131-5800-875b-f00da74e45f1", unitName: "Other", unitType: "VIRTUAL" }],
    [{ id: "431eaa03-b131-5800-875b-f00da74e45f1", unitName: "Workshop", unitType: "VIRTUAL" }, { id: "duplicate" }]]) {
    it("rolls back an invalid or ambiguous Workshop identity", async () => {
      const h = harness({ workshopRows });
      await rejects(h.repository.createAdditionalCountdown(actor, { ...h.request, carId: null, panelId: null }), /ADDITIONAL_REFERENCE_INCOMPLETE/u);
      expect(h.rollback()).toBe(true);
      expect(h.statements.some(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_countdown"))).toBe(false);
    });
  }

  it("rejects an inactive, missing or different-division PIC before creating masters", async () => {
    const h = harness({ invalidPic: true });
    await rejects(h.repository.createAdditionalCountdown(actor, h.request), /ADDITIONAL_REFERENCE_INCOMPLETE/u);
    expect(h.statements.some(({ sql }) => /INSERT/u.test(sql))).toBe(false);
    expect(h.rollback()).toBe(true);
  });

  it("retains the selected child division and checks active PIC in exactly that division", async () => {
    const h = harness();
    await h.repository.createAdditionalCountdown(actor, { ...h.request, divisionId: 12 });
    const guard = h.statements.find(({ sql }) => sql.includes("FROM sm_divisi selected_division") && sql.includes("sm_employee"));
    expect(guard?.sql).toContain("e.division_id = selected_division.id");
    expect(guard?.sql).toContain("e.is_active = 1");
    expect(guard?.sql).toContain("FOR UPDATE");
    expect(guard?.values).toEqual([12, "EMP-1"]);
    const context = h.statements.find(({ sql }) => sql.includes("FROM cars c"));
    expect(context?.sql).toContain("selected_division.id AS divisionId");
    expect(h.statements.find(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_countdown"))?.values[2]).toBe(12);
  });

  it("uses PIC, activity, nullable panel text and ID, date and target to match nontechnical cores", async () => {
    const h = harness();
    await h.repository.createAdditionalCountdown(actor, { ...h.request, panelId: null, panelCustomNote: "Meja" });
    const lookup = h.statements.find(({ sql }) => sql.includes("FROM sm_jobdesc_countdown") && sql.includes("pic_plan = ?"));
    expect(lookup?.sql).toContain("panel_id <=> ?");
    expect(lookup?.sql).toContain("temuan_awal <=> ?");
    expect(lookup?.sql).toContain("work_description = ?");
    expect(lookup?.sql).toContain("start_date = ?");
    expect(lookup?.sql).toContain("target_hours = ?");
    expect(lookup?.values).toEqual(["CAR-1", 10, "EMP-1", "Cleanup", "Meja", null, "2026-11-04",
      h.statements.find(({ sql }) => sql.includes("INSERT INTO master_job_types"))?.values[0], 1]);
  });

  it("requires physical unit and panel for technical work", async () => {
    for (const patch of [{ carId: null }, { panelId: null }]) {
      const h = harness();
      await rejects(h.repository.createAdditionalCountdown(actor, { ...h.request, ...patch, isNonTechnicalJob: false }), /ADDITIONAL_REFERENCE_INCOMPLETE/u);
      expect(h.statements.some(({ sql }) => /INSERT/u.test(sql))).toBe(false);
    }
  });
});

describe("nontechnical Job Plan read references", () => {
  it("discovers only own active-division nontechnical Countdown references before any plan exists", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const repository = new MySqlJobPlanRepository(() => ({ query: async (sql: string, values: unknown[]) => {
      statements.push({ sql, values });
      return [[]];
    } }) as never);
    const member = { employeeId: "PIC-1", scope: { ...scope, canViewAllUnits: false } };
    await repository.listReferences({ ...member, mode: "all" });
    await repository.listOptions({ ...member, kind: "units", divisionId: 10 });
    await repository.listOptions({ ...member, kind: "jobdesc", unitId: "CAR-1", panelId: 11 });
    await repository.listOptions({ ...member, kind: "panels", unitId: "CAR-1", divisionId: 10 });
    const reads = statements.filter(({ sql }) => sql.includes("FROM sm_jobdesc_countdown jc"));
    expect(reads.length).toBe(4);
    for (const { sql, values } of reads) {
      expect(sql).toContain(".pic_plan = ?");
      expect(sql).toContain("self_job_type.is_teknis = 0");
      expect(sql).toContain("self_worker.division_id = ");
      expect(sql).toContain("self_worker.is_active = 1");
      expect(values.filter(value => value === "PIC-1").length).toBe(2);
    }
  });

  for (const isTeknis of [0, "0", false, 1, "1", true, null]) {
    it(`exposes database classification in all Countdown references and job type cache (${String(isTeknis)})`, async () => {
      const statements: string[] = [];
      const repository = new MySqlJobPlanRepository(() => ({ query: async (sql: string) => {
        statements.push(sql);
        if (sql.includes("FROM sm_jobdesc_countdown jc") || sql.includes("FROM master_job_types mjt")) return [[{
          value: "ROW-1", label: "Activity", carId: "CAR-1", unitName: "Workshop", divisionId: 10,
          divisionName: "DIV-10", panelId: null, jobName: "Activity", isTeknis, remainingHours: 1,
        }]];
        return [[]];
      } }) as never);
      const references = await repository.listReferences({ ...actor, mode: "all" });
      const draft = await repository.listDraftReferences({ ...actor, countdownIds: ["ROW-1"], panelIds: [] });
      const options = await repository.listOptions({ ...actor, kind: "jobdesc", unitId: "CAR-1", panelId: 11 });
      const expected = isTeknis == null ? null : [1, "1", true].includes(isTeknis);
      expect(references.countdowns[0]?.isTechnical).toBe(expected);
      expect(references.jobTypes[0]?.isTechnical).toBe(expected);
      expect(draft.countdowns.get("ROW-1")?.isTechnical).toBe(expected);
      expect((options[0] as { isTechnical?: boolean | null })?.isTechnical).toBe(expected);
      for (const sql of statements.filter(sql => sql.includes("FROM sm_jobdesc_countdown jc") || sql.includes("FROM master_job_types mjt"))) {
        expect(sql).toContain("mjt.is_teknis AS isTeknis");
      }
    });
  }

  it("uses activity section for titles and custom text only for nontechnical panels in operational SELECTs", async () => {
    const statements: string[] = [];
    const repository = new MySqlJobPlanRepository(() => ({ query: async (sql: string) => {
      statements.push(sql);
      return sql.includes("COUNT(*) AS total") ? [[{ total: 0 }]] : [[]];
    } }) as never);
    await repository.list({ ...actor, query: sanitizeJobPlanGridQuery(new URLSearchParams({ date: "2026-12-15" })) });
    await repository.listReferences({ ...actor, mode: "all" });
    await repository.listDraftReferences({ ...actor, countdownIds: ["ROW-1"], panelIds: [] });
    await repository.listOptions({ ...actor, kind: "jobdesc", unitId: "CAR-1", panelId: 11 });
    const reads = statements.filter(sql => sql.includes(" AS jobName") && sql.includes("sm_jobdesc_countdown jc"));
    expect(reads.length).toBe(4);
    for (const sql of reads) {
      expect(sql).toContain("mjt.job_name AS jobName");
      expect(sql).toContain("COALESCE(NULLIF(mp.name_part, ''), mp.panel_name) AS panelName");
      expect(sql.includes("jc.section_name")).toBe(false);
    }
    expect(statements.some(sql => /INSERT|UPDATE|DELETE/u.test(sql))).toBe(false);
  });
});
