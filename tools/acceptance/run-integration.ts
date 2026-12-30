import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { captureAcceptanceIdentity } from "./evidence";
import { loadVerifiedLocalPool } from "../schema/runner";

export async function runIntegrationAcceptance() {
  if (process.env.SMS_LOCAL_ACCEPTANCE !== "1") throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
  const began = performance.now();
  const startedAt = new Date().toISOString();
  const { pool, identity } = await loadVerifiedLocalPool();
  try {
    const before = await captureAcceptanceIdentity(pool, identity.serverUuid);
    const command = ["bun", "--no-env-file", "test", "--isolate", "--timeout", "45000", "apps/api/tests/integration/warehouse-purchase.acceptance.test.ts",
      "apps/api/tests/integration/wo-finalization.acceptance.test.ts","apps/api/tests/integration/operational-policy.acceptance.test.ts",
      "apps/api/tests/integration/existing-consumers.acceptance.test.ts",
      "apps/api/tests/integration/bubut-material-compatibility.acceptance.test.ts",
      "apps/api/tests/integration/customer-identity.acceptance.test.ts",
      "apps/api/tests/integration/incident-occurrence.acceptance.test.ts",
      "apps/api/tests/integration/movement-operation.acceptance.test.ts",
      "apps/api/tests/integration/required-dictionary.acceptance.test.ts",
      "apps/api/tests/integration/approval-notes.acceptance.test.ts",
      "apps/api/tests/integration/pr-lineage.acceptance.test.ts",
      "apps/api/tests/integration/inventory-provenance.acceptance.test.ts",
    "apps/api/tests/integration/schema-boolean.acceptance.test.ts",
      "apps/api/tests/integration/inventory-control.acceptance.test.ts",
      "apps/api/tests/integration/inventory-required-guards.acceptance.test.ts",
      "apps/api/tests/integration/replenishment-warehouse.acceptance.test.ts",
      "apps/api/tests/integration/inventory-count-presence.acceptance.test.ts",
      "apps/api/tests/integration/warehouse-document-reference.acceptance.test.ts",
      "apps/api/tests/integration/inventory-party.acceptance.test.ts",
      "apps/api/tests/integration/inventory-read.acceptance.test.ts",
      "apps/api/tests/integration/inventory-substitution.acceptance.test.ts",
      "apps/api/tests/integration/material-flow.acceptance.test.ts",
      "apps/api/tests/integration/item-lifecycle.acceptance.test.ts",
      "apps/api/tests/integration/additional-part-master.acceptance.test.ts",
      "apps/api/tests/integration/assembly-flow.acceptance.test.ts",
      "apps/api/tests/integration/inventory-reports.acceptance.test.ts",
      "apps/api/tests/integration/purchase-reports.acceptance.test.ts",
      "apps/api/tests/integration/purchase-reference.acceptance.test.ts",
      "apps/api/tests/integration/purchase-physical.acceptance.test.ts",
      "apps/api/tests/integration/purchase-processing.acceptance.test.ts",
      "apps/api/tests/integration/purchase-detail.acceptance.test.ts",
      "apps/api/tests/integration/purchase-qc-correction.acceptance.test.ts",
      "apps/api/tests/integration/purchase-native-qc.acceptance.test.ts",
      "apps/api/tests/integration/wov-media.acceptance.test.ts",
      "apps/api/tests/integration/wov-item-lineage.acceptance.test.ts",
      "apps/api/tests/integration/wov-uom.acceptance.test.ts",
      "apps/api/tests/integration/db-numeric-compatibility.acceptance.test.ts",
      "apps/api/tests/integration/warehouse-lifecycle.acceptance.test.ts",
      "apps/api/tests/integration/inventory-catalog.acceptance.test.ts",
      "apps/api/tests/integration/base-uom-integrity.acceptance.test.ts",
      "apps/api/tests/integration/warehouse-membership.acceptance.test.ts",
      "apps/api/tests/integration/part-allocation.acceptance.test.ts",
      "apps/api/tests/integration/part-replacement.acceptance.test.ts",
      "apps/api/tests/integration/reservation-expiry.acceptance.test.ts",
      "apps/api/tests/integration/audit-actor-width.acceptance.test.ts",
      "apps/api/tests/integration/request-cancellation.acceptance.test.ts",
      "apps/api/tests/integration/wov-logistics.acceptance.test.ts",
      "tools/acceptance/http-authorization.test.ts",
      "tools/acceptance/native-auth-http.acceptance.test.ts",
      "apps/api/tests/unit/services/purchase/purchase-real-flow.spec.ts"];
    const result = await new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; output: string }>((fulfill, reject) => {
      const child = spawn(command[0]!, command.slice(1), { cwd: resolve(import.meta.dir, "../.."),
        env: { ...process.env, SMS_LOCAL_ACCEPTANCE: "1", NODE_ENV: "development" }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      child.stdout.on("data", (data: Buffer) => { output += data.toString(); process.stdout.write(data); });
      child.stderr.on("data", (data: Buffer) => { output += data.toString(); process.stderr.write(data); });
      child.once("error", reject);
      child.once("exit", (exitCode, signal) => fulfill({ exitCode, signal, output }));
    });
    const after = await captureAcceptanceIdentity(pool, identity.serverUuid);
    const sourceAndSchemaStable = JSON.stringify(before.sourceHashes) === JSON.stringify(after.sourceHashes) && before.schemaHash === after.schemaHash;
    const evidence = { command, startedAt, completedAt: new Date().toISOString(), durationMs: performance.now() - began,
      exitCode: result.exitCode, signal: result.signal, sourceAndSchemaStable, before, after,
      pass: Number(/(?:^|\n)\s*(\d+) pass\b/u.exec(result.output)?.[1] ?? 0),
      fail: Number(/(?:^|\n)\s*(\d+) fail\b/u.exec(result.output)?.[1] ?? 0),
      skip: Number(/(?:^|\n)\s*(\d+) skip\b/u.exec(result.output)?.[1] ?? 0),
      output: result.output };
    const directory = resolve(import.meta.dir, "evidence");
    await mkdir(directory, { recursive: true });
    const path = resolve(directory, `integration-${startedAt.replace(/[:.]/gu, "-")}.json`);
    await writeFile(path, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify({ evidence: path, pass: evidence.pass, fail: evidence.fail, skip: evidence.skip, sourceAndSchemaStable }));
    if (result.exitCode !== 0 || !sourceAndSchemaStable || evidence.pass === 0 || evidence.skip !== 0) throw new Error("INTEGRATION_ACCEPTANCE_GATE_FAILED");
    return evidence;
  } finally { await pool.end(); }
}

if (import.meta.main) await runIntegrationAcceptance();
