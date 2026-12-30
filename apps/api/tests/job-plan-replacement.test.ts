import { afterEach, describe, expect, it } from "bun:test";
import { createJobPlanRuntimeRequestSchema } from "@smsystem/contracts/job-plan-runtime";
import type { AuthService } from "@/services/auth/auth.service";
import type { WebSession } from "@/services/auth/session.service";
import { DefaultJobPlanService } from "@/services/job-plan/job-plan.service";
import { sanitizeJobPlanGridQuery } from "@/services/job-plan/query";
import { handleJobPlanDraftDeleteRoute, handleJobPlanDraftSaveRoute } from "@/routes/job-plan/job-plan.routes";
import { handleJobPlanRuntimeProxyRoute } from "@/routes/job-plan/job-plan-runtime.routes";
import { submitSharedJobPlanDraft } from "../../web/shared/api/job-plan/job-plan-runtime";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const session = {
  user: {
    employeeId: "PLANNER", fullName: "Planner", divisionId: 7,
    permissions: ["CREATE_TASK"], scope: {
      canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [7], managedDivisionIds: [], unitIds: [],
    },
  },
} as unknown as WebSession;
const auth = { getCurrentSession: async () => session } as unknown as AuthService;
const draft = {
  draftItemId: "replacement-1", sourceType: "COUNTDOWN", coreId: "CORE-1", divisionId: 7,
  assignedUserId: "EMP-1", taskDate: "2026-12-09", targetHours: 1,
  startTime: "08:00", finishTime: "09:00", jobDescription: "Replacement task", urgent: true,
  note: "Replace the pending task", replacesPlanId: "PLAN-OLD",
};
const ok = (data: object) => Response.json({ statusCode: 200, success: true, message: "OK", data });
const request = (path: string, body: unknown) => new Request(`http://api.test/api/${path}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

function fixture() {
  const cache = new Map<string, string>();
  const service = new DefaultJobPlanService({
    list: async () => ({ rows: [], total: 0, summary: { totalHours: 0, pendingCount: 0, approvedCount: 0, overtimeCount: 0 } }),
    listReferences: async () => ({
      employees: [], divisions: [{ value: 7, label: "Division" }], units: [], workOrders: [], panels: [], jobTypes: [], statuses: [],
      countdowns: [{ value: "CORE-1", label: "Countdown", remainingHours: 2, availablePlanHours: 2 }],
    }),
  } as never, { log: async () => undefined } as never, async () => ({
    get: async (key: string) => cache.get(key) ?? null,
    set: async (key: string, value: string) => { cache.set(key, value); },
    del: async (key: string) => { cache.delete(key); },
  }) as never);
  const load = async () => (await service.list(session, sanitizeJobPlanGridQuery(new URLSearchParams({ date: draft.taskDate, mode: "all" })))).data;
  const save = (item: object = draft) => handleJobPlanDraftSaveRoute(request("job-plan/draft", { items: [item] }), auth, service);
  return { cache, service, load, save };
}

describe("replacement draft persistence and runtime submission", () => {
  it("saves and reloads the replacement target without confusing it with the canonical draft link", async () => {
    const { cache, load, save } = fixture();
    expect((await save({ ...draft, linkedPlanId: "PLAN-NEW", linkedPlanVersion: 2 })).status).toBe(201);
    expect(JSON.parse(cache.get("jobplan:draft:division:7")!).items[0]).toMatchObject({ replacesPlanId: "PLAN-OLD", linkedPlanId: "PLAN-NEW" });
    expect((await load())[0]).toMatchObject({ draftReplacesPlanId: "PLAN-OLD", draftLinkedPlanId: "PLAN-NEW", draftLinkedPlanVersion: 2 });
  });

  it("restores native snake-case targets and preserves drafts without a replacement field", async () => {
    const { cache, load, save } = fixture();
    const { replacesPlanId, ...ordinary } = draft;
    expect((await save(ordinary)).status).toBe(201);
    expect(JSON.parse(cache.get("jobplan:draft:division:7")!).items[0]).not.toHaveProperty("replacesPlanId");
    expect((await load())[0]).not.toHaveProperty("draftReplacesPlanId");
    cache.set("jobplan:draft:division:7", JSON.stringify({ items: [{ ...ordinary, replaces_plan_id: replacesPlanId }] }));
    expect((await load())[0]).toMatchObject({ draftReplacesPlanId: replacesPlanId });
  });

  for (const rejected of [false, true]) {
    it(`${rejected ? "retains" : "removes"} the shared replacement draft after upstream ${rejected ? "rejection" : "submission"}`, async () => {
      const { service, load, save } = fixture();
      expect((await save()).status).toBe(201);
      const record = JSON.parse(JSON.stringify(draft));
      const commands: Array<{ path: string; body: Record<string, unknown> }> = [];
      let deleted = false;
      const upstream = (async (url, init) => {
        const path = new URL(String(url)).pathname;
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        commands.push({ path, body });
        if (init?.method === "GET") return ok({
          plan_id: "PLAN-NEW", core_id: draft.coreId, car_id: "CAR-1", panel_id: 1, division_id: 7,
          employee_id: draft.assignedUserId, task_date: draft.taskDate, planned_start_minute: 480,
          planned_finish_minute: 540, planned_work_minutes: 60, approval_state: "DRAFT",
          execution_state: "NOT_STARTED", ledger_state: "UNMATERIALIZED", legacy_status: null,
          urgent: true, is_rework: false, is_overtime: false, is_priority: false,
          note: draft.note, jobdescription: draft.jobDescription, source: "V2_REDIS", version: 1, replaces_plan_id: draft.replacesPlanId,
        });
        if (init?.method === "PUT" && rejected) return Response.json({ success: false, message: "Source forbidden", errorCode: "ERR_APPROVAL_FORBIDDEN" }, { status: 403 });
        return ok({ planId: "PLAN-NEW", version: init?.method === "PUT" ? 2 : 1 });
      }) as typeof fetch;
      globalThis.fetch = (async (url, init) => {
        const req = new Request(new URL(String(url), "http://api.test"), init);
        const path = new URL(req.url).pathname;
        if (path === "/api/job-plan/draft") return handleJobPlanDraftSaveRoute(req, auth, service);
        if (path === "/api/job-plan/draft/delete") {
          deleted = true;
          return handleJobPlanDraftDeleteRoute(req, auth, service);
        }
        return handleJobPlanRuntimeProxyRoute(req, path.replace(/^\/api\/job-plan-runtime\/?/u, ""), auth, upstream, "https://engine.test");
      }) as typeof fetch;
      const command = createJobPlanRuntimeRequestSchema.parse({
        userId: "FAKE", draftItemId: draft.draftItemId, coreId: draft.coreId, employeeId: draft.assignedUserId,
        taskDate: draft.taskDate, plannedStartMinute: 480, plannedWorkMinutes: 60,
        jobDescription: draft.jobDescription, note: draft.note, urgent: true, replacesPlanId: draft.replacesPlanId, commandId: "unused",
      });
      const result = await submitSharedJobPlanDraft({ ...command, draftItemId: draft.draftItemId, draftRecord: record });
      expect(commands[0]).toMatchObject({ path: "/sm/job-plans/v2", body: { userId: "PLANNER", replacesPlanId: "PLAN-OLD" } });
      expect(commands.find((entry) => entry.body.action === "submit")?.body).toMatchObject({ userId: "PLANNER", expectedVersion: 1 });
      expect(result.success).toBe(!rejected);
      expect(deleted).toBe(!rejected);
      const rows = await load();
      if (rejected) expect(rows[0]).toMatchObject({ draftReplacesPlanId: "PLAN-OLD", draftLinkedPlanId: "PLAN-NEW" });
      else expect(rows).toEqual([]);
    });
  }

  it("preserves the ordinary proxy wire and denies unauthorized mutations", async () => {
    const payload = { userId: "FAKE", coreId: "CORE-1", urgent: false, commandId: "create" };
    let calls = 0;
    const upstream = (async (_url, init) => {
      calls++;
      expect(JSON.parse(String(init?.body))).toEqual({ ...payload, userId: "PLANNER" });
      return ok({ planId: "PLAN-NEW", version: 1 });
    }) as typeof fetch;
    expect((await handleJobPlanRuntimeProxyRoute(request("job-plan-runtime", payload), "", auth, upstream, "https://engine.test")).status).toBe(200);
    const member = { getCurrentSession: async () => ({ ...session, user: { ...session.user, permissions: ["TASK_SUBMIT"] } }) } as unknown as AuthService;
    expect((await handleJobPlanRuntimeProxyRoute(request("job-plan-runtime", { ...payload, replacesPlanId: "PLAN-OLD" }), "", member, upstream, "https://engine.test")).status).toBe(403);
    expect(calls).toBe(1);
  });
});
