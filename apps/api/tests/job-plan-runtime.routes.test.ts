import { describe, expect, it } from "bun:test";
import type { AuthService } from "@/services/auth/auth.service";
import type { WebSession } from "@/services/auth/session.service";
import { handleJobPlanRuntimeProxyRoute } from "../src/routes/job-plan/job-plan-runtime.routes";

const session = {
  user: {
    employeeId: "EMP-007",
    permissions: ["CREATE_TASK", "TASK_EXECUTE", "TASK_CHECKPOINT"],
  },
} as WebSession;

function auth(currentSession: WebSession | null = session): AuthService {
  return {
    getCurrentSession: async () => currentSession,
  } as unknown as AuthService;
}

describe("Job Plan API runtime proxy", () => {
  it("recap requires both monitoring write and report access and binds the authenticated actor", async () => {
    for (const permissions of [["TASK_CHECKPOINT"], ["LIST_CAR_PROGRESS"], ["TASK_CHECKPOINT", "LIST_CAR_PROGRESS"]]) {
      let called = false;
      const response = await handleJobPlanRuntimeProxyRoute(
        new Request("http://api.test/api/job-plan-runtime/PLAN/recap", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: "OTHER", commandId: "recap", expectedVersion: 3 }) }),
        "PLAN/recap", auth({ ...session, user: { ...session.user, permissions } }),
        async (_request, init) => {
          called = true;
          expect(JSON.parse(String(init?.body)).userId).toBe("EMP-007");
          return Response.json({ success: true, data: { actualId: "A", version: 4, reused: false } });
        }, "https://jobplan.test",
      );
      expect(response.status).toBe(permissions.length === 2 ? 200 : 403);
      expect(called).toBe(permissions.length === 2);
    }
  });
  it("uses the authenticated actor for same-core instruction history", async () => {
    let upstreamUrl = "";
    const response = await handleJobPlanRuntimeProxyRoute(
      new Request("http://api.test/api/job-plan-runtime/instruction-history?userId=OTHER&coreId=CORE%2F1"),
      "instruction-history", auth(),
      async (request) => {
        upstreamUrl = String(request);
        return Response.json({ success: true, data: { items: [] } });
      },
      "https://jobplan.test",
    );
    expect(response.status).toBe(200);
    const upstream = new URL(upstreamUrl);
    expect(upstream.pathname).toBe("/sm/job-plans/v2/instruction-history");
    expect(upstream.searchParams.get("userId")).toBe("EMP-007");
    expect(upstream.searchParams.get("coreId")).toBe("CORE/1");
  });

  it("injects session userId into list query", async () => {
    let upstreamUrl = "";
    const response = await handleJobPlanRuntimeProxyRoute(
      new Request("http://api.test/api/job-plan-runtime?userId=FAKE&view=approval_queue"),
      "",
      auth(),
      async (request) => {
        upstreamUrl = String(request);
        return Response.json({ success: true, data: { items: [], count: 0 } });
      },
      "https://jobplan.test",
    );

    expect(response.status).toBe(200);
    expect(upstreamUrl).toBe("https://jobplan.test/sm/job-plans/v2?userId=EMP-007&view=approval_queue");
  });

  it("injects session userId into mutation body and preserves subpath", async () => {
    let upstreamUrl = "";
    let upstreamBody: unknown;
    const response = await handleJobPlanRuntimeProxyRoute(
      new Request("http://api.test/api/job-plan-runtime/PLAN-1/manual-execution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: "FAKE",
          commandId: "cmd-1",
          expectedVersion: 5,
          actualStart: "2026-09-15T08:00:00+07:00",
          actualFinish: "2026-09-15T10:00:00+07:00",
          actualMinutes: 120,
        }),
      }),
      "PLAN-1/manual-execution",
      auth(),
      async (request, init) => {
        upstreamUrl = String(request);
        upstreamBody = JSON.parse(String(init?.body));
        return Response.json({ success: true, data: { planId: "PLAN-1", version: 6 } });
      },
      "https://jobplan.test/",
    );

    expect(response.status).toBe(200);
    expect(upstreamUrl).toBe("https://jobplan.test/sm/job-plans/v2/PLAN-1/manual-execution");
    expect(upstreamBody).toMatchObject({ userId: "EMP-007", commandId: "cmd-1" });
  });

  it("rejects users without Job Plan Runtime access", async () => {
    let called = false;
    const response = await handleJobPlanRuntimeProxyRoute(
      new Request("http://api.test/api/job-plan-runtime"),
      "",
      auth({ ...session, user: { ...session.user, permissions: [] } }),
      async () => {
        called = true;
        return Response.json({});
      },
      "https://jobplan.test",
    );

    expect(response.status).toBe(403);
    expect(called).toBe(false);
  });
});


for (const permission of ["CREATE_TASK", "TASK_CHECKPOINT", "TASK_SUBMIT"]) {
  it(`allows scoped runtime reads for ${permission}`, async () => {
    const response = await handleJobPlanRuntimeProxyRoute(new Request("http://api.test/api/job-plan-runtime"), "",
      auth({...session,user:{...session.user,permissions:[permission]}}), async () => Response.json({success:true}), "https://jobplan.test");
    expect(response.status).toBe(200);
  });
}


for (const [path, body, permission, expected] of [
  ["PLAN/monitor", {}, "REVIEW_TASK", 403],
  ["PLAN/monitor", {}, "TASK_CHECKPOINT", 200],
  ["PLAN", {action:"approve"}, "CREATE_TASK", 403],
  ["PLAN", {action:"approve"}, "REVIEW_TASK", 200],
  ["", {urgent:false}, "UPDATE_PLAN", 403],
  ["", {urgent:false}, "CREATE_TASK", 200],
  ["", {urgent:true}, "TASK_SUBMIT", 200],
  ["", {urgent:false,isNonTechnicalJob:true}, "TASK_EXECUTE", 200],
  ["", {urgent:false,isNonTechnicalJob:true}, "TASK_SUBMIT", 200],
  ["", {urgent:false,isNonTechnicalJob:true}, "TASK_VIEW", 403],
  ["", {urgent:false,isNonTechnicalJob:"true"}, "TASK_EXECUTE", 403],
  ["", {urgent:false,isNonTechnicalJob:false}, "TASK_EXECUTE", 403],
] as const) {
  it(`mutation ${path}/${permission} returns ${expected}`, async () => {
    let calls = 0;
    const response = await handleJobPlanRuntimeProxyRoute(new Request("http://api.test/api/job-plan-runtime/"+path, {
      method:path === "PLAN" ? "PUT" : "POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
    }), path, auth({...session,user:{...session.user,permissions:[permission]}}), async () => { calls++;return Response.json({success:true}); }, "https://jobplan.test");
    expect(response.status).toBe(expected);
    expect(calls).toBe(expected===200?1:0);
  });
}

for (const [roleName, permissions, expected] of [
  ["mis", ["TASK_CHECKPOINT"], 200], [" MIS ", ["TASK_CHECKPOINT"], 200],
  ["kp", ["TASK_CHECKPOINT"], 403], ["qa", ["TASK_CHECKPOINT"], 403],
  ["mis", ["TASK_VIEW"], 403],
] as const) {
  it(`protects actual correction for ${roleName}/${permissions} with ${expected}`, async () => {
    let called = false;
    const response = await handleJobPlanRuntimeProxyRoute(new Request("http://api.test/api/job-plan-runtime/PLAN/monitor", {
      method: "POST", headers: {"content-type":"application/json"},
      body: JSON.stringify({correctActual:true,userId:"FAKE"}),
    }), "PLAN/monitor", auth({...session,user:{...session.user,roleName,permissions:[...permissions]}}),
    async () => { called=true;return Response.json({success:true}); }, "https://jobplan.test");
    expect(response.status).toBe(expected);
    expect(called).toBe(expected===200);
  });
}
