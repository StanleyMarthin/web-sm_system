import { z } from "zod";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { getMySqlPool } from "@/db/mysql";
import { qualifyTable } from "@/db/identifier";
import { purchaseCommandSchema } from "@smsystem/contracts/purchase";
import { PurchaseService } from "./purchase.service";
import { PurchaseError, assertPurchasePermission } from "./purchase-policy";
import { currentPurchaseQcActor, purchaseQcDocumentScope, receiptQcScope } from "./purchase-qc-scope";

const subject = z.enum(["GR", "WOV"]);
export const purchaseQcInspectSchema = z.object({
  subjectType: subject, subjectId: z.string().min(1).max(36),
  acceptedQty: z.string(), rejectedQty: z.string(), notes: z.string().max(2000).nullable().default(null),
  operationKey: z.string().min(1).max(128), businessEventKey: z.string().min(1).max(191),
}).strict();
const readSchema = z.object({
  subjectType: subject.optional(), subjectId: z.string().min(1).max(36).optional(),
  search: z.string().trim().max(100).default(""),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export class PurchaseQcService {
  constructor(private readonly pool: Pool = getMySqlPool(), private readonly env: ApiEnv = getApiEnv(), private readonly purchase = new PurchaseService(pool, env)) {}
  private sources(actor: AuthUser) {
    const p = (table: string) => qualifyTable(this.env.PURCHASE_DB_NAME, table);
    const c = (table: string) => qualifyTable(this.env.CORE_DB_NAME, table);
    const w = (table: string) => qualifyTable(this.env.WAREHOUSE_DB_NAME, table);
    const grScope = receiptQcScope(actor, this.env.PURCHASE_DB_NAME), wovScope = purchaseQcDocumentScope(actor, "h");
    return [
      { subjectType: "GR", params: grScope.params, sql: `SELECT 'GR' subjectType,g.id subjectId,h.gr_number documentNumber,
        m.item_name itemName,m.uom,NULL unitName,NULL vendorName,CAST(g.received_qty AS CHAR) totalQty,
        CAST(g.accepted_qty AS CHAR) acceptedQty,CAST(g.rejected_qty AS CHAR) rejectedQty,
        CAST(g.received_qty-g.accepted_qty-g.rejected_qty AS CHAR) pendingQty,g.document_version version,h.created_at createdAt
        FROM ${p("pur_gr_items")} g JOIN ${p("pur_gr_header")} h ON h.id=g.gr_id
        JOIN ${w("wh_item_master")} m ON m.id=g.item_id WHERE ${grScope.sql}` },
      { subjectType: "WOV", params: wovScope.params, sql: `SELECT 'WOV' subjectType,g.id subjectId,h.wov_number documentNumber,
        i.item_name itemName,i.uom,car.unit_name unitName,v.vendor_name vendorName,CAST(g.qty AS CHAR) totalQty,
        CAST(g.accepted_qty AS CHAR) acceptedQty,CAST(g.rejected_qty AS CHAR) rejectedQty,
        CAST(CASE WHEN a.execution_location='OFF_SITE' AND i.item_id IS NOT NULL THEN LEAST(g.qty-g.accepted_qty-g.rejected_qty,
          COALESCE((SELECT SUM(l.qty-l.accepted_qty-l.rejected_qty) FROM ${p("vnd_wo_vendor_inventory_links")} l WHERE l.cycle_item_id=g.id AND l.link_type='RETURN'),0))
          ELSE g.qty-g.accepted_qty-g.rejected_qty END AS CHAR) pendingQty,g.qc_version version,cycle.created_at createdAt
        FROM ${p("vnd_wo_vendor_cycle_items")} g JOIN ${p("vnd_wo_vendor_cycles")} cycle ON cycle.id=g.cycle_id
        JOIN ${p("vnd_wo_vendor_assignments")} a ON a.id=cycle.assignment_id
        JOIN ${p("vnd_wo_vendor_assignment_items")} ai ON ai.id=g.assignment_item_id
        JOIN ${p("vnd_wo_vendor_items")} i ON i.id=ai.wov_item_id JOIN ${p("vnd_wo_vendor")} h ON h.id=a.wov_id
        LEFT JOIN ${c("cars")} car ON car.id=h.car_id JOIN ${p("pur_vendors")} v ON v.id=a.vendor_id
        WHERE a.status IN ('IN_PROGRESS','COMPLETED') AND ${wovScope.sql}` },
    ];
  }
  async queue(actor: AuthUser, input: unknown) {
    assertPurchasePermission(actor.permissions, "QC_VIEW");
    actor = await currentPurchaseQcActor(this.pool, actor.employeeId, "QC_VIEW");
    const query = readSchema.parse(input), sources = this.sources(actor).filter(source => !query.subjectType || source.subjectType === query.subjectType);
    const params: unknown[] = sources.flatMap(source => source.params), keyword = `%${query.search}%`;
    params.push(keyword, keyword, query.limit + 1, query.offset);
    const [rows] = await this.pool.query<RowDataPacket[]>(`SELECT * FROM (${sources.map(source => source.sql).join(" UNION ALL ")}) qc
      WHERE CAST(pendingQty AS DECIMAL(18,6))>0 AND (documentNumber LIKE ? OR itemName LIKE ?)
      ORDER BY createdAt DESC,subjectType,subjectId LIMIT ? OFFSET ?`, params);
    return { rows: rows.slice(0, query.limit), hasMore: rows.length > query.limit, offset: query.offset, limit: query.limit };
  }
  async detail(actor: AuthUser, input: unknown) {
    assertPurchasePermission(actor.permissions, "QC_VIEW");
    actor = await currentPurchaseQcActor(this.pool, actor.employeeId, "QC_VIEW");
    const query = readSchema.extend({ subjectType: subject, subjectId: z.string().min(1).max(36) }).parse(input);
    const source = this.sources(actor).find(row => row.subjectType === query.subjectType)!;
    const [rows] = await this.pool.query<RowDataPacket[]>(`SELECT * FROM (${source.sql}) qc WHERE subjectId=?`, [...source.params, query.subjectId]);
    if (!rows[0]) throw new PurchaseError("QC_SUBJECT_NOT_FOUND", 404);
    const field = query.subjectType === "GR" ? "gr_item_id" : "wov_cycle_item_id";
    const [history] = await this.pool.query<RowDataPacket[]>(`SELECT id,result_status resultStatus,qc_notes notes,inspector_id inspectorId,
      CAST(accepted_qty AS CHAR) acceptedQty,CAST(rejected_qty AS CHAR) rejectedQty,inspection_date inspectionDate
      FROM ${qualifyTable(this.env.CORE_DB_NAME, "sm_qc_inspections")} WHERE ${field}=? ORDER BY inspection_date DESC,id DESC LIMIT 50`, [query.subjectId]);
    return { item: rows[0], history };
  }
  async inspect(actor: AuthUser, input: z.infer<typeof purchaseQcInspectSchema>) {
    const body = purchaseQcInspectSchema.parse(input);
    actor = await currentPurchaseQcActor(this.pool, actor.employeeId, "QC_SUBMIT");
    const command = purchaseCommandSchema.parse({ type: body.subjectType === "GR" ? "receipt.inspect" : "wov.inspect",
      ...(body.subjectType === "GR" ? { grItemId: body.subjectId } : { cycleItemId: body.subjectId }),
      operationKey: body.operationKey, businessEventKey: body.businessEventKey,
      acceptedQty: body.acceptedQty, rejectedQty: body.rejectedQty, notes: body.notes });
    return this.purchase.execute(actor, command);
  }
}
