import { expect, mock, test } from "bun:test";
import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import type { fetchJobPlanRuntimeList, JobPlanRuntimeListParams } from "@/shared/api/job-plan/job-plan-runtime";

type Result = Awaited<ReturnType<typeof fetchJobPlanRuntimeList>>;
let read: (input: JobPlanRuntimeListParams) => Promise<Result>;
mock.module("@/shared/api/job-plan/job-plan-runtime", () => ({ fetchJobPlanRuntimeList: (input: JobPlanRuntimeListParams) => read(input) }));
const { fetchJobPlanHoursRows } = await import("@/modules/job-plan/job-plan-hours");
const success = (ids: string[]): Result => ({ success: true, result: { items: ids.map(plan_id => ({ plan_id }) as JobPlanRuntimeReadItem), count: ids.length } });

test("hours loader reads all pages, preserving date and browse access without a Countdown restriction", async () => {
  const calls: JobPlanRuntimeListParams[] = [];
  read = async input => {
    calls.push(input);
    return success(input.page === 1 ? Array.from({ length: 200 }, (_, i) => `P${i}`) : ["P200"]);
  };
  const result = await fetchJobPlanHoursRows("USER", "2026-12-23");
  expect(result.success).toBe(true);
  if (!result.success) throw new Error(result.message);
  expect(result.result.items).toHaveLength(201);
  expect(result.result.count).toBe(201);
  expect(calls).toEqual([1, 2].map(page => ({ userId: "USER", date: "2026-12-23", view: "browse", workMode: "all", page, limit: 200 })));
});

test("a later failed page never returns incomplete hours as a successful result", async () => {
  read = async input => input.page === 1 ? success(Array.from({ length: 200 }, (_, i) => `P${i}`)) : { success: false, message: "Muat ulang", errorCode: "UNAVAILABLE", data: {} };
  expect(await fetchJobPlanHoursRows("USER", "2026-12-23")).toMatchObject({ success: false, message: "Muat ulang" });
});

test("repeated pages and the page safety limit fail closed", async () => {
  read = async () => success(Array.from({ length: 200 }, (_, i) => `P${i}`));
  await expect(fetchJobPlanHoursRows("USER", "2026-12-23")).rejects.toThrow("Halaman Plan berulang");
  let calls = 0;
  read = async input => { calls++; return success(Array.from({ length: 200 }, (_, i) => `${input.page}-P${i}`)); };
  await expect(fetchJobPlanHoursRows("USER", "2026-12-23")).rejects.toThrow("belum termuat lengkap");
  expect(calls).toBe(25);
});
