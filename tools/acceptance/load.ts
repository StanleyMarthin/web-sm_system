import { performance } from "node:perf_hooks";

export interface LoadSample {
  concurrency: number;
  durationMs: number;
  requests: number;
  failures: number;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  requestsPerSecond: number;
  errors: Record<string, number>;
}

export function percentile(values: number[], quantile: number): number | null {
  if (quantile <= 0 || quantile > 1 || !Number.isFinite(quantile)) throw new Error("INVALID_QUANTILE");
  if (!values.length) return null;
  if (values.some(value => !Number.isFinite(value) || value < 0)) throw new Error("INVALID_LATENCY");
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * quantile) - 1]!;
}

export async function measureLoad(
  concurrency: number,
  durationMs: number,
  execute: (worker: number, iteration: number) => Promise<void>,
  pace?: (worker: number, iteration: number) => Promise<void>,
): Promise<LoadSample> {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100 ||
      !Number.isInteger(durationMs) || durationMs < 1 || durationMs > 3_600_000) {
    throw new Error("INVALID_LOAD_PROFILE");
  }
  const began = performance.now();
  const stopAt = began + durationMs;
  const latencies: number[] = [];
  const errors: Record<string, number> = {};
  let failures = 0;
  await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
    let iteration = 0;
    while (performance.now() < stopAt) {
      const start = performance.now();
      try {
        await execute(worker, iteration++);
      } catch (error) {
        failures += 1;
        const driverCode = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        const messageCode = error instanceof Error ? /^[A-Z][A-Z0-9_]{0,63}(?::|$)/u.exec(error.message)?.[0].replace(/:$/u, "") : undefined;
        const code = /^[A-Z][A-Z0-9_]{0,63}$/u.test(driverCode) ? driverCode : messageCode ?? "UNEXPECTED_ERROR";
        errors[code] = (errors[code] ?? 0) + 1;
      } finally {
        latencies.push(performance.now() - start);
      }
      if (pace) await pace(worker, iteration);
    }
  }));
  const elapsed = performance.now() - began;
  return { concurrency, durationMs: elapsed, requests: latencies.length, failures,
    p50Ms: percentile(latencies, 0.5), p95Ms: percentile(latencies, 0.95), p99Ms: percentile(latencies, 0.99),
    requestsPerSecond: latencies.length / (elapsed / 1_000), errors };
}
