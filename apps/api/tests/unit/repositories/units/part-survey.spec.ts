import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { ApiEnv } from "@/config/env";
import { UnitsRepository } from "@/repositories/units/units.repo";
import { DefaultUnitsService } from "@/services/units/units.service";
import { uppercaseOperationalData } from "@/lib/operational-display";

const version = (notes: string | null) => createHash("sha256").update(JSON.stringify(notes)).digest("hex");
const scope = { canViewAllUnits: false, canViewAssignedUnits: true, unitIds: ["CAR"], divisionIds: [12], managedDivisionIds: [] };
const params = { unitId: "CAR", panelId: 7, employeeId: "PIC", actorId: "PIC", scope };
const env = { PURCHASE_DB_NAME: "purchase", WAREHOUSE_DB_NAME: "warehouse" } as ApiEnv;

type SurveyFields = { notes: string | null; partNumber: string | null; qty: number; initialCondition: string | null; currentStatus: string | null };

function fixture(options: Partial<SurveyFields> & { accessible?: boolean; missing?: boolean; fail?: boolean } = {}) {
  const fields: SurveyFields = { notes: null, partNumber: "PN-OLD", qty: 2, initialCondition: "GOOD", currentStatus: "INSTALLED" };
  for (const key of Object.keys(fields) as Array<keyof SurveyFields>) {
    if (options[key] !== undefined) Object.assign(fields, { [key]: options[key] });
  }
  const updates: Array<{ sql: string; values: unknown[] }> = [];
  let locked = false;
  let writes = 0, commits = 0, rollbacks = 0;
  const connection = {
    beginTransaction: async () => { locked = false; }, commit: async () => { commits++; }, rollback: async () => { rollbacks++; }, release: () => {},
    query: async (sql: string, values: unknown[]) => {
      if (sql.includes("FROM cars")) return [[{ id: values[0] }]];
      if (sql.includes("SELECT notes FROM master_panels")) {
        expect(sql.endsWith("FOR UPDATE")).toBe(true);
        expect(values).toEqual([7, "CAR"]);
        locked = true;
        return [options.missing ? [] : [{ notes: fields.notes }]];
      }
      if (sql.includes("SELECT id FROM master_panels")) return [[{ id: 7 }]];
      if (sql.includes("FROM sm_employee")) return [[{ divisionId: 12 }]];
      if (sql.includes("FROM sm_panel_findings")) return [[]];
      throw Error("Unexpected query");
    },
    execute: async (sql: string, values: unknown[]) => {
      expect(locked).toBe(true);
      if (sql.startsWith("INSERT INTO sm_panel_findings")) return [{ affectedRows: 1 }];
      expect(values.slice(-3)).toEqual(["PIC", 7, "CAR"]);
      const assignments = /^UPDATE master_panels SET (.+), updated_by = \?, updated_at = CURRENT_TIMESTAMP WHERE id = \? AND car_id = \?$/u.exec(sql);
      assert.ok(assignments, "only the scoped survey UPDATE is allowed");
      const columns = assignments[1].split(", ");
      expect(values.length).toBe(columns.length + 3);
      const names: Record<string, keyof SurveyFields> = { notes: "notes", part_number: "partNumber", qty: "qty", initial_condition: "initialCondition", current_status: "currentStatus" };
      const changes = Object.fromEntries(columns.map((assignment, index) => {
        const match = /^(\w+) = \?$/u.exec(assignment);
        assert.ok(match && names[match[1]], "structural and inventory fields must not be updated");
        return [names[match[1]], values[index]];
      }));
      if (options.fail) throw Error("WRITE_FAILED");
      updates.push({ sql, values: [...values] });
      Object.assign(fields, changes); writes++;
      return [{ affectedRows: 1 }];
    },
  };
  const repository = new UnitsRepository(() => ({ getConnection: async () => connection }) as never, env);
  repository.findUnitSummary = async () => options.accessible === false ? null : { unitId: "CAR" } as never;
  Object.assign(repository, { findUnitPanelRow: async () => ({ id: 7, carId: "CAR", ...fields, name: "DOORTRIM LH", category: "INTERIOR", section: "PINTU", parentId: 3, isActive: 1 }) });
  return { repository, updates, state: () => ({ ...fields, writes, commits, rollbacks }) };
}

test("part without any jobdesc can save findings and repair steps without changing structure", async () => {
  const f = fixture();
  const result = await f.repository.updateUnitPanelSurvey({ ...params, input: { notes: " Temuan: retak.\nLangkah perbaikan: repair. ", expectedNotesVersion: version(null) } });
  expect(result.after).toMatchObject({ notes: "Temuan: retak.\nLangkah perbaikan: repair.", parentId: 3, name: "DOORTRIM LH" });
  expect(result.after.notesVersion).toBe(version(result.after.notes!));
  expect(f.updates[0]).toEqual({
    sql: "UPDATE master_panels SET notes = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND car_id = ?",
    values: ["Temuan: retak.\nLangkah perbaikan: repair.", "PIC", 7, "CAR"],
  });
  expect(result.after).toMatchObject({ partNumber: "PN-OLD", qty: 2, initialCondition: "GOOD", currentStatus: "INSTALLED" });
  expect(f.state()).toMatchObject({ writes: 1, commits: 1, rollbacks: 0 });
});

test("survey metadata reaches the scoped UPDATE, fresh record and audit with zero quantity", async () => {
  const f = fixture({ notes: "Retak" });
  const audit: unknown[] = [];
  const service = new DefaultUnitsService(f.repository, { log: async (entry: unknown) => { audit.push(entry); } } as never);
  const record = await service.updateUnitPanelSurvey({ user: { employeeId: "PIC", fullName: "Nama PIC", permissions: [], scope } } as never, "CAR", 7, {
    notes: "Repair", expectedNotesVersion: version("Retak"), partNumber: "PN-7", qty: 0, initialCondition: "DAMAGED", currentStatus: "REMOVED",
  });
  expect(f.updates).toEqual([{
    sql: "UPDATE master_panels SET notes = ?, part_number = ?, qty = ?, initial_condition = ?, current_status = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND car_id = ?",
    values: ["Repair", "PN-7", 0, "DAMAGED", "REMOVED", "PIC", 7, "CAR"],
  }]);
  expect(record).toMatchObject({ notes: "Repair", partNumber: "PN-7", qty: 0, initialCondition: "DAMAGED", currentStatus: "REMOVED", parentId: 3, name: "DOORTRIM LH", category: "INTERIOR", section: "PINTU" });
  expect(audit.length).toBe(1);
  expect(audit[0]).toMatchObject({
    action: "unit_panel.survey", actorId: "PIC", recordId: "7",
    oldValue: { unitId: "CAR", notes: "Retak", partNumber: "PN-OLD", qty: 2, initialCondition: "GOOD", currentStatus: "INSTALLED" },
    newValue: { unitId: "CAR", notes: "Repair", partNumber: "PN-7", qty: 0, initialCondition: "DAMAGED", currentStatus: "REMOVED" },
  });
  expect(f.state()).toMatchObject({ writes: 1, commits: 1, rollbacks: 0 });
});

test("metadata-only concurrent changes invalidate survey version even when notes version is unchanged", async () => {
  for (const change of [{ partNumber: "PN-NEW" }, { qty: 0 }, { initialCondition: "DAMAGED" }, { currentStatus: "REMOVED" }]) {
    const f = fixture({ notes: "Retak" });
    const first = await f.repository.updateUnitPanelSurvey({ ...params, input: { notes: "Retak", expectedNotesVersion: version("Retak") } });
    expect(/^[a-f0-9]{64}$/u.test(first.after.surveyVersion ?? "")).toBe(true);
    const second = await f.repository.updateUnitPanelSurvey({ ...params, input: {
      notes: "Retak", expectedNotesVersion: first.after.notesVersion!, expectedSurveyVersion: first.after.surveyVersion, ...change,
    } });
    expect(second.after.notesVersion).toBe(first.after.notesVersion);
    expect(second.after.surveyVersion).not.toBe(first.after.surveyVersion);
    const beforeStaleWrite = f.state();
    await assert.rejects(() => f.repository.updateUnitPanelSurvey({ ...params, input: {
      notes: "Stale", expectedNotesVersion: first.after.notesVersion!, expectedSurveyVersion: first.after.surveyVersion, partNumber: "STALE-PN",
    } }), /UNIT_PANEL_SURVEY_CONFLICT/);
    expect(f.state()).toEqual({ ...beforeStaleWrite, rollbacks: 1 });
    expect(f.updates.length).toBe(2);
  }
});

test("explicit null clears nullable survey fields while omitted metadata and zero survive notes-only edits", async () => {
  const f = fixture({ notes: "Retak", qty: 0 });
  const cleared = await f.repository.updateUnitPanelSurvey({ ...params, input: {
    notes: null, expectedNotesVersion: version("Retak"), partNumber: null, initialCondition: null, currentStatus: null,
  } });
  expect(f.updates[0].values).toEqual([null, null, null, null, "PIC", 7, "CAR"]);
  expect(f.updates[0].sql.includes("qty = ?")).toBe(false);
  expect(cleared.after).toMatchObject({ notes: null, partNumber: null, initialCondition: null, currentStatus: null, qty: 0 });
  expect(cleared.after.notesVersion).toBe(version(null));
  const edited = await f.repository.updateUnitPanelSurvey({ ...params, input: {
    notes: "  ", expectedNotesVersion: cleared.after.notesVersion!, expectedSurveyVersion: cleared.after.surveyVersion,
  } });
  expect(f.updates[1].values).toEqual([null, "PIC", 7, "CAR"]);
  expect(edited.after).toMatchObject({ notes: null, partNumber: null, initialCondition: null, currentStatus: null, qty: 0 });
  expect(edited.after.surveyVersion).toBe(cleared.after.surveyVersion);
});

test("version does not depend on uppercased display notes and rejects stale writes", async () => {
  const f = fixture({ notes: "Mixed Case" });
  await f.repository.updateUnitPanelSurvey({ ...params, input: { notes: "Revisi", expectedNotesVersion: version("Mixed Case") } });
  await assert.rejects(() => f.repository.updateUnitPanelSurvey({ ...params, input: { notes: "Stale", expectedNotesVersion: version("Mixed Case") } }), /UNIT_PANEL_SURVEY_CONFLICT/);
  expect(f.state()).toMatchObject({ notes: "Revisi", writes: 1, rollbacks: 1 });
});

test("wire capitalization preserves the version; survey changes audit only notes without inventory sync", async () => {
  const f = fixture({ notes: "Mixed Case" });
  const audit: unknown[] = [];
  const service = new DefaultUnitsService(f.repository, { log: async (entry: unknown) => { audit.push(entry); } } as never);
  const record = await service.updateUnitPanelSurvey({ user: { employeeId: "PIC", fullName: "Nama PIC", permissions: [], scope } } as never, "CAR", 7, { notes: "Perbaikan", expectedNotesVersion: version("Mixed Case") });
  const wire = uppercaseOperationalData({ data: { record } });
  expect(wire.data.record.notes).toBe("PERBAIKAN");
  expect(wire.data.record.notesVersion).toBe(version("Perbaikan"));
  expect(wire.data.record.surveyVersion).toBe(record.surveyVersion);
  expect(audit[0]).toMatchObject({ action: "unit_panel.survey", oldValue: { notes: "Mixed Case" }, newValue: { notes: "Perbaikan" } });
  const entry = audit[0] as { oldValue: unknown; newValue: unknown };
  expect(entry.oldValue).toEqual({ unitId: "CAR", notes: "Mixed Case" });
  expect(entry.newValue).toEqual({ unitId: "CAR", notes: "Perbaikan" });
});

test("foreign unit, missing part and write failure never commit", async () => {
  for (const [options, error] of [[{ accessible: false }, /UNIT_NOT_FOUND/], [{ missing: true }, /UNIT_PANEL_NOT_FOUND/], [{ fail: true }, /WRITE_FAILED/]] as const) {
    const f = fixture(options);
    await assert.rejects(() => f.repository.updateUnitPanelSurvey({ ...params, input: { notes: "x", expectedNotesVersion: version(null) } }), error);
    expect(f.state().commits).toBe(0);
    expect(f.state().writes).toBe(0);
  }
});

test("Countdown metadata contains real division and employee names, independent of PIC ID", async () => {
  let query = "";
  const repository = new UnitsRepository(() => ({ query: async (sql: string) => {
    if (sql.includes("'COUNTDOWN' AS type")) {
      query = sql;
      return [[{ type: "COUNTDOWN", id: "CORE", title: "REPAIR", divisionName: "ENGINE", picPlan: "PIC-1", picName: "NAMA PIC", targetHours: 2, remainingHours: 2, progressPercent: 0 }]];
    }
    return [[]];
  } }) as never, env);
  repository.findUnitSummary = async () => ({ unitId: "CAR", unitName: "UNIT" }) as never;
  Object.assign(repository, { findUnitPanelRow: async () => ({ id: 7, carId: "CAR", name: "PART", section: "PINTU", notes: "Temuan", isActive: 1 }) });
  const detail = await repository.findUnitPanelDetail(params);
  expect(query).toContain("LEFT JOIN sm_employee pic ON pic.employee_id = cd.pic_plan");
  expect(detail?.activities[0].metadata).toMatchObject({ divisionName: "ENGINE", picName: "NAMA PIC", picPlan: "PIC-1" });
  expect(detail?.panel.notes).toBe("Temuan");
});
