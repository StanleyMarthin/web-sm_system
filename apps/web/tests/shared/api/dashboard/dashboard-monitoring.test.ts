import { afterEach, expect, test } from "bun:test";
import { fetchDashboardMonitoringPlans } from "../../../../shared/api/dashboard/dashboard";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
function page(count: number, start = 0) {
  return Response.json({
    statusCode: 200,
    success: true,
    message: "OK",
    data: {
      count,
      items: Array.from({ length: count }, (_, i) => ({
        plan_id: `P${start + i}`,
        core_id: "C",
        car_id: "U",
        panel_id: 1,
        division_id: 4,
        employee_id: `E${i}`,
        task_date: "2026-11-17",
        planned_start_minute: 480,
        planned_finish_minute: 540,
        planned_work_minutes: 60,
        approval_state: "APPROVED",
        execution_state: "NOT_STARTED",
        ledger_state: "UNMATERIALIZED",
        legacy_status: null,
        urgent: false,
        is_rework: false,
        is_overtime: false,
        is_priority: false,
        note: null,
        source: "V2_REDIS",
        has_monitoring: false,
        qc_reviewed: false,
      })),
    },
  });
}
test("loads every scoped page and forwards the selected date, unit and division", async () => {
  const calls: URL[] = [];
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    calls.push(url);
    expect(init?.credentials).toBe("include");
    return url.searchParams.get("page") === "1" ? page(200) : page(1, 200);
  }) as typeof fetch;
  const rows = await fetchDashboardMonitoringPlans("MIS-1", {
    date: "2026-11-17",
    divisionId: "4",
    unitId: "U",
  });
  expect(rows).toHaveLength(201);
  expect(calls.map((url) => url.searchParams.get("page"))).toEqual(["1", "2"]);
  expect(calls[0].searchParams.get("date")).toBe("2026-11-17");
  expect(calls[0].searchParams.get("divisionId")).toBe("4");
  expect(calls[0].searchParams.get("unitId")).toBe("U");
});
test("does not send an exact date when the dashboard selects a range or all dates", async () => {
  const calls: URL[] = [];
  globalThis.fetch = (async (input) => {
    calls.push(new URL(String(input), "http://localhost"));
    return page(0);
  }) as typeof fetch;
  await fetchDashboardMonitoringPlans("MIS-1", { date: "all" });
  await fetchDashboardMonitoringPlans("MIS-1", {
    date: "2026-11-17",
    dateFrom: "2026-11-16",
    dateTo: "2026-11-18",
  });
  expect(calls.every((url) => !url.searchParams.has("date"))).toBe(true);
});
test("rejects repeated pages and service failures instead of displaying partial counts", async () => {
  globalThis.fetch = (async () => page(200)) as typeof fetch;
  let repeated = false;
  try {
    await fetchDashboardMonitoringPlans("MIS-1", { date: "2026-11-17" });
  } catch {
    repeated = true;
  }
  expect(repeated).toBe(true);
  globalThis.fetch = (async () =>
    Response.json(
      { success: false, message: "Tidak tersedia", data: {} },
      { status: 503 },
    )) as typeof fetch;
  let failed = false;
  try {
    await fetchDashboardMonitoringPlans("MIS-1", { date: "2026-11-17" });
  } catch {
    failed = true;
  }
  expect(failed).toBe(true);
});
