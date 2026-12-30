import { expect, test } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import { DefaultCountdownService } from "@/services/countdown/countdown.service";
import { handleCountdownCreateRoute, handleCountdownListRoute, handleCountdownUpdateRoute } from "@/routes/countdown/countdown.routes";
import type { WebSession } from "@/services/auth/session.service";
import { CountdownRepository } from "@/repositories/countdown/countdown.repo";

const scope = { canViewAllUnits: false, canViewAssignedUnits: true, divisionIds: [12], managedDivisionIds: [12], unitIds: [] };
const session = { user: { employeeId: "CREATOR", fullName: "Planner", roleName: "custom_planner",
  roleProfile: { scopeBasis: "ASSIGNED_DIVISIONS" },
  permissions: [permissionCodes.viewCountdown, permissionCodes.countdownCreate], scope } } as unknown as WebSession;
const auth = (active = session) => ({ getCurrentSession: async () => active }) as never;
const input = { carId: "CAR-1", divisionId: 12, panelId: 1, jobTypeId: "TYPE", sectionName: "Repair",
  targetHoursInitial: 2, taskCategory: "ADDITIONAL", deadlineDate: "2026-12-18" };
const request = () => new Request("http://localhost/api/countdown", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });

test("DB creation permission allows scoped custom planner without granting management", async () => {
  let received: unknown;
  const response = await handleCountdownCreateRoute(request(), auth(), { create: async (active: unknown) => {
    received = active; return { countdownId: "NEW" };
  } } as never);
  expect(response.status).toBe(201);
  expect(received).toBe(session);
  expect((await response.json()).canManage).toBe(false);
});

test("role name does not authorize creation without permission", async () => {
  let called = false;
  const active = { ...session, user: { ...session.user, roleName: "ketua_divisi", permissions: [permissionCodes.updatePlan] } };
  const response = await handleCountdownCreateRoute(request(), auth(active), { create: async () => { called = true; } } as never);
  expect(response.status).toBe(403);
  expect(called).toBe(false);
});

test("creation permission preserves repository scope rejection and update boundary", async () => {
  const response = await handleCountdownCreateRoute(request(), auth(), { create: async () => { throw new Error("SCOPE_FORBIDDEN"); } } as never);
  expect(response.status).toBe(403);
  let updated = false;
  const update = await handleCountdownUpdateRoute(request(), "CD", auth(), { update: async () => { updated = true; } } as never);
  expect(update.status).toBe(403);
  expect(updated).toBe(false);
});

test("out-of-scope division is rejected before opening a write transaction", async () => {
  let writes = 0, commits = 0, rollbacks = 0;
  const connection = {
    beginTransaction: async () => undefined, release: () => undefined,
    commit: async () => { commits++; }, rollback: async () => { rollbacks++; },
    execute: async () => { writes++; return [{}]; },
    query: async (sql: string) => {
      if (sql.includes("FROM cars")) return [[{ id: "CAR-1", status: "PLAN" }]];
      if (sql.includes("FROM sm_divisi WHERE id =")) return [[{ id: 7 }]];
      return [[]];
    },
  };
  const service = new DefaultCountdownService(new CountdownRepository(() => ({
    getConnection: async () => connection,
  }) as never));
  const response = await handleCountdownCreateRoute(new Request("http://localhost/api/countdown", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...input, divisionId: 7 }),
  }), auth(), service);
  expect(response.status).toBe(403);
  expect(writes).toBe(0);
  expect(commits).toBe(0);
  expect(rollbacks).toBe(0);
});

test("global scope alone does not grant Countdown creation", async () => {
  const active = { ...session, user: { ...session.user, permissions: [permissionCodes.updatePlan], scope: { ...scope, canViewAllUnits: true } } };
  const response = await handleCountdownCreateRoute(request(), auth(active), { create: async () => ({ countdownId: "NEW" }) } as never);
  expect(response.status).toBe(403);
});

test("assigned unit access cannot bypass a division-scoped creator's division", async () => {
  for (const scopeBasis of ["ASSIGNED_DIVISIONS", "OWN_DIVISION", "SELF_ONLY", undefined]) {
    let writes = 0;
    const service = new DefaultCountdownService({ async createCountdown() { writes++; throw new Error("UNEXPECTED_WRITE"); } } as never);
    const active = { ...session, user: { ...session.user, roleProfile: scopeBasis ? { scopeBasis } : null,
      scope: { ...scope, unitIds: ["CAR-1"] } } } as unknown as WebSession;
    const response = await handleCountdownCreateRoute(new Request("http://localhost/api/countdown", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...input, divisionId: 7 }),
    }), auth(active), service);
    expect(response.status).toBe(403);
    expect(writes).toBe(0);
  }
});

test("permitted creator scopes still reach the repository's unit validation", async () => {
  for (const scopeBasis of ["ASSIGNED_DIVISIONS", "OWN_DIVISION", "ASSIGNED_UNITS", "GLOBAL"]) {
    const repositoryDecision = new Error("UNIT_VALIDATION_REACHED");
    let calls = 0;
    const service = new DefaultCountdownService({ async createCountdown() {
      calls++; throw repositoryDecision;
    } } as never);
    const active = { ...session, user: { ...session.user, roleProfile: { scopeBasis },
      scope: { ...scope, canViewAllUnits: scopeBasis === "GLOBAL" } } } as unknown as WebSession;
    await expect(service.create(active, input as never)).rejects.toBe(repositoryDecision);
    expect(calls).toBe(1);
  }
});

test("scoped board separates create flag and exposes only permitted PIC references", async () => {
  const repository = { findCountdownBoard: async () => ({ rows: [], total: 0 }), listFilterReferences: async () => ({
    units: [], divisions: [], panels: [], sections: [], jobTypes: [], taskCategories: [],
    employees: [{ label: "Own", value: "PIC", divisionId: 12 }, { label: "Other", value: "OTHER", divisionId: 7 }], grades: [],
  }) };
  const service = new DefaultCountdownService(repository as never);
  const query = { page: 1, limit: 10, search: "", filters: [], sortBy: null, sortDirection: "desc" } as never;
  const result = await service.list(session, query);
  expect(result.canCreate).toBe(true);
  expect(result.canManage).toBe(false);
  expect(result.references.employees.map((employee) => employee.value)).toEqual(["PIC"]);
  const response = await handleCountdownListRoute(new Request("http://localhost/api/countdown"), auth(), service);
  expect((await response.json()).canCreate).toBe(true);
});
