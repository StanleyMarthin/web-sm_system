import { afterEach, expect, test } from "bun:test";
import { fetchJobPlanInstructionHistory } from "../../../../shared/api/job-plan/instruction-history";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const item = {
  planId: "PLAN-1", taskDate: "2026-11-25", instruction: "Perbaiki sambungan kiri",
  executionNote: "Sisi kanan belum selesai", progressPercent: 60, status: "on_progress",
};

test("instruction suggestions query the same Countdown without a day filter", async () => {
  let requested: URL | undefined;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requested = new URL(String(input), "http://localhost");
    expect(init).toMatchObject({ credentials: "include", cache: "no-store" });
    return Response.json({ success: true, data: { items: [item] } });
  }) as typeof fetch;
  expect(await fetchJobPlanInstructionHistory({ userId: "KD-1", coreId: "CORE / A" }))
    .toEqual({ success: true, items: [item] });
  expect(requested?.pathname).toBe("/api/job-plan-runtime/instruction-history");
  expect(requested?.searchParams.get("coreId")).toBe("CORE / A");
  expect(requested?.searchParams.has("date")).toBe(false);
});

test("empty history is valid and denied, malformed or unavailable history is recoverable", async () => {
  const query = { userId: "KD-1", coreId: "CORE-1" };
  globalThis.fetch = (async () => Response.json({ success: true, data: { items: [] } })) as typeof fetch;
  expect(await fetchJobPlanInstructionHistory(query)).toEqual({ success: true, items: [] });
  globalThis.fetch = (async () => Response.json({ success: false, message: "Tidak memiliki akses" }, { status: 403 })) as typeof fetch;
  expect(await fetchJobPlanInstructionHistory(query)).toEqual({ success: false, message: "Tidak memiliki akses" });
  for (const items of [[{ instruction: "Tanpa identitas" }], Array(6).fill(item), [{ ...item, progressPercent: 101 }]]) {
    globalThis.fetch = (async () => Response.json({ success: true, data: { items } })) as typeof fetch;
    expect((await fetchJobPlanInstructionHistory(query)).success).toBe(false);
  }
  globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
  expect((await fetchJobPlanInstructionHistory(query)).success).toBe(false);
});
