import { describe, expect, test } from "bun:test";
import { measureLoad, percentile } from "./load";

describe("acceptance load measurement", () => {
  test("reports nearest rank without replacing absent latency with zero", () => {
    expect(percentile([], 0.95)).toBe(null);
    const latencies = Array.from({ length: 100 }, (_, index) => 100 - index);
    expect(percentile(latencies, 0.5)).toBe(50);
    expect(percentile(latencies, 0.95)).toBe(95);
    expect(percentile(latencies, 0.99)).toBe(99);
    expect(latencies[0]).toBe(100);
    expect(() => percentile([Number.NaN], 0.95)).toThrow("INVALID_LATENCY");
    expect(() => percentile([1], 0)).toThrow("INVALID_QUANTILE");
  });

  test("keeps concurrent failures visible in the result", async () => {
    const active = new Set<number>();
    let peak = 0;
    const result = await measureLoad(4, 20, async worker => {
      active.add(worker);
      peak = Math.max(peak, active.size);
      await new Promise(resolve => setTimeout(resolve, 2));
      active.delete(worker);
      if (worker === 0) throw new Error("SYNTHETIC_CONFLICT:do not log payload");
    });
    expect(peak).toBe(4);
    expect(result.requests > 0).toBe(true);
    expect(result.failures > 0).toBe(true);
    expect(result.errors.SYNTHETIC_CONFLICT).toBe(result.failures);
    expect(result.requestsPerSecond > 0).toBe(true);
    expect(result.p95Ms === null).toBe(false);
  });

  test("rejects load that escapes the reviewed 100-user stress profile", async () => {
    for (const [users, duration] of [[0, 1], [101, 1], [1, 0], [1, 3_600_001]]) {
      let ran = false;
      let rejected = false;
      try { await measureLoad(users!, duration!, async () => { ran = true; }); } catch { rejected = true; }
      expect(rejected).toBe(true);
      expect(ran).toBe(false);
    }
  });

  test("does not copy arbitrary driver messages or payload values into evidence", async () => {
    const result = await measureLoad(1, 3, async () => {
      await new Promise(resolve => setTimeout(resolve, 1));
      throw new Error("Duplicate value 'synthetic-private-value' in query");
    });
    expect(Object.keys(result.errors)).toEqual(["UNEXPECTED_ERROR"]);
  });
});
