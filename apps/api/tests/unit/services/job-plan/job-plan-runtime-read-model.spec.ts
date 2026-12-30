import { describe, expect, it } from "bun:test";
import { HttpJobPlanRuntimeReadModel } from "../../../../src/services/job-plan/job-plan-runtime-read-model";

function item(id: number) {
  return { plan_id: `PLAN-${id}`, core_id: "CORE-1", car_id: "CAR-1", panel_id: 1, division_id: 4,
    employee_id: "EMP-1", task_date: "2026-10-30", planned_start_minute: 480, planned_finish_minute: 540,
    planned_work_minutes: 60, approval_state: "APPROVED", execution_state: "HOLD", ledger_state: "UNMATERIALIZED",
    legacy_status: null, urgent: false, is_rework: false, is_overtime: false, is_priority: false, note: null,
    source: "V2_REDIS", progress_percent: 80.5, execution_note: "Menunggu sparepart",
    execution_segments: [{ segment_id: `SEG-${id}`, started_at: "2026-10-30T08:00:00+07:00", finished_at: "2026-10-30T09:00:00+07:00", break_minutes: 0, worked_minutes: 60, close_reason: "HOLD" }],
  };
}

describe("runtime read pagination", () => {
  it("retains manual progress and segment history beyond the first 200 plans", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      const items = new URL(url).searchParams.get("page") === "1" ? Array.from({ length: 200 }, (_, i) => item(i)) : [item(200)];
      return Response.json({ statusCode: 200, success: true, message: "OK", data: { items, count: items.length } });
    }) as typeof fetch;
    const result = await new HttpJobPlanRuntimeReadModel(fetcher, "http://runtime").listByCoreIds("EMP-1", ["CORE-1", "CORE-1"]);
    expect(result.length).toBe(201);
    expect(calls.length).toBe(2);
    expect(result[200]?.progress_percent).toBe(80.5);
    expect(result[200]?.execution_segments?.[0]?.worked_minutes).toBe(60);
  });
  it("forwards server capabilities and an explicit empty denial for the requested actor", async () => {
    let requestedUser: string | null = null;
    const fetcher = (async (url: string) => {
      requestedUser = new URL(url).searchParams.get("userId");
      return Response.json({ statusCode: 200, success: true, message: "OK", data: {
        items: [{ ...item(1), approval_stage_code: "KP", approval_stage_label: "Review KP", available_actions: ["monitor", "validate"] },
          { ...item(2), available_actions: [], availableActions: ["approve"] }], count: 2,
      } });
    }) as typeof fetch;
    const rows = await new HttpJobPlanRuntimeReadModel(fetcher, "http://runtime").listByCoreIds("REVIEWER-1", ["CORE-1"]);
    expect(requestedUser).toBe("REVIEWER-1");
    expect(rows[0]?.approval_stage_code).toBe("KP");
    expect(rows[0]?.approval_stage_label).toBe("Review KP");
    expect(rows[0]?.available_actions).toEqual(["monitor", "validate"]);
    expect(rows[1]?.available_actions).toEqual([]);
  });

  it("paginates listByDate, returns empty on 403, and throws on 500", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      const parsed = new URL(url);
      const page = parsed.searchParams.get("page");
      const items = page === "1" ? Array.from({ length: 200 }, (_, i) => item(i)) : [item(200)];
      return Response.json({ statusCode: 200, success: true, message: "OK", data: { items, count: items.length } });
    }) as typeof fetch;

    const rows = await new HttpJobPlanRuntimeReadModel(fetcher, "http://runtime").listByDate("EMP-1", "2026-12-07");
    expect(rows.length).toBe(201);
    expect(calls[0]).toContain("view=execution");
    expect(calls[0]).toContain("date=2026-12-07");

    const forbidden = (async () => new Response(null, { status: 403 })) as typeof fetch;
    expect(await new HttpJobPlanRuntimeReadModel(forbidden, "http://runtime").listByDate("EMP-1", "2026-12-07")).toEqual([]);

    const unavailable = (async () => new Response(null, { status: 500 })) as typeof fetch;
    let listError = "";
    try {
      await new HttpJobPlanRuntimeReadModel(unavailable, "http://runtime").listByDate("EMP-1", "2026-12-07");
    } catch (error) {
      listError = error instanceof Error ? error.message : String(error);
    }
    expect(listError).toBe("JOB_PLAN_RUNTIME_READ_MODEL_UNAVAILABLE");
  });

  it("reads single plan detail via getByPlanId, returns null on 403/404, and throws on 500", async () => {
    const ok = (async () => Response.json({ statusCode: 200, success: true, message: "OK", data: item(7) })) as typeof fetch;
    const found = await new HttpJobPlanRuntimeReadModel(ok, "http://runtime").getByPlanId("EMP-1", "PLAN-7");
    expect(found?.plan_id).toBe("PLAN-7");

    const missing = (async () => new Response(null, { status: 404 })) as typeof fetch;
    expect(await new HttpJobPlanRuntimeReadModel(missing, "http://runtime").getByPlanId("EMP-1", "PLAN-7")).toBe(null);

    const forbidden = (async () => new Response(null, { status: 403 })) as typeof fetch;
    expect(await new HttpJobPlanRuntimeReadModel(forbidden, "http://runtime").getByPlanId("EMP-1", "PLAN-7")).toBe(null);

    const unavailable = (async () => new Response(null, { status: 502 })) as typeof fetch;
    let detailError = "";
    try {
      await new HttpJobPlanRuntimeReadModel(unavailable, "http://runtime").getByPlanId("EMP-1", "PLAN-7");
    } catch (error) {
      detailError = error instanceof Error ? error.message : String(error);
    }
    expect(detailError).toBe("JOB_PLAN_RUNTIME_READ_MODEL_UNAVAILABLE");
  });
});
