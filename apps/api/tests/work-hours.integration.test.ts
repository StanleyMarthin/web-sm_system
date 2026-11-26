import { describe, expect, test } from "bun:test";
import type { AuthUser } from "@smsystem/contracts/auth";
import { workHoursEnvelopeSchema, workHoursWeekDates, type WorkHoursMetadata, type SaveWorkHoursControl } from "@smsystem/contracts/monitoring";
import { createApiFetchHandler } from "@/app";
import type { AuthService } from "@/services/auth/auth.service";
import type { WebSession } from "@/services/auth/session.service";
import type { WorkHoursService } from "@/services/monitoring/work-hours.service";

const user: AuthUser = {
  employeeId: "EMP-REVIEWER", fullName: "Pemeriksa fixture", email: null, roleId: 12, roleName: "custom-reviewer",
  divisionId: 12, divisionName: "Interior", grade: null,
  permissions: ["LIST_CAR_PROGRESS", "TASK_CHECKPOINT"],
  roleProfile: { roleLevel: 180, scopeBasis: "ASSIGNED_DIVISIONS", webEnabled: true, mobileEnabled: true, approvalRank: 1, notes: null },
  scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [12], managedDivisionIds: [12], unitIds: [] },
};
const session: WebSession = { sessionId: "fixture", sessionKey: "fixture-session", employeeId: user.employeeId,
  refreshToken: "fixture-refresh", csrfToken: "fixture-csrf", mobileSessionKey: "fixture-mobile", deviceId: "fixture-device", user, createdAt: "2026-11-18T00:00:00Z" };
const metadata: WorkHoursMetadata = {
  weekStartDate: "2026-11-16", dates: workHoursWeekDates("2026-11-18"), defaultNormalMinutes: { "2026-11-18": 480 },
  employees: [{ employeeId: "EMP-1", employeeName: "Pekerja fixture", divisionId: 12, divisionName: "Interior", canManageHours: true }],
  units: [{ value: "UNIT-1", label: "Unit fixture" }], controls: [], monitoring: [], canManageControlHours: true, storageAvailable: true,
};
const input: SaveWorkHoursControl = { employeeId: "EMP-1", workDate: "2026-11-18", normalMinutes: 480, overtimeMinutes: 60, note: "Kontrol divisi", expectedVersion: null };

function setup(currentSession: WebSession | null = session) {
  const calls: Array<{ action: string; actor: string; value: unknown }> = [];
  const auth = { getCurrentSession: async () => currentSession } as unknown as AuthService;
  const service: WorkHoursService = {
    async getMonitoringHistory(actor, planId) { calls.push({ action: "history", actor: actor.user.employeeId, value: planId }); return []; },
    async getMetadata(actor, date) { calls.push({ action: "read", actor: actor.user.employeeId, value: date }); return metadata; },
    async saveControl(actor, data) {
      calls.push({ action: "save", actor: actor.user.employeeId, value: data });
      return { id: "control-1", employeeId: data.employeeId, workDate: data.workDate, normalMinutes: data.normalMinutes,
        overtimeMinutes: data.overtimeMinutes, note: data.note, version: 1, updatedBy: actor.user.employeeId, updatedAt: "2026-11-18T08:00:00Z" };
    },
    async deleteControl(actor, id, version) { calls.push({ action: "delete", actor: actor.user.employeeId, value: { id, version } }); },
  };
  return { fetch: createApiFetchHandler({ authService: auth, workHoursService: service }), calls };
}

function request(path: string, method = "GET", body?: unknown) {
  return new Request(`http://localhost/api/monitoring/work-hours${path}`, { method,
    headers: { Origin: "http://localhost:3000", "Content-Type": "application/json", cookie: "sm_csrf=fixture-csrf", "x-csrf-token": "fixture-csrf" }, ...(body ? { body: JSON.stringify(body) } : {}) });
}

describe("weekly employee hours app routing", () => {
  test("history requires the session and validates the plan identifier", async () => {
    const app = setup();
    const response = await app.fetch(new Request("http://localhost/api/monitoring/history?planId=PLAN-1"));
    expect(response.status).toBe(200);
    expect(app.calls).toEqual([{ action: "history", actor: user.employeeId, value: "PLAN-1" }]);
    expect((await app.fetch(new Request("http://localhost/api/monitoring/history"))).status).toBe(400);
    expect((await setup(null).fetch(new Request("http://localhost/api/monitoring/history?planId=PLAN-1"))).status).toBe(401);
  });
  test("GET returns typed metadata for the signed-in actor", async () => {
    const app = setup();
    const response = await app.fetch(request("?date=2026-11-18"));
    expect(response.status).toBe(200);
    expect(workHoursEnvelopeSchema.parse(await response.json()).data.employees[0]?.employeeName).toBe("Pekerja fixture");
    expect(app.calls).toEqual([{ action: "read", actor: user.employeeId, value: "2026-11-18" }]);
  });

  test("save and delete dispatch the validated version and actor", async () => {
    const app = setup();
    expect((await app.fetch(request("/control", "PUT", input))).status).toBe(200);
    expect((await app.fetch(request("/control/control-1", "DELETE", { expectedVersion: 1 }))).status).toBe(200);
    expect(app.calls).toEqual([
      { action: "save", actor: user.employeeId, value: input },
      { action: "delete", actor: user.employeeId, value: { id: "control-1", version: 1 } },
    ]);
  });

  test("invalid dates and hours are rejected before service calls", async () => {
    const app = setup();
    expect((await app.fetch(request("?date=2026-02-30"))).status).toBe(400);
    expect((await app.fetch(request("/control", "PUT", { ...input, normalMinutes: -1 }))).status).toBe(400);
    expect((await app.fetch(request("/control/control-1", "DELETE", { expectedVersion: 0 }))).status).toBe(400);
    expect(app.calls).toHaveLength(0);
  });

  test("no session and no module permission deny all work-hour routes", async () => {
    for (const actor of [null, { ...session, user: { ...user, permissions: [] } }]) {
      const app = setup(actor);
      const expected = actor ? 403 : 401;
      expect((await app.fetch(request("?date=2026-11-18"))).status).toBe(expected);
      expect((await app.fetch(request("/control", "PUT", input))).status).toBe(expected);
      expect((await app.fetch(request("/control/control-1", "DELETE", { expectedVersion: 1 }))).status).toBe(expected);
      expect(app.calls).toHaveLength(0);
    }
  });
});
