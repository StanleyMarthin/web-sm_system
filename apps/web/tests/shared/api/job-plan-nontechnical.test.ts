import { afterEach, expect, test } from "bun:test";
import { issueOwnNonTechnicalJobPlan } from "../../../shared/api/job-plan/job-plan-runtime";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const input = {
  userId: "PIC-1", employeeId: "PIC-1", coreId: "CORE-WORKSHOP", commandId: "draft-1",
  taskDate: "2026-12-15", plannedStartMinute: 480, plannedWorkMinutes: 60,
  jobDescription: "Training", note: null, isNonTechnicalJob: true,
  urgent: false, isOvertime: false, isRework: false, isPriority: false,
};

test("own nontechnical issue uses existing create and submit, retaining server state", async () => {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (path, init) => {
    calls.push({ path: String(path), body: JSON.parse(String(init?.body)) });
    return Response.json({ statusCode: 200, success: true, message: "ok", data: {
      planId: "PLAN-1", version: calls.length, approvalState: calls.length === 1 ? "DRAFT" : "APPROVED",
    } });
  }) as typeof fetch;
  const result = await issueOwnNonTechnicalJobPlan(input);
  expect(calls).toEqual([
    { path: "/api/job-plan-runtime", body: input },
    { path: "/api/job-plan-runtime/PLAN-1", body: { action: "submit", userId: "PIC-1", commandId: "draft-1:submit", expectedVersion: 1 } },
  ]);
  expect(result.success && result.result.approvalState).toBe("APPROVED");
});

test("other PIC, technical work and rejected create never submit", async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; return Response.json({ success: false, message: "Scope denied" }, { status: 403 }); }) as typeof fetch;
  expect((await issueOwnNonTechnicalJobPlan({ ...input, employeeId: "OTHER" })).success).toBe(false);
  expect((await issueOwnNonTechnicalJobPlan({ ...input, isNonTechnicalJob: false })).success).toBe(false);
  expect(calls).toBe(0);
  expect((await issueOwnNonTechnicalJobPlan(input)).success).toBe(false);
  expect(calls).toBe(1);
});

test("a lost response keeps issuance unconfirmed", async () => {
  globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
  expect((await issueOwnNonTechnicalJobPlan(input)).success).toBe(false);
});
