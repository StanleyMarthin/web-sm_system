import type { AuthUser } from "@smsystem/contracts/auth";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { MySqlAuthContextRepository } from "@/repositories/auth-context/auth-context.repo";
import { PurchaseError, assertPurchasePermission } from "./purchase-policy";

export async function currentPurchaseQcActor(connection: Pick<Pool, "query">, employeeId: string, permission: "QC_VIEW" | "QC_SUBMIT"): Promise<AuthUser> {
  const actor = await new MySqlAuthContextRepository(() => connection).findByEmployeeId(employeeId);
  if (!actor) throw new PurchaseError("QC_ACTOR_REVOKED", 403);
  assertPurchasePermission(actor.permissions, permission);
  return actor;
}

export function purchaseQcDocumentScope(actor: AuthUser, alias: string): { sql: string; params: unknown[] } {
  if (actor.scope.canViewAllUnits || actor.permissions.includes("PURCHASE_VIEW")) return { sql: "1=1", params: [] };
  const clauses = [`${alias}.requested_by=?`], params: unknown[] = [actor.employeeId];
  if (actor.scope.divisionIds.length) {
    clauses.push(`${alias}.request_division_id IN (${actor.scope.divisionIds.map(() => "?").join(",")})`);
    params.push(...actor.scope.divisionIds);
  }
  if (actor.scope.unitIds.length) {
    clauses.push(`${alias}.car_id IN (${actor.scope.unitIds.map(() => "?").join(",")})`);
    params.push(...actor.scope.unitIds);
  }
  return { sql: `(${clauses.join(" OR ")})`, params };
}

export function receiptQcScope(actor: AuthUser, schema: string, itemAlias = "g"): { sql: string; params: unknown[] } {
  const scope = purchaseQcDocumentScope(actor, "qh");
  if (scope.sql === "1=1") return scope;
  const p = (table: string) => qualifyTable(schema, table);
  return { sql: `EXISTS (SELECT 1 FROM ${p("pur_gr_allocations")} qg
    JOIN ${p("pur_pr_po_allocations")} qa ON qa.id=qg.pr_po_allocation_id
    JOIN ${p("pur_pr_items")} qi ON qi.id=qa.pr_item_id
    JOIN ${p("pur_pr_header")} qh ON qh.id=qi.pr_id
    WHERE qg.gr_item_id=${itemAlias}.id AND ${scope.sql})`, params: scope.params };
}

export async function assertReceiptQcScope(connection: PoolConnection, env: Pick<ApiEnv, "PURCHASE_DB_NAME">, actor: AuthUser, itemId: string): Promise<void> {
  const scope = receiptQcScope(actor, env.PURCHASE_DB_NAME);
  if (scope.sql === "1=1") return;
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT g.id FROM ${qualifyTable(env.PURCHASE_DB_NAME, "pur_gr_items")} g WHERE g.id=? AND ${scope.sql}`, [itemId, ...scope.params]);
  if (!rows.length) throw new PurchaseError("QC_SCOPE_FORBIDDEN", 403);
}
