import { expect, test } from "bun:test";
import type { Pool, PoolConnection } from "mysql2/promise";
import type { WebSession } from "@/services/auth/session.service";
import { MySqlWorkHoursRepository, canManageEmployeeHours } from "../../../../src/repositories/monitoring/work-hours.repo";

const actor = { user: { employeeId: "KD", fullName: "Rina", permissions: ["TASK_CHECKPOINT"], roleProfile: { webEnabled: true, approvalRank: 1, scopeBasis: "ASSIGNED_DIVISIONS" }, scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [12], managedDivisionIds: [12], unitIds: [] } } } as unknown as WebSession;
const existing = { id: "C", employeeId: "KD", workDate: "2026-11-18", normalMinutes: 480, overtimeMinutes: 0, note: "Lama", version: 2, updatedBy: "KD", updatedAt: "2026-11-18 08:00:00" };
function setup({ found = true, missing = false, version = 2 } = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const events: string[] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    queries.push({ sql, params });
    if (missing && sql.includes("sm_employee_control_hours")) throw { code: "ER_NO_SUCH_TABLE" };
    if (sql.includes("sys_role_profiles")) return [found ? [{ employeeId: "KD", employeeName: "Rina", divisionId: 12, divisionName: "Interior", approvalRank: 1 }] : []];
    if (sql.startsWith("UPDATE") || sql.startsWith("INSERT")) return [{ affectedRows: 1 }];
    return [[{ ...existing, version }]];
  };
  const connection = { query, beginTransaction: async () => { events.push("begin"); }, commit: async () => { events.push("commit"); }, rollback: async () => { events.push("rollback"); }, release: () => { events.push("release"); } } as unknown as PoolConnection;
  const pool = { query, getConnection: async () => connection } as unknown as Pool;
  return { repo: new MySqlWorkHoursRepository(() => pool), queries, events };
}
const input = { employeeId: "KD", workDate: "2026-11-18", normalMinutes: 420, overtimeMinutes: 30, note: "Koreksi jam", expectedVersion: 2 };

test("save uses scope lock, expected version, and retains previous values with actor", async () => {
  const { repo, queries, events } = setup();
  await repo.saveControl(actor, input);
  const lock = queries.find((query) => query.sql.includes("sys_role_profiles"))!;
  expect(lock.sql).toContain("e.division_id IN (?)");
  expect(lock.params).toContain(12);
  const update = queries.find((query) => query.sql.startsWith("UPDATE"))!;
  expect(update.sql).toContain("history = JSON_ARRAY_APPEND");
  expect(JSON.parse(String(update.params[0]))).toMatchObject({ normalMinutes: 480, note: "Lama", changedBy: "KD" });
  expect(update.params.slice(-2)).toEqual(["C", 2]);
  expect(events).toEqual(["begin", "commit", "release"]);
});
test("stale versions and out-of-scope target do not mutate records", async () => {
  for (const options of [{ version: 3 }, { found: false }]) {
    const { repo, queries, events } = setup(options);
    const error = await repo.saveControl(actor, input).then(() => null, (failure: unknown) => failure);
    expect(error as Record<string, unknown>).toMatchObject({ status: options.found === false ? 403 : 409 });
    expect(queries.some((query) => query.sql.startsWith("UPDATE") || query.sql.startsWith("INSERT"))).toBe(false);
    expect(events).toEqual(["begin", "rollback", "release"]);
  }
});
test("delete uses same lock order and soft-deletes the control without touching actual", async () => {
  const { repo, queries } = setup();
  await repo.deleteControl(actor, "C", 2);
  const locks = queries.filter((query) => query.sql.includes("FOR UPDATE"));
  expect(locks[0]!.sql).toContain("sys_role_profiles");
  expect(locks[1]!.sql).toContain("sm_employee_control_hours");
  expect(queries.find((query) => query.sql.startsWith("UPDATE"))!.sql).toContain("deleted_at = CURRENT_TIMESTAMP");
  expect(queries.some((query) => query.sql.includes("sm_jobdesc_actual") || query.sql.startsWith("DELETE"))).toBe(false);
});
test("unavailable storage degrades reads and blocks writes; DB role profile controls edits", async () => {
  const { repo } = setup({ missing: true });
  expect(await repo.listControls(actor, "2026-11-16", "2026-11-22")).toEqual({ controls: [], storageAvailable: false });
  const error = await repo.saveControl(actor, input).then(() => null, (failure: unknown) => failure);
  expect(error as Record<string, unknown>).toMatchObject({ status: 503 });
  expect(canManageEmployeeHours(actor, { employeeId: "PM", employeeName: "PM", divisionId: 12, divisionName: "Interior", approvalRank: 9 })).toBe(false);
  expect(canManageEmployeeHours({ ...actor, user: { ...actor.user, permissions: [] } }, { employeeId: "KD", employeeName: "Rina", divisionId: 12, divisionName: "Interior", approvalRank: 1 })).toBe(false);
});

test("report roster uses DB technical flags and explicit operating roles within scope", async () => {
  const { repo, queries } = setup();
  await repo.listEmployees(actor, "2026-11-16", "2026-11-22");
  expect(queries[0]!.sql).toContain("d.isteknis = 1");
  expect(queries[0]!.sql).toContain("'manager_produksi'");
  expect(queries[0]!.sql).toContain("'WRH'");
  expect(queries[0]!.sql).toContain("review_row.validated_by_user_id = e.employee_id");
  expect(queries[0]!.sql.includes("'mis'")).toBe(false);
  expect(queries[0]!.params).toContain("2026-11-15 17:00:00");
});

test("monitoring history includes all reviewers and final results without borrowing worker minutes", async () => {
  const queries: Array<{sql: string; params: unknown[]}> = [];
  const pool = { query: async (sql: string, params: unknown[]) => {
    queries.push({sql,params});
    return [[1,2,3,4].map((id) => ({ id: String(id), planId: "P", reviewerId: id < 4 ? "KD" : "QA", reviewerName: id < 4 ? "Rina" : "QA fixture", reviewerRole: id < 4 ? "KD" : "QA", status: id === 4 ? "done" : "onprogress", progressSeen: 20, progressFinal: id === 4 ? 100 : null, checkpointAt: "2026-11-13 18:00:00", note: JSON.stringify({ verifiedTotalMinutes: 480, note: "Hasil", reportedAt: "2026-11-13T18:00:00Z" }) }))];
  } } as unknown as Pool;
  const repo = new MySqlWorkHoursRepository(() => pool);
  const rows = await repo.listMonitoring(actor, { planId: "P" });
  expect(rows.length).toBe(4);
  expect(rows[3]).toMatchObject({ reviewerName: "QA fixture", sequence: 1, status: "done", progress: 100, workDate: "2026-11-14", workedMinutes: null });
  expect(rows[2]?.sequence).toBe(3);
  expect(queries[0]!.sql.includes("LIMIT 3")).toBe(false);
  expect(queries[0]!.sql).toContain("cd.division_id IN (?)");
  expect(queries[0]!.params.at(-1)).toBe("P");
});
