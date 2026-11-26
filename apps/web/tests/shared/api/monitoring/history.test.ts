import { afterEach, expect, test } from "bun:test";
import { fetchMonitoringHistory } from "../../../../shared/api/monitoring/history";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("monitoring popup reads every reviewer session with identity and results", async () => {
  const entries = Array.from({ length: 4 }, (_, index) => ({
    id: `VALIDATION-${index}`, planId: "PLAN / A", reviewerId: index < 3 ? "KD" : "QA",
    reviewerName: index < 3 ? "Ketua divisi" : "Pemeriksa QA", reviewerRole: index < 3 ? "KD" : "QA",
    sequence: index < 3 ? index + 1 : 1, startedAt: "2026-11-18T08:00:00+07:00", finishedAt: "2026-11-18T08:10:00+07:00",
    workDate: "2026-11-18",
    workedMinutes: 10, status: "on_progress", progress: 20 + index * 10, note: `Hasil sesi ${index + 1}`,
  }));
  let request: URL | undefined;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    request = new URL(String(input), "http://localhost");
    expect(init?.credentials).toBe("include");
    expect(init?.cache).toBe("no-store");
    return Response.json({ success: true, message: "OK", data: { entries } });
  }) as typeof fetch;
  const history = await fetchMonitoringHistory("PLAN / A");
  expect(request?.searchParams.get("planId")).toBe("PLAN / A");
  expect(history.length).toBe(4);
  expect(history[3]).toMatchObject({ reviewerName: "Pemeriksa QA", sequence: 1, status: "on_progress", progress: 50, workedMinutes: 10 });
});

test("monitoring popup distinguishes empty history from denied or malformed responses", async () => {
  globalThis.fetch = (async () => Response.json({ success: true, message: "OK", data: { entries: [] } })) as typeof fetch;
  expect(await fetchMonitoringHistory("P")).toEqual([]);
  globalThis.fetch = (async () => Response.json({ success: false, message: "Tidak memiliki akses pekerjaan ini" }, { status: 403 })) as typeof fetch;
  const forbidden = await fetchMonitoringHistory("P").then(() => null, (error: Error) => error.message);
  expect(forbidden).toBe("Tidak memiliki akses pekerjaan ini");
  globalThis.fetch = (async () => Response.json({ success: true, data: { entries: [{ id: "INCOMPLETE" }] } })) as typeof fetch;
  const malformed = await fetchMonitoringHistory("P").then(() => null, (error: Error) => error.message);
  expect(malformed).toBe("Format hasil monitoring belum sesuai. Coba muat ulang.");
});
