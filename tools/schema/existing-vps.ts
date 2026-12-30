import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createConnection, type Connection } from "mysql2/promise";
import { parseMigration } from "./runner";

export const originalUuid = "2db4856e-3269-11f1-9252-eaad70158eb2";
type Step = { version: string; index: number; checksum: string; sql: string; precondition: string; postcondition: string; adoptTable?: string; existingIntColumn?: { table: string; column: string; adoptOnly: boolean }; adaptation?: string };
type Plan = { targetUuid: string; backupSha256: string; steps: Step[]; originalDdl: Record<string, string>; columns: Record<string, string[]> };
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const quoted = (value: string) => {
  if (!/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)?$/u.test(value)) throw Error("INVALID_SCHEMA_IDENTIFIER");
  return value.split(".").map(part => `\`${part}\``).join(".");
};

export function prerequisite(schema: string, table: "wh_stock_adjustments" | "wh_stock_opname"): Step {
  const start = schema.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\` (`);
  if (start < 0) throw Error("EXISTING_COMPATIBILITY_DDL_MISSING");
  const source = schema.slice(start, schema.indexOf(";", start) + 1);
  const sql = source.replace(`CREATE TABLE IF NOT EXISTS \`${table}\``, `CREATE TABLE sms_warehouse.${table}`).replace(/;$/u, "");
  if (!sql.endsWith("ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci") || sql.includes(";") || /\b(INSERT|DELETE|DROP|TRUNCATE)\b|\bUPDATE\b(?!\s+CURRENT_TIMESTAMP)/iu.test(sql)) throw Error("UNSAFE_COMPATIBILITY_DDL");
  return { version: `existing_prerequisite_${table}`, index: 0, checksum: digest(source), sql,
    precondition: `SELECT COUNT(*)=0 AS ok FROM information_schema.tables WHERE table_schema='sms_warehouse' AND table_name='${table}'`,
    postcondition: `SELECT COUNT(*)=1 AS ok FROM information_schema.tables WHERE table_schema='sms_warehouse' AND table_name='${table}'` };
}

export async function buildPlan(root: string, beforePath: string, backupSha256: string): Promise<Plan> {
  if (!/^[a-f0-9]{64}$/u.test(backupSha256)) throw Error("BACKUP_CHECKSUM_REQUIRED");
  const before = JSON.parse(await readFile(beforePath, "utf8"));
  if (before.identity.serverUuid !== originalUuid) throw Error("ORIGINAL_SNAPSHOT_IDENTITY_MISMATCH");
  const schema = await readFile(resolve(root, "tools/local/schema.sql"), "utf8");
  const steps = (["wh_stock_adjustments", "wh_stock_opname"] as const)
    .filter(table => !before.ddl[`sms_warehouse.${table}`]).map(table => prerequisite(schema, table));
  for (const table of ["wh_stock_card", "wh_transactions"]) {
    const definition = /CREATE TABLE IF NOT EXISTS `([^`]+)` \([\s\S]+?;\n/gu;
    const source = [...schema.matchAll(definition)].find(match => match[1] === table)?.[0];
    if (!source) throw Error("WAREHOUSE_BASE_DEFINITION_MISSING");
    for (const match of source.matchAll(/^  `(\w+)` ([^\n]+),$/gmu)) {
      const column = match[1]!;
      if (before.columns.some((c: any) => c.TABLE_SCHEMA === "sms_warehouse" && c.TABLE_NAME === table && c.COLUMN_NAME === column)) continue;
      if (String(before.counts[`sms_warehouse.${table}`]) !== "0") throw Error("NONEMPTY_LEGACY_REQUEST_REQUIRES_DATA_MAPPING");
      steps.push({ version: `existing_base_${table}_${column}`, index: 0, checksum: digest(source),
        sql: `ALTER TABLE sms_warehouse.${table} ADD COLUMN ${quoted(column)} ${match[2]}`,
        precondition: `SELECT (SELECT COUNT(*)=0 FROM sms_warehouse.${table}) AND (SELECT COUNT(*)=0 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='sms_warehouse' AND TABLE_NAME='${table}' AND COLUMN_NAME='${column}') AS ok`,
        postcondition: `SELECT COUNT(*)=1 AS ok FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='sms_warehouse' AND TABLE_NAME='${table}' AND COLUMN_NAME='${column}'`,
        adaptation: "Add a required existing application compatibility column only while the legacy transaction table is empty; no data backfill." });
    }
  }
  const directory = resolve(root, "apps/api/db/migrations");
  const names = (await readdir(directory)).filter(name => /^20261127_\d{3}_[a-z0-9_]+\.sql$/u.test(name)).sort();
  if (names.length !== 43) throw Error("EXACT_TESTED_43_MIGRATIONS_REQUIRED");
  for (const name of names) {
    const migration = parseMigration(name, await readFile(resolve(directory, name), "utf8"));
    migration.steps.forEach((step, index) => {
      const table = /^CREATE TABLE (sms_\w+\.\w+)/u.exec(step.sql)?.[1];
      if (table && before.ddl[table] && !["sms_client.sm_portal_accounts", "sms_client.sm_portal_account_cars"].includes(table)) throw Error("UNREVIEWED_PREEXISTING_CREATE");
      const planned: Step = { ...step, version: name, index, checksum: migration.checksum, ...(table && before.ddl[table] ? { adoptTable: table } : {}) };
      if (/^20261127_(026|028)_/u.test(name) && /\bMODIFY COLUMN\b/u.test(step.sql) && step.precondition.includes(" AND COLUMN_COMMENT=''")) {
        planned.precondition = step.precondition.replace(" AND COLUMN_COMMENT=''", "");
        planned.adaptation = "Accept existing legacy column comments; retain all type/default/nullability/collation checks before the tested width change.";
      }
      for (const [target, column] of [["sms_purchase.pur_pr_header", "master_panel_id"], ["sms_db.master_panels", "parent_id"]] as const) {
        if (!step.sql.startsWith(`ALTER TABLE ${target} ADD COLUMN ${column} INT NULL`)) continue;
        const existing = before.columns.find((c: any) => `${c.TABLE_SCHEMA}.${c.TABLE_NAME}` === target && c.COLUMN_NAME === column);
        if (!existing) continue;
        if (existing.COLUMN_TYPE !== "int" || existing.IS_NULLABLE !== "YES" || existing.COLUMN_DEFAULT !== null) throw Error("EXISTING_PARENT_COLUMN_INCOMPATIBLE");
        const adoptOnly = step.sql === `ALTER TABLE ${target} ADD COLUMN ${column} INT NULL`;
        planned.existingIntColumn = { table: target, column, adoptOnly };
        if (!adoptOnly) {
          planned.sql = step.sql.replace(`ADD COLUMN ${column} INT NULL, `, "");
          planned.precondition = step.postcondition.replace("COUNT(*)=1", "COUNT(*)=0");
          planned.adaptation = "Retain the verified existing nullable INT parent column; add only the missing FK.";
        }
      }
      steps.push(planned);
    });
  }
  const columns: Record<string, string[]> = {};
  for (const column of before.columns) (columns[`${column.TABLE_SCHEMA}.${column.TABLE_NAME}`] ??= []).push(column.COLUMN_NAME);
  return { targetUuid: originalUuid, backupSha256, steps, originalDdl: before.ddl, columns };
}

async function condition(connection: Connection, sql: string): Promise<boolean> {
  const [rows]: any = await connection.query(sql);
  return rows.length === 1 && Number(rows[0].ok) === 1;
}

async function legacyData(connection: Connection, columns: Plan["columns"]) {
  const result: Record<string, unknown> = {};
  for (const [table, names] of Object.entries(columns)) {
    const row = `CAST(JSON_ARRAY(${names.map(quoted).join(",")}) AS CHAR)`;
    const [values]: any = await connection.query(`SELECT COUNT(*) n, COALESCE(SUM(CRC32(${row})),0) sum_crc, BIT_XOR(CRC32(${row})) xor_crc FROM ${quoted(table)}`);
    result[table] = Object.fromEntries(Object.entries(values[0]).map(([key, value]) => [key, String(value)]));
  }
  return result;
}

export async function executePlan(plan: Plan, checksum: string, mode: "rehearsal" | "original", expectedUuid: string, evidencePath: string) {
  if (plan.targetUuid !== originalUuid || !/^[a-f0-9-]{36}$/u.test(expectedUuid) || (mode === "original") !== (expectedUuid === originalUuid)) throw Error("EXPLICIT_TARGET_IDENTITY_REQUIRED");
  if (mode === "original") {
    const evidence = JSON.parse(await readFile(resolve(evidencePath, "../rehearsal-result.json"), "utf8"));
    if (evidence.status !== "PASS" || evidence.planChecksum !== checksum || evidence.backupSha256 !== plan.backupSha256 || evidence.serverUuid === originalUuid) throw Error("MATCHING_RESTORE_AND_MIGRATION_REHEARSAL_REQUIRED");
    const backup = await readFile(resolve(evidencePath, "../original-before.sql.gz"));
    if (digest(backup) !== plan.backupSha256) throw Error("ORIGINAL_BACKUP_CHECKSUM_MISMATCH");
  }
  const connection = await createConnection({ host: process.env.DB_HOST || "127.0.0.1", port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || "root", password: process.env.DB_PASS ?? process.env.MYSQL_ROOT_PASSWORD,
    database: "sms_db", supportBigNumbers: true, bigNumberStrings: true, timezone: "Z", connectTimeout: 10000, multipleStatements: false });
  let locked = false;
  const result: any = { startedAt: new Date().toISOString(), mode, planChecksum: checksum, backupSha256: plan.backupSha256, status: "RUNNING", applied: [], adopted: [], replayed: [] };
  try {
    const [identity]: any = await connection.query("SELECT @@server_uuid serverUuid, @@version version");
    if (identity[0].serverUuid !== expectedUuid || !/^8\.0\.45(?:-|$)/u.test(identity[0].version)) throw Error("MYSQL_IDENTITY_OR_VERSION_MISMATCH");
    result.serverUuid = identity[0].serverUuid;
    const [lock]: any = await connection.query("SELECT GET_LOCK('smsystem:existing-schema:v1',10) acquired");
    if (Number(lock[0].acquired) !== 1) throw Error("SCHEMA_LOCK_UNAVAILABLE");
    locked = true;
    await connection.query("SET SESSION lock_wait_timeout=5");
    await connection.query("SET SESSION innodb_lock_wait_timeout=10");
    await connection.query("SET SESSION sql_mode='STRICT_ALL_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'");
    if (mode === "original") {
      const [journals]: any = await connection.query("SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA='sms_db' AND TABLE_NAME='sm_schema_migration_steps'");
      if (Number(journals[0].n) === 0) {
        for (const [table, expected] of Object.entries(plan.originalDdl)) {
          const [actual]: any = await connection.query(`SHOW CREATE TABLE ${quoted(table)}`);
          if (actual[0]["Create Table"] !== expected) throw Error("ORIGINAL_DDL_CHANGED_SINCE_REHEARSAL");
        }
      }
    }
    result.before = await legacyData(connection, plan.columns);
    await connection.query(`CREATE TABLE IF NOT EXISTS sms_db.sm_schema_migration_steps (
      version VARCHAR(120) NOT NULL, step_number INT NOT NULL, source_checksum CHAR(64) NOT NULL, sql_checksum CHAR(64) NOT NULL,
      server_uuid VARCHAR(36) NOT NULL, status VARCHAR(16) NOT NULL, started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      completed_at DATETIME(3) NULL, error_code VARCHAR(100) NULL, PRIMARY KEY(version,step_number)) ENGINE=InnoDB`);
    for (const step of plan.steps) {
      const key = `${step.version}:${step.index}`;
      const [journal]: any = await connection.execute("SELECT * FROM sms_db.sm_schema_migration_steps WHERE version=? AND step_number=?", [step.version, step.index]);
      const previous = journal[0];
      if (previous && (previous.source_checksum !== step.checksum || previous.sql_checksum !== digest(step.sql) || previous.server_uuid !== expectedUuid)) throw Error("MIGRATION_CHECKSUM_OR_IDENTITY_DRIFT");
      if (previous && ["APPLIED", "ADOPTED"].includes(previous.status)) {
        if (!await condition(connection, step.postcondition)) throw Error("APPLIED_SCHEMA_DRIFT");
        result.replayed.push(key); continue;
      }
      if (previous) throw Error("FAILED_STEP_REQUIRES_EXPLICIT_RECOVERY_REVIEW");
      if (step.existingIntColumn) {
        const [schema, table] = step.existingIntColumn.table.split(".");
        const [columns]: any = await connection.execute("SELECT COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND COLUMN_NAME=?", [schema, table, step.existingIntColumn.column]);
        if (columns.length !== 1 || columns[0].COLUMN_TYPE !== "int" || columns[0].IS_NULLABLE !== "YES" || columns[0].COLUMN_DEFAULT !== null) throw Error("EXISTING_PARENT_COLUMN_DRIFT");
      }
      if (step.adoptTable || step.existingIntColumn?.adoptOnly) {
        if (step.adoptTable) {
        const [ddl]: any = await connection.query(`SHOW CREATE TABLE ${quoted(step.adoptTable)}`);
        if (ddl[0]["Create Table"] !== plan.originalDdl[step.adoptTable] || !await condition(connection, step.postcondition)) throw Error("PREEXISTING_PORTAL_SCHEMA_DRIFT");
        }
        await connection.execute("INSERT INTO sms_db.sm_schema_migration_steps(version,step_number,source_checksum,sql_checksum,server_uuid,status,completed_at) VALUES(?,?,?,?,?,'ADOPTED',UTC_TIMESTAMP(3))", [step.version, step.index, step.checksum, digest(step.sql), expectedUuid]);
        result.adopted.push(key); continue;
      }
      if (!await condition(connection, step.precondition)) throw Error(`MIGRATION_PRECONDITION_${key}`);
      await connection.execute("INSERT INTO sms_db.sm_schema_migration_steps(version,step_number,source_checksum,sql_checksum,server_uuid,status) VALUES(?,?,?,?,?,'PENDING')", [step.version, step.index, step.checksum, digest(step.sql), expectedUuid]);
      try {
        await connection.query(step.sql);
        if (!await condition(connection, step.postcondition)) throw Error("MIGRATION_POSTCONDITION_FAILED");
        await connection.execute("UPDATE sms_db.sm_schema_migration_steps SET status='APPLIED',completed_at=UTC_TIMESTAMP(3) WHERE version=? AND step_number=?", [step.version, step.index]);
        result.applied.push(key);
      } catch (error) {
        const code = (error as { code?: string }).code || "SCHEMA_STEP_FAILED";
        await connection.execute("UPDATE sms_db.sm_schema_migration_steps SET status='FAILED',error_code=? WHERE version=? AND step_number=?", [code, step.version, step.index]);
        result.failedStep = { key, code }; throw error;
      }
    }
    result.after = await legacyData(connection, plan.columns);
    if (JSON.stringify(result.before) !== JSON.stringify(result.after)) throw Error("LEGACY_DATA_CHANGED_DURING_STRUCTURE_MIGRATION");
    result.status = "PASS";
  } catch (error) {
    result.status = "FAIL"; result.error = (error as { code?: string }).code || (error instanceof Error ? error.message : "UNKNOWN");
    throw error;
  } finally {
    result.completedAt = new Date().toISOString();
    try { if (locked) await connection.query("SELECT RELEASE_LOCK('smsystem:existing-schema:v1')"); }
    finally { await connection.end(); await writeFile(evidencePath, JSON.stringify(result, null, 2) + "\n", { mode: 0o600 }); }
    console.log(JSON.stringify({ status: result.status, applied: result.applied.length, adopted: result.adopted.length, replayed: result.replayed.length, error: result.error, failedStep: result.failedStep }));
  }
}

if ((import.meta as ImportMeta & { main?: boolean }).main) {
  const [mode, file, arg, evidence] = process.argv.slice(2);
  if (mode === "build" && file && arg && evidence) {
    const plan = await buildPlan(process.cwd(), file, arg); const source = JSON.stringify(plan, null, 2) + "\n";
    await writeFile(evidence, source, { flag: "wx", mode: 0o600 }); console.log(JSON.stringify({ checksum: digest(source), steps: plan.steps.length }));
  } else if ((mode === "original" || mode === "rehearsal") && file && arg && evidence && process.env.EXPECTED_MYSQL_UUID) {
    const source = await readFile(file); if (digest(source) !== arg) throw Error("EXACT_PLAN_CHECKSUM_REQUIRED");
    await executePlan(JSON.parse(source.toString()), arg, mode, process.env.EXPECTED_MYSQL_UUID, evidence);
  } else throw Error("USE_BUILD_OR_EXPLICIT_TARGET_MODE_WITH_PLAN_CHECKSUM_AND_EVIDENCE");
}
