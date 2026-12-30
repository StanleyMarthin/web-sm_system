import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createPool, type Pool, type PoolConnection, type RowDataPacket } from "mysql2/promise";
import { assertLocalConfig, type LocalConfig } from "../local/config";

const root = resolve(import.meta.dir, "../..");
const lockName = "smsystem-local:schema:v1";
export const localRedisMarker = "smsystem:local:installation";

export interface LocalDatabaseIdentity {
  serverUuid: string;
  version: string;
}

export async function readLocalConfig(projectRoot = root): Promise<LocalConfig> {
  const config: unknown = JSON.parse(await readFile(resolve(projectRoot, ".dev/local/config.json"), "utf8"));
  assertLocalConfig(config);
  return config;
}

export async function assertLocalDatabase(
  connection: Pick<PoolConnection, "query">,
  config: LocalConfig,
  options: { allowUnbound?: boolean } = {},
): Promise<LocalDatabaseIdentity> {
  assertLocalConfig(config);
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT @@server_uuid AS serverUuid, @@version AS version,
    i.schema_version AS schemaVersion, i.project_name AS projectName, i.environment,
    i.server_uuid AS markerUuid FROM sms_local_setup.installation i WHERE i.id=1`);
  const row = rows[0];
  if (!row || row.projectName !== "smsystem-local" || row.environment !== "development" || row.schemaVersion !== 1 ||
      !/^8\.0\.45(?:-|$)/u.test(String(row.version)) || row.serverUuid !== row.markerUuid ||
      !/^[a-f0-9-]{36}$/u.test(String(row.serverUuid)) ||
      (!config.serverUuid && !options.allowUnbound) || (config.serverUuid && config.serverUuid !== row.serverUuid)) {
    throw new Error("LOCAL_DATABASE_IDENTITY_MISMATCH");
  }
  return { serverUuid: String(row.serverUuid), version: String(row.version) };
}

export async function assertLocalRedis(redis: { get(key: string): Promise<string | null> }, config: LocalConfig): Promise<void> {
  assertLocalConfig(config);
  let marker: { project?: unknown; serverUuid?: unknown };
  try { marker = JSON.parse(await redis.get(localRedisMarker) ?? "null"); }
  catch { throw new Error("LOCAL_REDIS_IDENTITY_MISMATCH"); }
  if (!config.serverUuid || !marker || marker.project !== config.project || marker.serverUuid !== config.serverUuid) {
    throw new Error("LOCAL_REDIS_IDENTITY_MISMATCH");
  }
}

export async function loadVerifiedLocalPool(projectRoot = root): Promise<{ pool: Pool; config: LocalConfig; identity: LocalDatabaseIdentity }> {
  const config = await readLocalConfig(projectRoot);
  const pool = createPool({ host: "127.0.0.1", port: config.mysqlPort, user: "root", password: config.rootPassword,
    database: "sms_db", connectionLimit: 8, supportBigNumbers: true, bigNumberStrings: true, timezone: "Z" });
  try {
    const connection = await pool.getConnection();
    try {
      const identity = await assertLocalDatabase(connection, config);
      return { pool, config, identity };
    } finally { connection.release(); }
  } catch (error) {
    await pool.end();
    throw error;
  }
}

export interface SchemaStep { sql: string; precondition: string; postcondition: string }
export interface SchemaMigration { id: string; checksum: string; steps: SchemaStep[] }

function assertSingleStatement(sql: string): void {
  let quote = "";
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]!;
    if (quote) {
      if (char === "\\") { index += 1; continue; }
      if (char === quote) {
        if (sql[index + 1] === quote) index += 1;
        else quote = "";
      }
    } else if (["'", '"', "`"].includes(char)) quote = char;
    else if (char === ";" || char === "#" || sql.slice(index, index + 2) === "/*" || sql.slice(index, index + 2) === "--") throw new Error("UNSAFE_LOCAL_SCHEMA_STATEMENT");
  }
  if (quote) throw new Error("UNSAFE_LOCAL_SCHEMA_STATEMENT");
}

function assertReadCondition(sql: string): void {
  assertSingleStatement(sql);
  if (!/^SELECT\s/iu.test(sql) || /\b(INTO|OUTFILE|DUMPFILE|SLEEP|BENCHMARK|LOAD_FILE|GET_LOCK|RELEASE_LOCK|FOR\s+UPDATE)\b/iu.test(sql)) throw new Error("UNSAFE_LOCAL_SCHEMA_CONDITION");
  for (const schema of sql.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\./gu)) {
    if (schema[1] !== "information_schema") throw new Error("UNSAFE_LOCAL_SCHEMA_CONDITION");
  }
}

export function parseMigration(id: string, source: string): SchemaMigration {
  if (!/^20261127_\d{3}_[a-z0-9_]+\.sql$/u.test(id)) throw new Error("INVALID_LOCAL_SCHEMA_VERSION");
  const steps = source.split(/^-- statement-breakpoint\s*$/mu).map((part): SchemaStep => {
    const pre = /^-- precondition: (SELECT .+)$/mu.exec(part)?.[1];
    const post = /^-- postcondition: (SELECT .+)$/mu.exec(part)?.[1];
    const sql = part.replace(/^--[^\n]*(?:\n|$)/gmu, "").trim().replace(/;\s*$/u, "");
    const restrictForeignKeyReplacement=/^ALTER TABLE sms_(?:db|warehouse|purchase|log|client)\.\w+\s+DROP FOREIGN KEY (\w+),\s*ADD CONSTRAINT \1_restrict FOREIGN KEY \(\w+\) REFERENCES sms_(?:db|warehouse|purchase|log|client)\.\w+\(\w+\) ON DELETE RESTRICT ON UPDATE RESTRICT$/iu.test(sql);
    const approvalSubjectExpansion=sql.replace(/\s+/gu,"").toUpperCase()==="ALTERTABLESMS_DB.SM_APPROVAL_RESULTSDROPCHECKSM_APPROVAL_RESULTS_CHK_1,ADDCONSTRAINTSM_APPROVAL_RESULTS_SUBJECTCHECK((WO_IDISNOTNULL)+(PR_IDISNOTNULL)+(WOV_IDISNOTNULL)+(REQUEST_IDISNOTNULL)+(PO_REVISION_IDISNOTNULL)+(WOV_ASSIGNMENT_IDISNOTNULL)+(ADJUSTMENT_IDISNOTNULL)+(PART_REPLACEMENT_IDISNOTNULL)=1)";
    if (!pre || !post || !/^(CREATE TABLE|ALTER TABLE|CREATE INDEX|CREATE UNIQUE INDEX)\b/iu.test(sql) ||
        /\b(TRUNCATE|FOREIGN_KEY_CHECKS|DEFINER|DELIMITER)\b/iu.test(sql)||/\bDROP\b/iu.test(sql)&&!restrictForeignKeyReplacement&&!approvalSubjectExpansion) throw new Error("UNSAFE_LOCAL_SCHEMA_STATEMENT");
    assertSingleStatement(sql);
    if (!/^(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX\s+`?[a-zA-Z0-9_]+`?\s+ON)\s+`?sms_(?:db|warehouse|purchase|log|client)`?\.`?[a-zA-Z0-9_]+`?\b/iu.test(sql) ||
        /\b(RENAME|AS\s+SELECT|LIKE\s+|DATA\s+DIRECTORY|INDEX\s+DIRECTORY)\b/iu.test(sql)) throw new Error("UNSAFE_LOCAL_SCHEMA_TARGET");
    assertReadCondition(pre);
    assertReadCondition(post);
    return { sql, precondition: pre, postcondition: post };
  });
  if (!steps.length) throw new Error("EMPTY_LOCAL_SCHEMA_MIGRATION");
  return { id, checksum: createHash("sha256").update(source).digest("hex"), steps };
}

async function passes(connection: PoolConnection, sql: string): Promise<boolean> {
  const [rows] = await connection.query<RowDataPacket[]>(sql);
  return rows.length === 1 && Number(rows[0]!.ok) === 1;
}

export async function runLocalSchemaMigrations(pool: Pool, config: LocalConfig, migrations: SchemaMigration[], recover = false): Promise<string[]> {
  const connection = await pool.getConnection();
  let locked = false;
  let failed = false;
  const applied: string[] = [];
  try {
    const identity = await assertLocalDatabase(connection, config);
    const [locks] = await connection.query<RowDataPacket[]>("SELECT GET_LOCK(?, 10) AS acquired", [lockName]);
    if (Number(locks[0]?.acquired) !== 1) throw new Error("LOCAL_SCHEMA_LOCK_UNAVAILABLE");
    locked = true;
    await connection.query("SET SESSION time_zone='+00:00'");
    await connection.query(`CREATE TABLE IF NOT EXISTS sms_local_setup.schema_migrations (
      version VARCHAR(120) PRIMARY KEY, checksum CHAR(64) NOT NULL, server_uuid VARCHAR(36) NOT NULL,
      status VARCHAR(12) NOT NULL, next_statement INT UNSIGNED NOT NULL DEFAULT 0,
      started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), completed_at DATETIME(3) NULL,
      last_error VARCHAR(100) NULL)`);
    for (const migration of migrations) {
      const [journal] = await connection.query<RowDataPacket[]>("SELECT * FROM sms_local_setup.schema_migrations WHERE version=?", [migration.id]);
      const previous = journal[0];
      if (previous && (previous.checksum !== migration.checksum || previous.server_uuid !== identity.serverUuid)) throw new Error("LOCAL_SCHEMA_CHECKSUM_OR_IDENTITY_DRIFT");
      if (previous?.status === "APPLIED") {
        for (const step of migration.steps) {
          if (!await passes(connection, step.postcondition)) throw new Error("LOCAL_SCHEMA_POSTCONDITION_DRIFT");
        }
        continue;
      }
      if (previous && !recover) throw new Error("LOCAL_SCHEMA_RECOVERY_REQUIRED");
      const next = Number(previous?.next_statement ?? 0);
      if (next > migration.steps.length) throw new Error("LOCAL_SCHEMA_JOURNAL_CORRUPT");
      await connection.execute(`INSERT INTO sms_local_setup.schema_migrations (version,checksum,server_uuid,status)
        VALUES (?,?,?,'PENDING') ON DUPLICATE KEY UPDATE status='PENDING',last_error=NULL`, [migration.id, migration.checksum, identity.serverUuid]);
      try {
        for (let index = next; index < migration.steps.length; index += 1) {
          const step = migration.steps[index]!;
          const recovered = recover && previous && await passes(connection, step.postcondition);
          if (!recovered) {
            if (!await passes(connection, step.precondition)) throw new Error(`LOCAL_SCHEMA_PRECONDITION_${index}`);
            await connection.query(step.sql);
            if (!await passes(connection, step.postcondition)) throw new Error(`LOCAL_SCHEMA_POSTCONDITION_${index}`);
          }
          await connection.execute("UPDATE sms_local_setup.schema_migrations SET next_statement=? WHERE version=?", [index + 1, migration.id]);
        }
        await connection.execute("UPDATE sms_local_setup.schema_migrations SET status='APPLIED',completed_at=UTC_TIMESTAMP(3),last_error=NULL WHERE version=?", [migration.id]);
        applied.push(migration.id);
      } catch (error) {
        const code = error instanceof Error ? error.message.match(/^[A-Z0-9_]+$/u)?.[0] : undefined;
        try { await connection.execute("UPDATE sms_local_setup.schema_migrations SET status='FAILED',last_error=? WHERE version=?", [code ?? "SCHEMA_STATEMENT_FAILED", migration.id]); }
        catch { /* A lost connection leaves PENDING for explicit recovery; keep the original failure. */ }
        throw error;
      }
    }
    return applied;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      if (locked) {
        const [rows] = await connection.query<RowDataPacket[]>("SELECT RELEASE_LOCK(?) AS released", [lockName]);
        if (Number(rows[0]?.released) !== 1) throw new Error("LOCAL_SCHEMA_LOCK_RELEASE_FAILED");
      }
    } catch (error) { if (!failed) { failed = true; throw error; } }
    finally { try { connection.release(); } catch (error) { if (!failed) throw error; } }
  }
}

export async function readLocalSchemaMigrations(projectRoot = root): Promise<SchemaMigration[]> {
  const directory = resolve(projectRoot, "apps/api/db/migrations");
  const names = (await readdir(directory)).filter(name => /^20261127_\d{3}_[a-z0-9_]+\.sql$/u.test(name)).sort();
  return Promise.all(names.map(async name => parseMigration(name, await readFile(resolve(directory, name), "utf8"))));
}

if ((import.meta as ImportMeta & { main?: boolean }).main) {
  const recover = process.argv.slice(2).includes("--recover");
  if (process.argv.slice(2).some(arg => arg !== "--recover")) throw new Error("Only --recover is supported; target is always isolated local.");
  const { pool, config } = await loadVerifiedLocalPool();
  try { console.log(JSON.stringify({ applied: await runLocalSchemaMigrations(pool, config, await readLocalSchemaMigrations(), recover) })); }
  finally { await pool.end(); }
}
