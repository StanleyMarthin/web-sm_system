import type { RowDataPacket } from "mysql2/promise";
import { purchaseReferenceParentFields, type PurchaseReferenceKey, type PurchaseReferencePage, type PurchaseReferenceQuery } from "@smsystem/contracts/purchase-references";
import { qualifyTable } from "@/db/identifier";
import { PurchaseError } from "@/services/purchase/purchase-policy";
import { purchaseReferenceSources, enrichPurchaseOrderItems, type PurchaseReferenceEnv, type PurchaseReferenceReader } from "./purchase-reference.queries";

const searchableFields: Record<PurchaseReferenceKey, readonly string[]> = {
  carriers:["id","label","code"],
  requests: ["id", "label"], requestItems: ["id", "label", "prId"], vendors: ["id", "label", "vendorCode"], employees: ["id", "label"], items: ["id", "label", "itemCode", "partNumber"], locations: ["id", "label"], parties: ["id", "label"],
  orders: ["id", "label"], orderItems: ["id", "label", "poId"], receiptItems: ["id", "label", "grId", "poId"], wov: ["id", "label"], wovItems: ["id", "label", "wovId"], assignments: ["id", "label", "wovId"], assignmentItems: ["id", "label", "assignmentId"], cycleItems: ["id", "label", "assignmentId"], responsibilities: ["id", "label"], approvalResults: ["id", "label", "subjectId"], conditions: ["id", "label"], shipments: ["id", "label", "status"], shipmentItems: ["id", "label", "shipmentId", "poItemId"], shipmentEvents: ["id", "label", "shipmentId", "notes", "actor"],
  wovPositions:["id","label","assignmentItemId"],wovDispatches:["id","label","assignmentItemId"],wovRejectedReturns:["id","label","assignmentItemId"],vendorCustodians:["id","label","assignmentItemId"],wovCycleItems:["id","label","assignmentItemId"],
  returnSources: ["id", "label", "grItemId", "disposition"],quotations:["id","label","vendorId"],purchasingEmployees:["id","label"],
};

export class PurchaseReferenceRepository {
  constructor(private readonly db: PurchaseReferenceReader, private readonly env: PurchaseReferenceEnv) {}

  async read(query: PurchaseReferenceQuery): Promise<PurchaseReferencePage> {
    const source = purchaseReferenceSources(this.env)[query.reference];
    const pattern = `%${query.search.replace(/[=%_]/gu, "=$&")}%`;
    const clauses = searchableFields[query.reference].map(field => `CAST(reference_rows.\`${field}\` AS CHAR) LIKE ? ESCAPE '='`);
    const params: unknown[] = query.search ? clauses.map(() => pattern) : [];
    if (query.reference === "items" && query.search) {
      clauses.push(`reference_rows.id IN (SELECT alias_lookup.item_id FROM ${qualifyTable(this.env.WAREHOUSE_DB_NAME, "wh_item_aliases")} alias_lookup WHERE alias_lookup.alias LIKE ? ESCAPE '=' GROUP BY alias_lookup.item_id)`);
      params.push(pattern);
    }
    const conditions: string[] = [];
    if (query.parentId) { conditions.push(`reference_rows.\`${purchaseReferenceParentFields[query.reference]}\`=?`); params.unshift(query.parentId); }
    if (query.disposition) { conditions.unshift("reference_rows.disposition=?"); params.unshift(query.disposition); }
    if (query.search) conditions.push(`(${clauses.join(" OR ")})`);
    const sql = `SELECT reference_rows.*,COUNT(*) OVER() referenceTotal FROM (${source.sql}) reference_rows${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""}`;
    const [records] = await this.db.query<RowDataPacket[]>(`WITH reference_matches AS (${sql}),reference_page AS (SELECT * FROM reference_matches ORDER BY label,id LIMIT ? OFFSET ?),reference_meta AS (SELECT COALESCE(MAX(referenceTotal),0) total FROM reference_matches) SELECT reference_page.*,reference_meta.total FROM reference_meta LEFT JOIN reference_page ON TRUE ORDER BY reference_page.label,reference_page.id`, [...params, query.limit, query.offset]);
    const found=records.filter(row=>row.id!==null).map(({referenceTotal:_window,total:_total,...row})=>row) as RowDataPacket[];
    const total = Number(records[0]!.total);
    if (!Number.isSafeInteger(total) || total < 0) throw new PurchaseError("PURCHASE_REFERENCE_TOTAL_INVALID", 500);
    const enriched = query.reference === "orderItems" ? await enrichPurchaseOrderItems(this.db, this.env, found) : found;
    const rows = enriched.map(row => ({ ...row, id: String(row.id), label: String(row.label) })) as PurchaseReferencePage["rows"];
    return { reference: query.reference, rows, meta: { offset: query.offset, limit: query.limit, total, hasMoreRows: query.offset + rows.length < total }, asOf: new Date().toISOString() };
  }
}
