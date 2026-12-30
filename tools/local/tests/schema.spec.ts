import { describe, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { assertLocalDatabase, assertLocalRedis, parseMigration, localRedisMarker, runLocalSchemaMigrations } from "../../schema/runner";
import { createLocalConfig } from "../config";
import {rehearseBackupRestore} from "../../acceptance/backup-restore";

const serverUuid = "11111111-2222-3333-4444-555555555555";
const config = { ...createLocalConfig(), serverUuid };
const identity = { serverUuid, version: "8.0.45", schemaVersion: 1, projectName: "smsystem-local", environment: "development", markerUuid: serverUuid };
const connection = (patch: object = {}) => ({ async query() { return [[{ ...identity, ...patch }]]; } });

describe("isolated schema identity", () => {
  test("accepts only a marked pinned and bound local instance", async () => {
    expect(await assertLocalDatabase(connection() as never, config)).toEqual({ serverUuid, version: "8.0.45" });
    for (const patch of [{ projectName: "other" }, { environment: "production" }, { version: "8.4.0" }, { serverUuid: "other" }, { markerUuid: "other" }, { schemaVersion: 2 }]) {
      await rejects(assertLocalDatabase(connection(patch) as never, config), /LOCAL_DATABASE_IDENTITY_MISMATCH/u);
    }
    await rejects(assertLocalDatabase(connection() as never, createLocalConfig()));
    expect(await assertLocalDatabase(connection() as never, createLocalConfig(), { allowUnbound: true })).toEqual({ serverUuid, version: "8.0.45" });
  });

  test("refuses service ports before issuing an identity query", async () => {
    let calls = 0;
    const fake = { async query() { calls += 1; return [[identity]]; } };
    await rejects(assertLocalDatabase(fake as never, { ...config, mysqlPort: 3306 } as never));
    expect(calls).toBe(0);
  });

  test("requires Redis to be bound to the same installation", async () => {
    await assertLocalRedis({ async get(key) { expect(key).toBe(localRedisMarker); return JSON.stringify({ project: config.project, serverUuid }); } }, config);
    for (const value of [null, "invalid", "null", JSON.stringify({ project: config.project, serverUuid: "other" })]) {
      await rejects(assertLocalRedis({ async get() { return value; } }, config), /LOCAL_REDIS_IDENTITY_MISMATCH/u);
    }
  });
});

describe("versioned local DDL", () => {
  const source = "-- precondition: SELECT 1 AS ok\n-- postcondition: SELECT 1 AS ok\nCREATE TABLE sms_db.example (id INT PRIMARY KEY);\n";
  test("requires explicit pre/postconditions and records source checksum", () => {
    const result = parseMigration("20261127_001_example.sql", source);
    expect(result.steps.length).toBe(1);
    expect(result.steps[0]!.sql).toBe("CREATE TABLE sms_db.example (id INT PRIMARY KEY)");
    expect(/^[a-f0-9]{64}$/u.test(result.checksum)).toBe(true);
    expect(parseMigration("20261127_001_example.sql", source + "\n").checksum).not.toBe(result.checksum);
    expect(() => parseMigration("historical.sql", source)).toThrow();
    expect(() => parseMigration("20261127_001_example.sql", "CREATE TABLE test(id INT)")).toThrow();
    expect(() => parseMigration("20261127_001_example.sql", source.replace("CREATE TABLE sms_db.example (id INT PRIMARY KEY)", "DROP TABLE sms_db.example"))).toThrow();
    expect(() => parseMigration("20261127_001_example.sql", source.replace("CREATE TABLE", "SET FOREIGN_KEY_CHECKS=0; CREATE TABLE"))).toThrow();
    expect(() => parseMigration("20261127_001_example.sql", source.replace(";\n", "; ALTER TABLE sms_db.cars ADD x INT;\n"))).toThrow();
    expect(() => parseMigration("20261127_001_example.sql", source.replace("sms_db.example", "mysql.example"))).toThrow();
    expect(() => parseMigration("20261127_001_example.sql", source.replace("SELECT 1 AS ok", "SELECT 1 INTO OUTFILE '/tmp/unwanted'"))).toThrow();
    expect(() => parseMigration("20261127_001_example.sql", source.replace("SELECT 1 AS ok", "SELECT SLEEP(5) AS ok"))).toThrow();
  });

  test("preserves the primary migration failure when the disconnected journal and lock cleanup also fail", async () => {
    const primary = new Error("DDL_CONNECTION_LOST"), journal = new Error("JOURNAL_CONNECTION_CLOSED"), cleanup = new Error("RELEASE_CONNECTION_CLOSED");
    let released = false;
    const migration = parseMigration("20261127_099_failure.sql", source);
    const pool = { async getConnection() { return {
      async query(sql: string) {
        if (sql.includes("@@server_uuid")) return [[identity]];
        if (sql.startsWith("SELECT GET_LOCK")) return [[{ acquired: 1 }]];
        if (sql.startsWith("SELECT RELEASE_LOCK")) throw cleanup;
        if (sql.startsWith("SELECT * FROM sms_local_setup.schema_migrations")) return [[]];
        if (sql === "SELECT 1 AS ok") return [[{ ok: 1 }]];
        if (sql === migration.steps[0]!.sql) throw primary;
        return [[]];
      },
      async execute(sql: string) { if (sql.includes("status='FAILED'")) throw journal; return [{}]; },
      release() { released = true; throw new Error("SECONDARY_CONNECTION_RELEASE_FAILURE"); },
    }; } };
    try { await runLocalSchemaMigrations(pool as never, config, [migration]); throw new Error("EXPECTED_FAILURE"); }
    catch (error) { expect(error).toBe(primary); }
    expect(released).toBe(true);
  });

  test("allows only an in-statement restrictive FK replacement while retaining destructive-DDL guards",()=>{
    const sql="ALTER TABLE sms_purchase.pur_pr_items DROP FOREIGN KEY fk_pri_pr, ADD CONSTRAINT fk_pri_pr_restrict FOREIGN KEY (pr_id) REFERENCES sms_purchase.pur_pr_header(id) ON DELETE RESTRICT ON UPDATE RESTRICT";
    const wrap=(statement:string)=>`-- precondition: SELECT 1 AS ok\n-- postcondition: SELECT 1 AS ok\n${statement};\n`;
    expect(parseMigration("20261127_099_fk_guard.sql",wrap(sql)).steps[0].sql).toBe(sql);
    for(const invalid of [sql.replace("ON DELETE RESTRICT","ON DELETE CASCADE"),sql.replace("ADD CONSTRAINT fk_pri_pr_restrict","ADD CONSTRAINT another_fk"),sql.replace("ADD CONSTRAINT fk_pri_pr_restrict","ADD CONSTRAINT fk_pri_pr"),sql.replace(/, ADD CONSTRAINT.*/u,""),sql.replace("DROP FOREIGN KEY fk_pri_pr","DROP COLUMN pr_id"),sql.replace("sms_purchase.pur_pr_header","mysql.user"),`${sql}, DROP COLUMN qty`])expect(()=>parseMigration("20261127_099_fk_guard.sql",wrap(invalid))).toThrow();
  });

  test("expands only the exact typed-approval exclusivity check without allowing a weakened or missing check",()=>{
    const sql="ALTER TABLE sms_db.sm_approval_results DROP CHECK sm_approval_results_chk_1, ADD CONSTRAINT sm_approval_results_subject CHECK ((wo_id IS NOT NULL)+(pr_id IS NOT NULL)+(wov_id IS NOT NULL)+(request_id IS NOT NULL)+(po_revision_id IS NOT NULL)+(wov_assignment_id IS NOT NULL)+(adjustment_id IS NOT NULL)+(part_replacement_id IS NOT NULL)=1)";
    const wrap=(statement:string)=>`-- precondition: SELECT 1 AS ok\n-- postcondition: SELECT 1 AS ok\n${statement};\n`;
    expect(parseMigration("20261127_099_approval_guard.sql",wrap(sql)).steps.length).toBe(1);
    for(const invalid of [sql.replace("=1)",">=1)"),sql.replace("+(part_replacement_id IS NOT NULL)",""),sql.replace(/, ADD CONSTRAINT.*/u,""),sql.replace("sms_db.sm_approval_results","sms_purchase.pur_pr_items"),sql.replace("=1)","=1 OR TRUE)"),`${sql}, DROP COLUMN pr_id`])expect(()=>parseMigration("20261127_099_approval_guard.sql",wrap(invalid))).toThrow();
  });

  test("reports lock cleanup failure after a successful migration instead of claiming success", async () => {
    const cleanup = new Error("LOCK_CLEANUP_FAILED");
    let released = false;
    const pool = { async getConnection() { return {
      async query(sql: string) {
        if (sql.includes("@@server_uuid")) return [[identity]];
        if (sql.startsWith("SELECT GET_LOCK")) return [[{ acquired: 1 }]];
        if (sql.startsWith("SELECT RELEASE_LOCK")) throw cleanup;
        return [[]];
      },
      release() { released = true; },
    }; } };
    try { await runLocalSchemaMigrations(pool as never, config, []); throw new Error("EXPECTED_FAILURE"); }
    catch (error) { expect(error).toBe(cleanup); }
    expect(released).toBe(true);
  });

  test("recovery recognizes committed DDL after the journal write was interrupted and never creates it twice", async () => {
    const interrupted = new Error("JOURNAL_CONNECTION_LOST");
    let journal: Record<string, unknown> | null = null, created = false, creates = 0, interrupt = true;
    const migration = parseMigration("20261127_099_recovery.sql", "-- precondition: SELECT 1 AS ok\n-- postcondition: SELECT 2 AS ok\nCREATE TABLE sms_db.recovered (id INT PRIMARY KEY);\n");
    const pool = { async getConnection() { return {
      async query(sql: string) {
        if (sql.includes("@@server_uuid")) return [[identity]];
        if (sql.startsWith("SELECT GET_LOCK")) return [[{ acquired: 1 }]];
        if (sql.startsWith("SELECT RELEASE_LOCK")) return [[{ released: 1 }]];
        if (sql.startsWith("SELECT * FROM sms_local_setup.schema_migrations")) return [journal ? [{ ...journal }] : []];
        if (sql === "SELECT 1 AS ok") return [[{ ok: created ? 0 : 1 }]];
        if (sql === "SELECT 2 AS ok") return [[{ ok: created ? 1 : 0 }]];
        if (sql === migration.steps[0]!.sql) { created = true; creates += 1; }
        return [[]];
      },
      async execute(sql: string) {
        if (sql.startsWith("INSERT INTO sms_local_setup.schema_migrations")) journal = { checksum: migration.checksum, server_uuid: serverUuid, status: "PENDING", next_statement: 0 };
        if (sql.includes("SET next_statement")) { if (interrupt) { interrupt = false; throw interrupted; } journal!.next_statement = 1; }
        if (sql.includes("status='FAILED'")) journal!.status = "FAILED";
        if (sql.includes("status='APPLIED'")) journal!.status = "APPLIED";
        return [{}];
      },
      release() {},
    }; } };
    await rejects(runLocalSchemaMigrations(pool as never, config, [migration]), error => error === interrupted);
    await rejects(runLocalSchemaMigrations(pool as never, config, [migration]), /LOCAL_SCHEMA_RECOVERY_REQUIRED/u);
    expect(await runLocalSchemaMigrations(pool as never, config, [migration], true)).toEqual([migration.id]);
    expect(await runLocalSchemaMigrations(pool as never, config, [migration])).toEqual([]);
    expect(creates).toBe(1);
  });
});


test("restore source override rejects arbitrary services before loading credentials or making a connection",async()=>{
 for(const source of ["production","smsystem-local-mysql-1","smsystem-closure042-../../mysql","smsystem-closure042-not-a-uuid"])await rejects(rehearseBackupRestore(source),/LOCAL_RESTORE_SOURCE_OVERRIDE_INVALID/u);
});
