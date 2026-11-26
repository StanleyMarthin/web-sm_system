import { afterEach, expect, test } from "bun:test";
import { fetchWorkHoursPlans, saveWorkHoursControl } from "../../../../shared/api/monitoring/work-hours";
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const raw = (id: string, date: string) => ({ plan_id: id, core_id: "CORE", employee_id: "EMP", car_id: "A", panel_id: 1, division_id: 12,
  task_date: date, planned_start_minute: 480, planned_finish_minute: 600, planned_work_minutes: 120,
  approval_state: "APPROVED", execution_state: "NOT_STARTED", ledger_state: "UNMATERIALIZED", legacy_status: null,
  urgent: false, is_rework: false, is_overtime: false, is_priority: false, note: null, source: "V2_REDIS" });
test("weekly actual fetch uses seven dates with complete pagination instead of all history", async () => {
  const calls: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input), "http://localhost"); calls.push(url);
    const date = url.searchParams.get("date")!; const page = Number(url.searchParams.get("page"));
    const items = date === "2026-11-16" ? Array.from({ length: page === 1 ? 200 : 1 }, (_, i) => raw(`${page}-${i}`, date)) : [];
    return Response.json({ statusCode: 200, success: true, message: "OK", data: { items, count: items.length } });
  }) as typeof fetch;
  const items = await fetchWorkHoursPlans("EMP", "2026-11-18");
  expect(items.length).toBe(201);
  expect(calls.length).toBe(8);
  expect(new Set(calls.map((url) => url.searchParams.get("date"))).size).toBe(7);
  expect(calls.every((url) => url.searchParams.get("workMode") === "all")).toBe(true);
});
test("repeat pages fail rather than duplicate hours and mutation conflict is shown", async () => {
  globalThis.fetch = (async () => Response.json({ statusCode: 200, success: true, message: "OK", data: { items: Array.from({ length: 200 }, () => raw("REPEATED", "2026-11-16")), count: 200 } })) as typeof fetch;
  const failed = await fetchWorkHoursPlans("EMP", "2026-11-18").then(() => null, (error: Error) => error.message);
  expect(failed).toContain("Muat ulang");
  let body: unknown;
  globalThis.fetch = (async (_input: unknown, options?: RequestInit) => { body = JSON.parse(String(options?.body)); return Response.json({ success: false, message: "Data sudah berubah" }, { status: 409 }); }) as typeof fetch;
  const conflict = await saveWorkHoursControl({ employeeId: "EMP", workDate: "2026-11-18", normalMinutes: 480, overtimeMinutes: 0, note: "Kontrol", expectedVersion: 3 }).then(() => null, (error: Error) => error.message);
  expect(conflict).toBe("Data sudah berubah");
  expect(body as Record<string, unknown>).toMatchObject({ expectedVersion: 3, normalMinutes: 480 });
});
