import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { getAvailability } from "../../apps/api/src/services/inventory/inventory-engine";
import { captureAcceptanceIdentity } from "./evidence";
import { createInventoryFixture, executeInventory, type InventoryFixture } from "./inventory-fixture";
import { measureLoad, percentile } from "./load";

interface BenchmarkOptions {
  profile: "smoke" | "phase4";
  users: number[];
  durationMs: number;
  warmupMs: number;
  cooldownMs: number;
  repeats: number;
}

export function benchmarkOptions(args: string[]): BenchmarkOptions {
  const allowed = new Set(["--profile", "--users", "--duration-ms", "--warmup-ms", "--cooldown-ms", "--repeats"]);
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]!;
    const value = args[index + 1];
    if (!allowed.has(key) || !value || values.has(key)) throw new Error("INVALID_BENCHMARK_OPTION");
    values.set(key, value);
  }
  const profile = values.get("--profile") ?? "smoke";
  if (profile !== "smoke" && profile !== "phase4") throw new Error("INVALID_BENCHMARK_PROFILE");
  const options: BenchmarkOptions = {
    profile, users: (values.get("--users") ?? "25,50,100").split(",").map(Number),
    durationMs: Number(values.get("--duration-ms") ?? (profile === "phase4" ? 900_000 : 10_000)),
    warmupMs: Number(values.get("--warmup-ms") ?? (profile === "phase4" ? 300_000 : 1_000)),
    cooldownMs: Number(values.get("--cooldown-ms") ?? (profile === "phase4" ? 300_000 : 1_000)),
    repeats: Number(values.get("--repeats") ?? (profile === "phase4" ? 3 : 1)),
  };
  if (!options.users.length || new Set(options.users).size !== options.users.length ||
      options.users.some(value => ![25, 50, 100].includes(value)) ||
      !Number.isInteger(options.durationMs) || options.durationMs < 1 || options.durationMs > 3_600_000 ||
      !Number.isInteger(options.warmupMs) || options.warmupMs < 0 || options.warmupMs > 3_600_000 ||
      !Number.isInteger(options.cooldownMs) || options.cooldownMs < 0 || options.cooldownMs > 3_600_000 ||
      !Number.isInteger(options.repeats) || options.repeats < 1 || options.repeats > 10) throw new Error("INVALID_BENCHMARK_PROFILE");
  if (profile === "phase4" && (options.durationMs < 900_000 || options.warmupMs < 300_000 || options.cooldownMs < 300_000 || options.repeats < 3)) {
    throw new Error("PHASE4_MINIMUM_DURATION_REQUIRED");
  }
  return options;
}

async function counters(pool: Pool) {
  const [status] = await pool.query<RowDataPacket[]>(`SHOW GLOBAL STATUS WHERE Variable_name IN
    ('Innodb_row_lock_time','Innodb_row_lock_waits','Threads_running','Threads_connected')`);
  const [outbox] = await pool.query<RowDataPacket[]>(`SELECT delivery_status,COUNT(*) AS eventCount,
    MAX(TIMESTAMPDIFF(MICROSECOND,created_at,UTC_TIMESTAMP(3))) AS oldestAgeMicroseconds
    FROM sms_db.sm_transaction_outbox GROUP BY delivery_status ORDER BY delivery_status`);
  return { server: Object.fromEntries(status.map(row => [String(row.Variable_name), String(row.Value)])), outbox };
}

async function reconcile(pool: Pool, fixture: InventoryFixture) {
  const [balances] = await pool.query<RowDataPacket[]>(`SELECT b.id,CAST(b.qty AS CHAR) AS balanceQuantity,
    CAST(COALESCE((SELECT SUM(CASE WHEN i.destination_balance_id=b.id THEN i.base_qty ELSE 0 END
      - CASE WHEN i.source_balance_id=b.id THEN i.base_qty ELSE 0 END)
      FROM sms_warehouse.wh_inventory_movement_items i
      WHERE i.destination_balance_id=b.id OR i.source_balance_id=b.id),0) AS CHAR) AS ledgerQuantity
    FROM sms_warehouse.wh_inventory_balances b WHERE b.item_id=? ORDER BY b.id`, [fixture.itemId]);
  const { parseQuantity } = await import("../../apps/api/src/services/transactions/decimal");
  const mismatches = balances.filter(row => parseQuantity(String(row.balanceQuantity)) !== parseQuantity(String(row.ledgerQuantity)));
  return { itemId: fixture.itemId, balances, mismatches: mismatches.length };
}

export async function runBenchmark(args: string[]) {
  if (process.env.SMS_LOCAL_ACCEPTANCE !== "1") throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
  const options = benchmarkOptions(args);
  const { loadVerifiedLocalPool } = await import("../schema/runner");
  const { pool, identity } = await loadVerifiedLocalPool();
  const startedAt = new Date().toISOString();
  try {
    const installation = await captureAcceptanceIdentity(pool, identity.serverUuid);
    const results = [];
    const mixes = [80, 90, 60, 50];
    for (let repeat = 1; repeat <= options.repeats; repeat += 1) {
      for (const readPercent of mixes) {
        for (const users of options.users) {
          const fixture = await createInventoryFixture(pool, "1000.000001");
          const before = await counters(pool);
          const waits: number[] = [];
          const measuredPool = new Proxy(pool, { get(target, property) {
            if (property === "getConnection") return async () => {
              const began = performance.now();
              try { return await target.getConnection(); }
              finally { waits.push(performance.now() - began); }
            };
            const member = Reflect.get(target, property);
            return typeof member === "function" ? member.bind(target) : member;
          } });
          const pace = async (worker: number, iteration: number) => {
            const thinkTimeMs = 25 + (worker * 17 + iteration * 37) % 51;
            await new Promise(resolve => setTimeout(resolve, thinkTimeMs));
          };
          const execute = async (worker: number, iteration: number) => {
            if ((iteration * 37 + worker * 17) % 100 < readPercent) {
              const connection = await measuredPool.getConnection();
              try {
                const availability = await getAvailability(connection, [fixture.firstBalanceId, fixture.secondBalanceId]);
                if (availability.length !== 2) throw new Error("BENCHMARK_AVAILABILITY_INCOMPLETE");
              } finally { connection.release(); }
            } else {
              await executeInventory(measuredPool, { businessEventKey: `benchmark:${randomUUID()}`, movementType: "TRANSFER", items: [
                { itemId: fixture.itemId, quantity: "0.000001", sourceBalanceId: fixture.firstBalanceId, destination: fixture.second },
                { itemId: fixture.itemId, quantity: "0.000001", sourceBalanceId: fixture.secondBalanceId, destination: fixture.first },
              ] });
            }
          };
          console.log(JSON.stringify({ event: "benchmark.start", profile: options.profile, repeat, users, readPercent, hotKeyPercent: 100 }));
          const memoryBefore = process.memoryUsage();
          const cpuBefore = process.cpuUsage();
          const warmup = options.warmupMs ? await measureLoad(users, options.warmupMs, execute, pace) : null;
          waits.length = 0;
          const steady = await measureLoad(users, options.durationMs, execute, pace);
          const poolWait = { samples: waits.length, p50Ms: percentile(waits, 0.5), p95Ms: percentile(waits, 0.95), p99Ms: percentile(waits, 0.99) };
          const cooldown = options.cooldownMs ? await measureLoad(users, options.cooldownMs, execute, pace) : null;
          const reconciliation = await reconcile(pool, fixture);
          const result = { repeat, users, readPercent, writePercent: 100 - readPercent, hotKeyPercent: 100,
            warmup, steady, cooldown, poolWait, resources: { memoryBefore, memoryAfter: process.memoryUsage(), cpuMicroseconds: process.cpuUsage(cpuBefore) },
            before, after: await counters(pool), reconciliation };
          results.push(result);
          console.log(JSON.stringify({ event: "benchmark.complete", ...result }));
        }
      }
    }
    const failures = results.reduce((sum, result) => sum + result.steady.failures + (result.warmup?.failures ?? 0) + (result.cooldown?.failures ?? 0), 0);
    const mismatches = results.reduce((sum, result) => sum + result.reconciliation.mismatches, 0);
    const completedInstallation = await captureAcceptanceIdentity(pool, identity.serverUuid);
    const sourceAndSchemaStable = JSON.stringify(installation.sourceHashes) === JSON.stringify(completedInstallation.sourceHashes)
      && installation.schemaHash === completedInstallation.schemaHash;
    const evidence = { startedAt, completedAt: new Date().toISOString(), scope: "actual MySQL canonical inventory service; HTTP/browser excluded",
      profile: options, phase4DurationCriteriaMet: options.profile === "phase4", fullPhase4Acceptance: false,
      pacing: { minimumThinkMs: 25, maximumThinkMs: 75, deterministicSeed: "worker17-iteration37" }, poolConnectionLimit: 8,
      installation, completedInstallation, sourceAndSchemaStable, failures, mismatches, results };
    const evidenceDirectory = resolve(import.meta.dir, "evidence");
    await mkdir(evidenceDirectory, { recursive: true });
    const path = resolve(evidenceDirectory, `benchmark-${startedAt.replace(/[:.]/gu, "-")}.json`);
    await writeFile(path, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify({ evidence: path, failures, mismatches, sourceAndSchemaStable, phase4DurationCriteriaMet: evidence.phase4DurationCriteriaMet, fullPhase4Acceptance: false }));
    if (failures || mismatches || !sourceAndSchemaStable) throw new Error("BENCHMARK_GATE_FAILED");
    return evidence;
  } finally { await pool.end(); }
}

if (import.meta.main) await runBenchmark(process.argv.slice(2));
