import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { benchmarkOptions, runBenchmark } from "./benchmark";

test("a short profile cannot claim Phase 4 benchmark completion", () => {
  expect(benchmarkOptions([])).toEqual({ profile: "smoke", users: [25, 50, 100], durationMs: 10_000, warmupMs: 1_000, cooldownMs: 1_000, repeats: 1 });
  expect(() => benchmarkOptions(["--profile", "phase4", "--duration-ms", "1000"])).toThrow("PHASE4_MINIMUM_DURATION_REQUIRED");
  expect(benchmarkOptions(["--profile", "phase4"])).toMatchObject({ durationMs: 900_000, warmupMs: 300_000, cooldownMs: 300_000, repeats: 3 });
});

test("benchmark rejects unsupported or ambiguous profiles", () => {
  for (const args of [["--users", "1000"], ["--users", "25,25"], ["--duration-ms", "NaN"], ["--profile", "production"],
    ["--duration-ms", "1", "--duration-ms", "2"], ["--target", "elsewhere"], ["--users"]]) {
    expect(() => benchmarkOptions(args)).toThrow();
  }
});

test("benchmark cannot connect without explicit isolated-environment opt in", async () => {
  if (process.env.SMS_LOCAL_ACCEPTANCE === "1") return;
  await rejects(runBenchmark([]), /LOCAL_ACCEPTANCE_OPT_IN_REQUIRED/u);
});
