import { createHash } from "node:crypto";
import { readFile,readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import type { Pool, RowDataPacket } from "mysql2/promise";

const projectRoot = resolve(import.meta.dir, "../..");

export async function captureAcceptanceIdentity(pool: Pool, serverUuid: string) {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: projectRoot, encoding: "utf8" });
  const sourceFiles = [
    "apps/api/src/app.ts",
    "apps/api/src/middleware/auth.middleware.ts",
    "apps/api/src/services/auth/session.service.ts",
    "apps/api/src/security/csrf.ts",
    "apps/api/src/services/inventory/inventory-substitution.ts",
    "apps/api/src/services/inventory/material.service.ts",
    "apps/api/src/services/inventory/assembly.service.ts",
    "apps/api/src/services/inventory/inventory-item-lifecycle.service.ts",
    "apps/api/src/services/inventory/inventory-reports.service.ts",
    "apps/api/src/services/purchase/purchase-reports.service.ts",
    "apps/api/src/services/purchase/purchase-reference.service.ts",
    "apps/api/src/services/purchase/purchase-physical.service.ts",
    "apps/api/src/services/purchase/purchase-return.service.ts",
    "apps/api/src/repositories/purchase/purchase-reference.repo.ts",
    "apps/api/src/repositories/purchase/purchase-reference.queries.ts",
    "apps/api/src/routes/purchase/purchase.routes.ts",
    "apps/api/src/routes/warehouse/warehouse.routes.ts",
    "apps/api/src/repositories/warehouse/warehouse.repo.ts",
    "packages/contracts/src/inventory/material.ts",
    "packages/contracts/src/inventory/assembly.ts",
    "packages/contracts/src/inventory/inventory-reports.ts",
    "packages/contracts/src/purchase/purchase-reports.ts",
    "packages/contracts/src/purchase/purchase-reference.ts",
    "apps/api/tests/integration/inventory-read.acceptance.test.ts",
    "apps/api/tests/integration/inventory-substitution.acceptance.test.ts",
    "apps/api/tests/integration/material-flow.acceptance.test.ts",
    "apps/api/tests/integration/item-lifecycle.acceptance.test.ts",
    "apps/api/tests/integration/assembly-flow.acceptance.test.ts",
    "apps/api/tests/integration/inventory-reports.acceptance.test.ts",
    "apps/api/tests/integration/purchase-reports.acceptance.test.ts",
    "apps/api/tests/integration/purchase-reference.acceptance.test.ts",
    "apps/api/tests/integration/purchase-physical.acceptance.test.ts",
    "tools/acceptance/http-authorization.test.ts",
    "apps/api/src/services/transactions/business-transaction.ts",
    "apps/api/src/services/transactions/outbox.service.ts",
    "apps/api/src/services/approval/approval.service.ts",
    "apps/api/src/services/inventory/inventory-engine.ts",
    "apps/api/src/services/inventory/inventory.service.ts",
    "apps/api/src/repositories/audit/audit.repo.ts",
    "apps/api/src/db/mysql.ts",
    "apps/api/src/services/purchase/purchase.service.ts",
    "apps/api/src/services/purchase/purchase-approval.ts",
    "apps/api/src/repositories/purchase/purchase.repo.ts",
    "apps/api/src/repositories/wo/wo.repo.ts",
    "apps/api/src/repositories/dashboard/dashboard.repo.ts",
    "apps/api/src/repositories/calendar/calendar.repo.ts",
    "apps/api/src/repositories/reports/reports.repo.ts",
    "apps/api/src/repositories/units/units.repo.ts",
    "apps/api/src/services/units/query.ts",
    "apps/api/src/routes/units/units.routes.ts",
    "apps/api/src/repositories/planning/planning-work-control.repo.ts",
    "apps/api/src/repositories/planning/planning-evaluation.repo.ts",
    "apps/api/src/repositories/qc/qc.repo.ts",
    "apps/api/src/routes/qc/qc.routes.ts",
    "apps/api/tests/integration/warehouse-purchase.acceptance.test.ts",
    "apps/api/tests/integration/wo-finalization.acceptance.test.ts",
    "apps/api/tests/integration/operational-policy.acceptance.test.ts",
    "apps/api/src/services/rbac/business-role.ts",
    "packages/permissions/src/index.ts",
    "tools/acceptance/approval-fixture.ts",
    "tools/acceptance/inventory-fixture.ts",
    "tools/acceptance/warehouse-fixture.ts",
    "packages/contracts/src/inventory/inventory.ts",
    "packages/contracts/src/purchase/purchase.ts",
    "packages/contracts/src/units/unit.ts",
    "tools/schema/runner.ts",
    "tools/acceptance/operational-fixture.ts",
    "apps/api/tests/integration/inventory-control.acceptance.test.ts",
    "apps/api/tests/unit/services/purchase/purchase-real-flow.spec.ts",
    "apps/api/src/repositories/pr/pr.repo.ts",
    "apps/api/src/repositories/vendor/vendor.repo.ts",
    "apps/api/src/routes/native/native.routes.ts",
    "apps/api/src/routes/inventory/inventory.routes.ts",
    "packages/contracts/src/pr/pr.ts",
    "packages/contracts/src/vendor/vendor.ts",
    "tools/acceptance/benchmark.ts",
    "apps/api/src/services/purchase/purchase-processing.ts",
    "packages/contracts/src/inventory/lifecycle.ts",
    "apps/api/tests/integration/purchase-processing.acceptance.test.ts",
    "apps/api/tests/integration/purchase-detail.acceptance.test.ts",
    "apps/api/src/repositories/purchase/purchase-detail.repo.ts",
    "apps/api/tests/integration/warehouse-lifecycle.acceptance.test.ts",
    "apps/api/tests/integration/inventory-catalog.acceptance.test.ts",
    "apps/api/tests/integration/wov-logistics.acceptance.test.ts",
    "apps/api/src/services/inventory/inventory-catalog.service.ts",
    "packages/contracts/src/inventory/catalog.ts",
    "apps/api/src/services/purchase/wov-logistics.service.ts",
    "apps/api/src/redis/client.ts",
    "apps/api/src/config/env.ts",
  ];
  const includeSources=async(folder:string):Promise<string[]>=>{
    const entries=await readdir(resolve(projectRoot,folder),{withFileTypes:true});
    return (await Promise.all(entries.map(entry=>entry.isDirectory()?includeSources(`${folder}/${entry.name}`):/\.(ts|tsx|py|sql)$/u.test(entry.name)?[`${folder}/${entry.name}`]:[]))).flat();
  };
  const completeSourceFiles=[...new Set([...sourceFiles,...(await Promise.all(["apps/api/src","apps/api/tests","apps/web/app","apps/web/components","apps/web/modules","apps/web/shared","apps/web/tests","packages/contracts/src","packages/contracts/tests","packages/permissions/src","tools/acceptance","tools/schema","tools/local"].map(includeSources))).flat()])].sort();
  const sourceHashes = Object.fromEntries(await Promise.all(completeSourceFiles.map(async path => [path,
    createHash("sha256").update(await readFile(resolve(projectRoot, path))).digest("hex")])));
  const [columns] = await pool.query<RowDataPacket[]>(`SELECT TABLE_SCHEMA,TABLE_NAME,COLUMN_NAME,
    ORDINAL_POSITION,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,COLLATION_NAME
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA IN ('sms_db','sms_warehouse','sms_purchase','sms_log','sms_client')
    ORDER BY TABLE_SCHEMA,TABLE_NAME,ORDINAL_POSITION`);
  const [indexes] = await pool.query<RowDataPacket[]>(`SELECT TABLE_SCHEMA,TABLE_NAME,INDEX_NAME,
    NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,SUB_PART,INDEX_TYPE
    FROM information_schema.STATISTICS WHERE TABLE_SCHEMA IN ('sms_db','sms_warehouse','sms_purchase','sms_log','sms_client')
    ORDER BY TABLE_SCHEMA,TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX`);
  const [foreignKeys] = await pool.query<RowDataPacket[]>(`SELECT CONSTRAINT_SCHEMA,TABLE_NAME,CONSTRAINT_NAME,
    COLUMN_NAME,ORDINAL_POSITION,REFERENCED_TABLE_SCHEMA,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME
    FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA IN ('sms_db','sms_warehouse','sms_purchase','sms_log','sms_client')
    AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_SCHEMA,TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION`);
  const [version] = await pool.query<RowDataPacket[]>("SELECT @@version AS mysqlVersion,@@transaction_isolation AS defaultIsolation");
  const [journal] = await pool.query<RowDataPacket[]>("SELECT version,checksum,status,next_statement FROM sms_local_setup.schema_migrations ORDER BY version");
  return {
    capturedAt: new Date().toISOString(), sourceCommit: revision.trim(), sourceHashes,
    serverUuid, mysqlVersion: String(version[0]!.mysqlVersion), defaultIsolation: String(version[0]!.defaultIsolation),
    schemaHash: createHash("sha256").update(JSON.stringify({ columns, indexes, foreignKeys })).digest("hex"),
    schemaContractHash: createHash("sha256").update(JSON.stringify({columns,foreignKeys})).digest("hex"),
    schemaColumnCount: columns.length, schemaIndexColumnCount: indexes.length, schemaForeignKeyColumnCount: foreignKeys.length,
    migrations: journal,
  };
}
