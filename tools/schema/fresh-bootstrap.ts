import { randomUUID, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createPool, type Pool, type PoolConnection, type RowDataPacket } from "mysql2/promise";
import { createLocalConfig } from "../local/config";
import { assertLocalDatabase, loadVerifiedLocalPool, parseMigration, readLocalSchemaMigrations, runLocalSchemaMigrations } from "./runner";

const run = promisify(execFile), root = resolve(import.meta.dir, "../.."), schemas = "'sms_db','sms_purchase','sms_warehouse','sms_log','sms_client'";
const hash = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
function assert(condition: unknown, code: string): asserts condition { if (!condition) throw new Error(code); }

async function structure(pool: Pool) {
  const queries = {
    columns: `SELECT TABLE_SCHEMA,TABLE_NAME,COLUMN_NAME,ORDINAL_POSITION,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,COLLATION_NAME,GENERATION_EXPRESSION FROM information_schema.COLUMNS WHERE TABLE_SCHEMA IN (${schemas}) AND TABLE_NAME<>'sms_bootstrap_recovery_probe' ORDER BY TABLE_SCHEMA,TABLE_NAME,ORDINAL_POSITION`,
    indexes: `SELECT TABLE_SCHEMA,TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,SUB_PART,INDEX_TYPE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA IN (${schemas}) AND TABLE_NAME<>'sms_bootstrap_recovery_probe' ORDER BY TABLE_SCHEMA,TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX`,
    references: `SELECT CONSTRAINT_SCHEMA,TABLE_NAME,CONSTRAINT_NAME,COLUMN_NAME,ORDINAL_POSITION,REFERENCED_TABLE_SCHEMA,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA IN (${schemas}) AND TABLE_NAME<>'sms_bootstrap_recovery_probe' ORDER BY TABLE_SCHEMA,TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION`,
    checks: `SELECT c.CONSTRAINT_SCHEMA,t.TABLE_NAME,c.CONSTRAINT_NAME,c.CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS c JOIN information_schema.TABLE_CONSTRAINTS t ON t.CONSTRAINT_SCHEMA=c.CONSTRAINT_SCHEMA AND t.CONSTRAINT_NAME=c.CONSTRAINT_NAME WHERE c.CONSTRAINT_SCHEMA IN (${schemas}) ORDER BY c.CONSTRAINT_SCHEMA,t.TABLE_NAME,c.CONSTRAINT_NAME`,
  };
  return Object.fromEntries(await Promise.all(Object.entries(queries).map(async ([name, sql]) => [name, (await pool.query<RowDataPacket[]>(sql))[0]])));
}

export async function rehearseFreshBootstrap() {
  if (process.env.SMS_LOCAL_ACCEPTANCE !== "1") throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
  const startedAt = new Date().toISOString(), main = await loadVerifiedLocalPool(), config = createLocalConfig();
  const directory = await mkdtemp(resolve(tmpdir(), "smsystem-fresh-")), socket = resolve(directory, "socket"), name = `smsystem-fresh-${randomUUID()}`;
  let created = false, pool: Pool | undefined;
  const docker = async (args: string[]) => (await run("docker", args, { cwd: root, maxBuffer: 2 * 1024 * 1024 })).stdout.trim();
  try {
    await mkdir(socket, { mode: 0o777 }); await chmod(socket, 0o777);
    const envFile = resolve(directory, "mysql.env"); await writeFile(envFile, `MYSQL_ROOT_PASSWORD=${config.rootPassword}\n`, { mode: 0o600, flag: "wx" });
    const schemaFile = resolve(root, "tools/local/schema.sql");
    await docker(["run", "--detach", "--rm", "--name", name, "--network", "none", "--env-file", envFile, "--tmpfs", "/var/lib/mysql:rw,nosuid,size=1g", "--mount", `type=bind,src=${socket},dst=/run/sms`, "--mount", `type=bind,src=${schemaFile},dst=/docker-entrypoint-initdb.d/10-schema.sql,readonly`, "--pull=never", "mysql:8.0.45", "--skip-networking", "--socket=/run/sms/mysql.sock", "--innodb-buffer-pool-size=64M", "--innodb-redo-log-capacity=64M", "--performance-schema=OFF"]); created = true;
    const inspected = JSON.parse(await docker(["inspect", name]))[0];
    assert(inspected.Name === `/${name}` && inspected.HostConfig.NetworkMode === "none" && !inspected.HostConfig.Privileged && Object.keys(inspected.HostConfig.PortBindings ?? {}).length === 0 &&
      inspected.HostConfig.Tmpfs?.["/var/lib/mysql"] === "rw,nosuid,size=1g" && !inspected.Mounts.some((mount: { Type: string; Destination: string }) => mount.Destination === "/var/lib/mysql" && mount.Type !== "tmpfs") &&
      inspected.Mounts.some((mount: { Type: string; Destination: string; Source: string }) => mount.Type === "bind" && mount.Source === socket && mount.Destination === "/run/sms") &&
      inspected.Mounts.some((mount: { Source: string; RW: boolean }) => mount.Source === schemaFile && !mount.RW), "FRESH_TARGET_NOT_ISOLATED");
    pool = createPool({ socketPath: resolve(socket, "mysql.sock"), user: "root", password: config.rootPassword, database: "sms_db", connectionLimit: 2, supportBigNumbers: true, bigNumberStrings: true, timezone: "Z" });
    let ready = false;
    for (let attempt = 0; attempt < 180; attempt++) {
      try {
        if (await docker(["exec", name, "cat", "/proc/1/comm"]) !== "mysqld") throw new Error("FRESH_INITIALIZATION_IN_PROGRESS");
        const identity = await assertLocalDatabase(pool, config, { allowUnbound: true });
        assert(identity.serverUuid !== main.identity.serverUuid, "FRESH_MAIN_DATABASE_FORBIDDEN"); config.serverUuid = identity.serverUuid; ready = true; break;
      } catch { await new Promise(resolve => setTimeout(resolve, 1_000)); }
    }
    assert(ready, "FRESH_BOOTSTRAP_TIMEOUT");
    const migrations = await readLocalSchemaMigrations(), applied = await runLocalSchemaMigrations(pool, config, migrations);
    const replay = await runLocalSchemaMigrations(pool, config, migrations); assert(replay.length === 0, "FRESH_REPLAY_CHANGED");
    const [counts] = await pool.query<RowDataPacket[]>(`SELECT (SELECT COUNT(*) FROM sms_db.sm_employee) employees,(SELECT COUNT(*) FROM sms_purchase.pur_pr_header) requests,(SELECT COUNT(*) FROM sms_warehouse.wh_inventory_movements) movements,(SELECT COUNT(*) FROM sms_db.sm_approval_results) approvals`);
    assert(Object.values(counts[0]!).every(value => Number(value) === 0), "FRESH_OPERATIONAL_DATA_PRESENT");
    const [numbers] = await pool.query<RowDataPacket[]>("SELECT CAST('999999999999.123456' AS DECIMAL(18,6)) quantity,CAST('9999999999999.123456' AS DECIMAL(19,6)) price,CAST('9007199254740993' AS UNSIGNED) identifier");
    assert(numbers[0]!.quantity === "999999999999.123456" && numbers[0]!.price === "9999999999999.123456" && numbers[0]!.identifier === "9007199254740993", "FRESH_NUMERIC_PRECISION_LOST");
    const mainStructure = await structure(main.pool), freshStructure = await structure(pool);
    const drift = Object.fromEntries(Object.keys(mainStructure).map(key => [key, { main: hash(mainStructure[key]), fresh: hash(freshStructure[key]), equal: hash(mainStructure[key]) === hash(freshStructure[key]) }]));
    const journals = async (db: Pool) => (await db.query<RowDataPacket[]>("SELECT version,checksum,status,next_statement FROM sms_local_setup.schema_migrations ORDER BY version"))[0];
    const mainJournal = await journals(main.pool), freshJournal = await journals(pool);
    assert(freshJournal.length === migrations.length && freshJournal.every(row => row.status === "APPLIED" && migrations.find(migration => migration.id === row.version)?.checksum === row.checksum), "FRESH_JOURNAL_DRIFT");
    assert(mainJournal.every(row => row.status === "APPLIED" && migrations.find(migration => migration.id === row.version)?.checksum === row.checksum), "MAIN_JOURNAL_DRIFT");
    const probe = parseMigration("20261127_999_recovery_probe.sql", "-- precondition: SELECT COUNT(*)=0 AS ok FROM information_schema.tables WHERE table_schema='sms_db' AND table_name='sms_bootstrap_recovery_probe'\n-- postcondition: SELECT COUNT(*)=1 AS ok FROM information_schema.tables WHERE table_schema='sms_db' AND table_name='sms_bootstrap_recovery_probe'\nCREATE TABLE sms_db.sms_bootstrap_recovery_probe(id INT PRIMARY KEY);\n");
    let intercepted = false, primary: unknown;
    const interrupted = new Error("SYNTHETIC_JOURNAL_CONNECTION_LOST");
    const interruptedPool = { async getConnection() {
      const connection = await pool!.getConnection();
      return new Proxy(connection, { get(target, property) {
        if (property === "execute") return async (sql: string, ...args: unknown[]) => {
          if (!intercepted && sql.startsWith("UPDATE sms_local_setup.schema_migrations SET next_statement")) { intercepted = true; target.destroy(); throw interrupted; }
          return (target.execute as Function).call(target, sql, ...args);
        };
        const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
      } }) as PoolConnection;
    } } as Pool;
    try { await runLocalSchemaMigrations(interruptedPool, config, [probe]); } catch (error) { primary = error; }
    assert(primary === interrupted, "FRESH_PRIMARY_ERROR_MASKED");
    let requiresRecovery = false; try { await runLocalSchemaMigrations(pool, config, [probe]); } catch (error) { requiresRecovery = error instanceof Error && error.message === "LOCAL_SCHEMA_RECOVERY_REQUIRED"; }
    assert(requiresRecovery, "FRESH_INTERRUPTED_JOURNAL_NOT_GUARDED");
    const recovered = await runLocalSchemaMigrations(pool, config, [probe], true), recoveryReplay = await runLocalSchemaMigrations(pool, config, [probe]);
    assert(recovered.length === 1 && recoveryReplay.length === 0, "FRESH_RECOVERY_REPLAY_CHANGED");
    const evidence = { startedAt, completedAt: new Date().toISOString(), purpose: "Fresh structure plus versioned migrations and actual disconnected-journal recovery", status: "PASS", source: "tools/local/schema.sql + versioned local migrations; no operational dump", sourceSchemaSha256: hash(await readFile(schemaFile, "utf8")), sourceServerUuid: main.identity.serverUuid, freshServerUuid: config.serverUuid, network: "none", hostPorts: [], transport: "private Unix socket", applied, replay, initialOperationalCounts: counts[0], numericRoundTrip: numbers[0], migrationJournal: freshJournal, mainMigrationJournal: mainJournal, structureComparison: drift, actualRecovery: { primaryErrorPreserved: primary === interrupted, explicitRecoveryRequired: requiresRecovery, recovered, replay: recoveryReplay }, limitations: ["No production environment or data was accessed", "Fresh DDL probe is confined to disposable target; target is removed after run", "Schema differences are reported and must be reviewed; identical schema does not prove feature completeness"] };
    const output = resolve(root, `tools/acceptance/evidence/fresh-bootstrap-${startedAt.replace(/[:.]/gu, "-")}.json`); await writeFile(output, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" });
    console.log(JSON.stringify({ evidence: output, status: evidence.status, applied: applied.length, replay: replay.length, schemaEqual: Object.values(drift).every(row => row.equal), recoveryPrimaryErrorPreserved: true, freshServerUuid: config.serverUuid }));
    return evidence;
  } finally { if (pool) await pool.end(); await main.pool.end(); if (created) await docker(["stop", "--time", "10", name]); }
}

if ((import.meta as ImportMeta & { main?: boolean }).main) await rehearseFreshBootstrap();
