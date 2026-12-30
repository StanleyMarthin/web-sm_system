import { expect, test } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import type { CountdownTargetReduction } from "@smsystem/contracts/countdown";
import type { CountdownRepository } from "@/repositories/countdown/countdown.repo";
import type { WebSession } from "@/services/auth/session.service";
import { DefaultCountdownService } from "@/services/countdown/countdown.service";
import { handleCountdownTargetReductionContextRoute, handleCountdownDetailRoute, handleCountdownTargetReductionRoute } from "@/routes/countdown/countdown.routes";
import type { AuthService } from "@/services/auth/auth.service";

const session = {
  user: { employeeId: "QA", permissions: [permissionCodes.viewCountdown, permissionCodes.countdownReduceTarget, permissionCodes.reviewTask],
    scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } },
} as unknown as WebSession;
const input: CountdownTargetReduction = { commandId: "reduce-plan-1", remainingMinutes: 120,
  expectedTargetMinutes: 240, expectedActualMinutes: 60, reason: "Lingkup dikurangi", plan: { planId: "P", expectedVersion: 1 } };

function fixture() {
  const plan = { plan_id: "P", core_id: "CD", car_id: "U", panel_id: 1, division_id: 7, employee_id: "PIC",
    task_date: "2026-12-14", planned_start_minute: 480, planned_finish_minute: 660, planned_work_minutes: 180,
    approval_state: "UNIT_REVIEW", execution_state: "NOT_STARTED", ledger_state: "UNMATERIALIZED", legacy_status: null,
    urgent: false, is_rework: false, is_overtime: false, is_priority: false, note: null, source: "V2_REDIS", version: 1 };
  const state = { plan, saved: false, writes: 0, syncs: 0, failSql: false, failSync: false, failNative: false,
    received: [] as Record<string, unknown>[], actor: "", scope: {} as WebSession["user"]["scope"] };
  const repository = { async reduceCountdownTarget(params: Parameters<CountdownRepository["reduceCountdownTarget"]>[0]) {
    state.actor = params.employeeId; state.scope = params.scope;
    if (state.saved) return { countdownId: "CD", targetHours: 3, remainingHours: 2, reused: true };
    const version = await params.beforeWrite?.();
    if (state.failSql) throw Error("SQL unavailable");
    state.saved = true; state.writes++;
    return { countdownId: "CD", targetHours: 3, remainingHours: 2, reused: false, ...(typeof version === "number" ? { planVersion: version } : {}) };
  } } as unknown as CountdownRepository;
  const fetcher = (async (url: string | URL | Request, options?: RequestInit) => {
    const address = new URL(String(url));
    expect(address.searchParams.get("userId") ?? JSON.parse(String(options?.body)).userId).toBe("QA");
    if (address.pathname.endsWith("/balance")) {
      state.syncs++;
      return Response.json({ success: !state.failSync }, { status: state.failSync ? 503 : 200 });
    }
    if (options?.method !== "PUT") return Response.json({ statusCode: 200, success: true, message: "OK", data: plan });
    const body = JSON.parse(String(options.body)); state.received.push(body);
    if (state.failNative) return Response.json({ success: false }, { status: 409 });
    if (state.received.length === 1 && body.expectedVersion !== plan.version) return Response.json({ success: false }, { status: 409 });
    if (state.received.length === 1) { plan.version = 2; plan.planned_work_minutes = body.plannedWorkMinutes; }
    return Response.json({ statusCode: 200, success: true, message: "OK", data: { planId: "P", version: 2 } });
  }) as typeof fetch;
  return { state, service: new DefaultCountdownService(repository, fetcher, "http://runtime.test") };
}

test("review corrects daily Plan3 to2 before saving Countdown4 to3 and refreshes its native balance", async () => {
  const { state, service } = fixture();
  const result = await service.reduceTarget(session, "CD", input);
  expect(result.planVersion).toBe(2);
  expect(state.received).toEqual([{ userId: "QA", action: "correct", commandId: input.commandId, expectedVersion: 1,
    plannedWorkMinutes: 120, note: input.reason }]);
  expect(state.actor).toBe("QA"); expect(state.scope).toEqual(session.user.scope);
  expect(state.writes).toBe(1); expect(state.syncs).toBe(1);
});
test("a saved target retries only balance sync without cutting twice", async () => {
  const { state, service } = fixture(); state.failSync = true;
  try { await service.reduceTarget(session, "CD", input); throw Error("expected failure"); }
  catch (error) { expect((error as Error).message).toBe("COUNTDOWN_BALANCE_SYNC_PENDING"); expect((error as { data: unknown }).data).toEqual({ saved: true, commandId: input.commandId }); }
  state.failSync = false;
  expect((await service.reduceTarget(session, "CD", input)).reused).toBe(true);
  expect(state.writes).toBe(1); expect(state.received.length).toBe(1); expect(state.syncs).toBe(2);
});
test("SQL failure after Plan correction can retry the same native command despite the new Plan version", async () => {
  const { state, service } = fixture(); state.failSql = true;
  await expect(service.reduceTarget(session, "CD", input)).rejects.toThrow("COUNTDOWN_TARGET_PARTIAL");
  expect(state.saved).toBe(false); state.failSql = false;
  await service.reduceTarget(session, "CD", input);
  expect(state.received.length).toBe(2); expect(state.received[1]).toEqual(state.received[0]); expect(state.writes).toBe(1);
});
test("unrelated or terminal Plan cannot cut Countdown", async () => {
  for (const values of [{ core_id: "OTHER" }, { plan_id: "OTHER" }, { approval_state: "APPROVED" }]) {
    const { state, service } = fixture(); Object.assign(state.plan, values);
    await expect(service.reduceTarget(session, "CD", input)).rejects.toThrow();
    expect(state.saved).toBe(false); expect(state.received.length).toBe(0);
  }
});
test("a new command using a stale Plan version is rejected by native CAS", async () => {
  const { state, service } = fixture(); state.plan.version = 2;
  await expect(service.reduceTarget(session, "CD", input)).rejects.toThrow("COUNTDOWN_PLAN_REDUCTION_FAILED");
  expect(state.saved).toBe(false);
});
test("native conflict leaves SQL unchanged and does not refresh balance", async () => {
  const { state, service } = fixture(); state.failNative = true;
  await expect(service.reduceTarget(session, "CD", input)).rejects.toThrow("COUNTDOWN_PLAN_REDUCTION_FAILED");
  expect(state.saved).toBe(false); expect(state.syncs).toBe(0);
});
test("permissions rather than role names authorize target and Plan correction", async () => {
  const { state, service } = fixture();
  for (const permissions of [[], [permissionCodes.countdownSubmitApproval], [permissionCodes.countdownReduceTarget]]) {
    await expect(service.reduceTarget({ ...session, user: { ...session.user, permissions } }, "CD", input)).rejects.toThrow("COUNTDOWN_REVISION_FORBIDDEN");
  }
  expect(state.received.length).toBe(0); expect(state.saved).toBe(false);
});
test("direct cut keeps an already smaller Plan out of native mutation", async () => {
  const { state, service } = fixture(); state.plan.planned_work_minutes = 60;
  await service.reduceTarget(session, "CD", input);
  expect(state.received.length).toBe(0); expect(state.saved).toBe(true);
});
test("target route rejects unauthenticated, forbidden and invalid bodies before service mutation", async () => {
  const { state, service } = fixture();
  const req = (body: unknown) => new Request("http://api.test/api/countdown/CD/target-reduction", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  const auth = (value: WebSession | null) => ({ getCurrentSession: async () => value }) as unknown as AuthService;
  expect((await handleCountdownTargetReductionRoute(req(input), "CD", auth(null), service)).status).toBe(401);
  expect((await handleCountdownTargetReductionRoute(req(input), "CD", auth({ ...session, user: { ...session.user, permissions: [permissionCodes.viewCountdown] } }), service)).status).toBe(403);
  expect((await handleCountdownTargetReductionRoute(req({ ...input, remainingMinutes: -1 }), "CD", auth(session), service)).status).toBe(400);
  expect(state.saved).toBe(false);
});


test("QA target context uses granular cut access, retains scoped lookup and excludes full detail", async () => {
  const actor = { ...session, user: { ...session.user, permissions: [permissionCodes.countdownReduceTarget, permissionCodes.reviewTask] } };
  const auth = { getCurrentSession: async () => actor } as unknown as AuthService;
  let queried = false;
  const repo = { async findCountdownDetail(params: { employeeId: string; scope: unknown; countdownId: string }) {
    queried = true; expect(params).toEqual({ employeeId: "QA", scope: actor.user.scope, countdownId: "CD" });
    return { countdownId: "CD", carId: "U", divisionId: 7, panelName: "Door", sectionName: "LH", jobTypeName: "Repair",
      status: "PROSES", targetHoursInitial: 4, timeExtensionHours: 0, targetHoursRevised: 4, totalActualHours: 1, remainingHours: 3,
      note: "Private full detail", details: [{ employeeId: "OTHER" }], photos: ["private-photo"] };
  } } as unknown as CountdownRepository;
  const service = new DefaultCountdownService(repo);
  const request = new Request("http://api.test/api/countdown/CD/target-reduction");
  const full = await handleCountdownDetailRoute(request, "CD", auth, service);
  expect(full.status).toBe(403); expect(queried).toBe(false);
  const response = await handleCountdownTargetReductionContextRoute(request, "CD", auth, service);
  expect(response.status).toBe(200); expect(queried).toBe(true);
  const body = await response.json(); expect(body.data.canReduceTarget).toBe(true);
  expect(body.data.countdown.remainingHours).toBe(3);
  expect(body.data.countdown.note).toBeUndefined(); expect(body.data.countdown.photos).toBeUndefined(); expect(body.data.countdown.details).toBeUndefined();
  const mutation = fixture();
  expect((await handleCountdownTargetReductionRoute(new Request(request, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }), "CD", auth, mutation.service)).status).toBe(200);
});

test("target context rejects missing permission/session and preserves scope denial or missing record", async () => {
  const request = new Request("http://api.test/api/countdown/CD/target-reduction");
  const auth = (value: WebSession | null) => ({ getCurrentSession: async () => value }) as unknown as AuthService;
  let reads = 0;
  let scopeDenied = false;
  const service = new DefaultCountdownService({ async findCountdownDetail() { reads++; if (scopeDenied) throw Error("SCOPE_FORBIDDEN"); return null; } } as unknown as CountdownRepository);
  expect((await handleCountdownTargetReductionContextRoute(request, "CD", auth(null), service)).status).toBe(401);
  for (const permissions of [[], [permissionCodes.viewCountdown], [permissionCodes.countdownSubmitApproval]]) {
    expect((await handleCountdownTargetReductionContextRoute(request, "CD", auth({ ...session, user: { ...session.user, permissions } }), service)).status).toBe(403);
  }
  expect(reads).toBe(0);
  expect((await handleCountdownTargetReductionContextRoute(request, "CD", auth(session), service)).status).toBe(404);
  scopeDenied = true;
  expect((await handleCountdownTargetReductionContextRoute(request, "CD", auth(session), service)).status).toBe(403);
});
