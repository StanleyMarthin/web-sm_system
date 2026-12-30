import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { CountdownRepository } from "@/repositories/countdown/countdown.repo";

let db: Database;
let repository: CountdownRepository;
const scope = { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
const input = { commandId: "cut-1", remainingMinutes: 120, expectedTargetMinutes: 240, expectedActualMinutes: 60, reason: "Pekerjaan dipersempit" };
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(`CREATE TABLE sm_jobdesc_countdown(id TEXT,car_id TEXT,division_id INTEGER,status TEXT,target_hours_initial REAL,target_hours REAL,total_actual_hours REAL,remaining_hours REAL,actual_progress_percent INTEGER,deadline_date TEXT,pic_plan TEXT,required_grade TEXT,user_update TEXT,updated_at TEXT);
    INSERT INTO sm_jobdesc_countdown VALUES('CD','UNIT',7,'PROSES',4,4,1,3,25,'2026-12-15',NULL,NULL,NULL,NULL);
    CREATE TABLE sm_jobdesc_countdown_revisions(id INTEGER PRIMARY KEY,countdown_id TEXT,revision_type TEXT,reason_code TEXT,old_target_hours REAL,new_target_hours REAL,delta_hours REAL,old_deadline_date TEXT,new_deadline_date TEXT,old_pic_plan TEXT,new_pic_plan TEXT,old_required_grade TEXT,new_required_grade TEXT,reference_type TEXT,reference_id TEXT,reason_detail TEXT,changed_by TEXT,approval_status TEXT CHECK(approval_status IN ('REQUESTED','APPROVED','REJECTED')),created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE sm_jobdesc_plan(id TEXT,core_id TEXT);
    INSERT INTO sm_jobdesc_plan VALUES('P','CD');`);
  const sql = (value: string) => value.replaceAll(" FOR UPDATE", "").replaceAll("GREATEST(", "MAX(").replace(/DATE_FORMAT\(([^,]+),\s*'[^']*'\)/gu, "$1").replaceAll("NOW()", "'2026-12-14 12:00:00'");
  const connection = {
    beginTransaction: async () => { db.exec("BEGIN"); }, commit: async () => { db.exec("COMMIT"); }, rollback: async () => { db.exec("ROLLBACK"); }, release: () => {},
    query: async (value: string, params: unknown[] = []) => [db.query(sql(value)).all(...params as never[])],
    execute: async (value: string, params: unknown[] = []) => [db.query(sql(value)).run(...params as never[])],
  };
  repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);
});
afterEach(() => db.close());
test("remaining3 cut2 keeps initial4 actual1 progress25 and audits one-hour cut", async () => {
  await repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input });
  expect(db.query("SELECT target_hours_initial,target_hours,total_actual_hours,remaining_hours,actual_progress_percent FROM sm_jobdesc_countdown").get()).toEqual({ target_hours_initial: 4, target_hours: 3, total_actual_hours: 1, remaining_hours: 2, actual_progress_percent: 25 });
  expect(db.query("SELECT revision_type,delta_hours,changed_by,reason_detail,approval_status FROM sm_jobdesc_countdown_revisions").get()).toEqual({ revision_type: "REDUCTION", delta_hours: -1, changed_by: "QA", reason_detail: input.reason, approval_status: "APPROVED" });
});
test("retry never applies the cut twice", async () => {
  await repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input });
  const result = await repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input });
  expect(result.reused).toBe(true);
  expect(db.query("SELECT COUNT(*) AS n FROM sm_jobdesc_countdown_revisions").get()).toEqual({ n: 1 });
});
test("a repeated command cannot be reused with a different actor or target", async () => {
  await repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input });
  for (const changed of [{ employeeId: "OTHER", input }, { employeeId: "QA", input: { ...input, remainingMinutes: 60 } }]) {
    await expect(repository.reduceCountdownTarget({ ...changed, scope, countdownId: "CD" })).rejects.toThrow("COUNTDOWN_COMMAND_CONFLICT");
  }
  expect(db.query("SELECT COUNT(*) AS n FROM sm_jobdesc_countdown_revisions").get()).toEqual({ n: 1 });
});
test("retry after further work reports the current remaining balance", async () => {
  await repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input });
  db.exec("UPDATE sm_jobdesc_countdown SET total_actual_hours=2,remaining_hours=1");
  const result = await repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input });
  expect(result.remainingHours).toBe(1); expect(result.reused).toBe(true);
});
test("pending request prevents a target cut and keeps the native Plan untouched", async () => {
  db.exec("INSERT INTO sm_jobdesc_countdown_revisions(countdown_id,reference_type,approval_status) VALUES('CD','MO_REVIEW','REQUESTED')");
  let corrected = false;
  await expect(repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input, beforeWrite: async () => { corrected = true; } })).rejects.toThrow("COUNTDOWN_REVISION_ALREADY_REQUESTED");
  expect(corrected).toBe(false);
});
test("stale actual or target never calls Plan correction", async () => {
  let corrected = false;
  await expect(repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input: { ...input, expectedActualMinutes: 0 }, beforeWrite: async () => { corrected = true; } })).rejects.toThrow("COUNTDOWN_STALE_TARGET");
  expect(corrected).toBe(false);
  expect(db.query("SELECT target_hours FROM sm_jobdesc_countdown").get()).toEqual({ target_hours: 4 });
});
test("failed Plan correction rolls back the SQL cut and audit", async () => {
  await expect(repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input, beforeWrite: async () => { throw Error("Plan changed"); } })).rejects.toThrow("Plan changed");
  expect(db.query("SELECT COUNT(*) AS n FROM sm_jobdesc_countdown_revisions").get()).toEqual({ n: 0 });
  expect(db.query("SELECT target_hours FROM sm_jobdesc_countdown").get()).toEqual({ target_hours: 4 });
});
test("outside scope, terminal jobs and increases are rejected", async () => {
  await expect(repository.reduceCountdownTarget({ employeeId: "OTHER", scope: { ...scope, canViewAllUnits: false }, countdownId: "CD", input })).rejects.toThrow("SCOPE_FORBIDDEN");
  await expect(repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input: { ...input, remainingMinutes: 240 } })).rejects.toThrow("COUNTDOWN_REDUCTION_INVALID");
  db.exec("UPDATE sm_jobdesc_countdown SET status='DONE'");
  await expect(repository.reduceCountdownTarget({ employeeId: "QA", scope, countdownId: "CD", input })).rejects.toThrow("COUNTDOWN_REVISION_STATUS_INVALID");
});
const revisionInput = { requestedHours: 1, requestedDeadline: "2026-12-15", reason: "Butuh penyempurnaan", sourceType: "MONITORING", referenceId: "P" };
test("Monitoring can request an extension while in progress before the target is exhausted", async () => {
  const result = await repository.requestCountdownRevision({ employeeId: "QA", scope, countdownId: "CD", input: revisionInput });
  expect(result.status).toBe("REQUESTED");
  expect(db.query("SELECT target_hours,total_actual_hours,remaining_hours FROM sm_jobdesc_countdown").get()).toEqual({ target_hours: 4, total_actual_hours: 1, remaining_hours: 3 });
  expect(db.query("SELECT approval_status,new_target_hours FROM sm_jobdesc_countdown_revisions").get()).toEqual({ approval_status: "REQUESTED", new_target_hours: 5 });
});
test("Monitoring can request an extension after the target is exhausted without rewriting actual hours", async () => {
  db.exec("UPDATE sm_jobdesc_countdown SET total_actual_hours=5,remaining_hours=0");
  const result = await repository.requestCountdownRevision({ employeeId: "QA", scope, countdownId: "CD", input: revisionInput });
  expect(result.status).toBe("REQUESTED");
  expect(db.query("SELECT approval_status,reference_type,reference_id,old_target_hours,new_target_hours,delta_hours FROM sm_jobdesc_countdown_revisions").get()).toEqual({ approval_status: "REQUESTED", reference_type: "MONITORING_REQUEST", reference_id: "P", old_target_hours: 4, new_target_hours: 5, delta_hours: 1 });
  expect(db.query("SELECT target_hours,total_actual_hours FROM sm_jobdesc_countdown").get()).toEqual({ target_hours: 4, total_actual_hours: 5 });
});
test("Monitoring rejects a different job's plan without creating a pending event", async () => {
  db.exec("UPDATE sm_jobdesc_countdown SET total_actual_hours=4,remaining_hours=0");
  await expect(repository.requestCountdownRevision({ employeeId: "QA", scope, countdownId: "CD", input: { ...revisionInput, referenceId: "OTHER" } })).rejects.toThrow("COUNTDOWN_MONITORING_CONTEXT_INVALID");
  expect(db.query("SELECT COUNT(*) AS n FROM sm_jobdesc_countdown_revisions").get()).toEqual({ n: 0 });
});
