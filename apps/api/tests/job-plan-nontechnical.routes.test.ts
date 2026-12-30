import { describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { handleJobPlanAdditionalCountdownCreateRoute, handleJobPlanDraftSaveRoute } from "../src/routes/job-plan/job-plan.routes";
import { handleJobPlanRuntimeProxyRoute } from "../src/routes/job-plan/job-plan-runtime.routes";
import { DefaultJobPlanService } from "../src/services/job-plan/job-plan.service";
import { sanitizeJobPlanGridQuery } from "../src/services/job-plan/query";

const scope = { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
const user = { employeeId: "PIC-1", fullName: "Worker", divisionId: 12, permissions: ["TASK_EXECUTE"], scope };
const input = { divisionId: 12, picPlan: "PIC-1", isNonTechnicalJob: true, urgent: false,
  taskDate: "2026-12-15", deadlineDate: "2026-12-15", targetHours: 1, jobDescription: "Bersihkan meja", panelCustomNote: "Meja kerja" };
const request = (body: unknown) => new Request("http://api.test/api/job-plan/additional-countdown", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

function fixture(permissions = ["TASK_EXECUTE"]) {
  const received: Array<{ params: unknown; input: unknown }> = [];
  const data = new Map<string, string>();
  const references = { countdowns: [], employees: [], divisions: [], panels: [], jobTypes: [], units: [], workOrders: [], statuses: [] };
  const repository = {
    createAdditionalCountdown: async (params: unknown, input: unknown) => {
      received.push({ params, input });
      return { coreId: "CORE-1", carId: "431eaa03-b131-5800-875b-f00da74e45f1", jobTypeId: "GENERIC", unitName: "Workshop",
        divisionId: 12, divisionName: "DIV-12", panelId: null, isNewJobType: false, isNewCore: true };
    },
    list: async () => ({ rows: [], total: 0, summary: { totalHours: 0, pendingCount: 0, approvedCount: 0, overtimeCount: 0 } }),
    listReferences: async () => references,
  };
  const service = new DefaultJobPlanService(repository as never, { log: async () => undefined } as never,
    async () => ({ get: async (key: string) => data.get(key) ?? null,
      set: async (key: string, value: string) => { data.set(key, value); }, del: async (key: string) => { data.delete(key); } }) as never);
  const session = { user: { ...user, permissions } };
  return { service, received, data, session, auth: { getCurrentSession: async () => session } as never };
}

describe("nontechnical Job Plan authenticated routes", () => {
  for (const permission of ["TASK_EXECUTE", "TASK_SUBMIT"]) {
    it(`lets ${permission} create their own normal activity with nullable unit/panel and no reason`, async () => {
      const h = fixture([permission]);
      const response = await handleJobPlanAdditionalCountdownCreateRoute(request(input), h.auth, h.service);
      expect(response.status).toBe(201);
      expect(h.received[0]?.input).toMatchObject({ ...input, carId: null, panelId: null, note: null });
      expect(h.received[0]?.params).toEqual({ employeeId: "PIC-1", scope });
      expect((await response.json()).data.carId).toBe("431eaa03-b131-5800-875b-f00da74e45f1");
    });
  }

  for (const patch of [{ picPlan: "OTHER" }, { divisionId: 99 }, { picPlan: null }]) {
    it("rejects spoofed PIC or division before the repository writes", async () => {
      const h = fixture();
      const response = await handleJobPlanAdditionalCountdownCreateRoute(request({ ...input, ...patch }), h.auth, h.service);
      expect(response.status).toBe(403);
      expect(h.received.length).toBe(0);
    });
  }

  it("requires CREATE_TASK for another PIC and retains the actual caller scope", async () => {
    const h = fixture(["CREATE_TASK"]);
    const response = await handleJobPlanAdditionalCountdownCreateRoute(request({ ...input, picPlan: "OTHER" }), h.auth, h.service);
    expect(response.status).toBe(201);
    expect(h.received[0]?.params).toEqual({ employeeId: "PIC-1", scope });
  });

  for (const permissions of [[], ["TASK_VIEW"], ["UPDATE_PLAN"]]) {
    it("denies creating normal nontechnical work without create or execution permissions", async () => {
      const h = fixture(permissions);
      const response = await handleJobPlanAdditionalCountdownCreateRoute(request(input), h.auth, h.service);
      expect(response.status).toBe(403);
      expect(h.received.length).toBe(0);
    });
  }

  it("persists and restores the normal nontechnical draft title and panel text through public service reads", async () => {
    const h = fixture();
    const response = await handleJobPlanDraftSaveRoute(request({ replaceItems: true, items: [{ ...input,
      draftItemId: "draft-1", sourceType: "ADDITIONAL", assignedUserId: "PIC-1" }] }), h.auth, h.service);
    expect(response.status).toBe(201);
    const saved = JSON.parse(h.data.get("jobplan:draft:PIC-1")!).items[0];
    expect(saved).toMatchObject({ panelCustomNote: "Meja kerja", isNonTechnicalJob: true, urgent: false });
    const list = await h.service.list(h.session as never,
      sanitizeJobPlanGridQuery(new URLSearchParams({ date: "2026-12-15", mode: "all" })));
    expect(list.data[0]).toMatchObject({ jobName: "Bersihkan meja", masterJobName: "Bersihkan meja", panelName: "Meja kerja",
      draftPanelCustomNote: "Meja kerja", draftIsNonTechnicalJob: true, draftUrgent: false });
  });

  it("requires a unit and real panel for technical creation and preserves the reason guard", async () => {
    const h = fixture();
    expect((await handleJobPlanAdditionalCountdownCreateRoute(request({ ...input, isNonTechnicalJob: false }), h.auth, h.service)).status).toBe(400);
    const technical = { ...input, carId: "CAR-1", panelId: 10, jobTypeId: "TECH", isNonTechnicalJob: false };
    expect((await handleJobPlanAdditionalCountdownCreateRoute(request(technical), h.auth, h.service)).status).toBe(403);
    expect((await handleJobPlanAdditionalCountdownCreateRoute(request({ ...technical, urgent: true, note: "Unit sebelumnya HOLD" }), h.auth, h.service)).status).toBe(201);
  });

  it("does not silently rewrite an out-of-scope nontechnical draft division", async () => {
    const h = fixture(["CREATE_TASK"]);
    await rejects(h.service.saveDraft(h.session as never, { replaceItems: true, items: [{ ...input,
      draftItemId: "outside", sourceType: "ADDITIONAL", assignedUserId: "PIC-1", divisionId: 99 }] } as never), /SCOPE_FORBIDDEN/u);
    expect(h.data.size).toBe(0);
  });

  it("preserves native rejection of a spoofed existing core while binding the session actor", async () => {
    const h = fixture();
    const response = await handleJobPlanRuntimeProxyRoute(request({ coreId: "TECHNICAL-CORE", userId: "OTHER",
      picId: "OTHER", isNonTechnicalJob: true, urgent: false }), "", h.auth, async (_url, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ userId: "PIC-1", coreId: "TECHNICAL-CORE", isNonTechnicalJob: true });
      return Response.json({ success: false, code: "SCOPE_FORBIDDEN" }, { status: 403 });
    }, "http://native.test");
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("SCOPE_FORBIDDEN");
  });
});
