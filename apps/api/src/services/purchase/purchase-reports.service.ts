import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import { purchaseReportQuerySchema, type PurchaseReportQuery, type PurchaseReportResult } from "../../../../../packages/contracts/src/purchase/purchase-reports";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { getMySqlPool } from "@/db/mysql";
import { qualifyTable } from "@/db/identifier";
import { assertPurchasePermission, PurchaseError } from "./purchase-policy";

const sqlDate = (value: string) => new Date(value).toISOString().slice(0, 23).replace("T", " ");

export class DefaultPurchaseReportsService {
  constructor(private readonly pool: Pick<Pool, "getConnection"> = getMySqlPool(), private readonly env: ApiEnv = getApiEnv()) {}
  private p(table: string) { return qualifyTable(this.env.PURCHASE_DB_NAME, table); }
  private c(table: string) { return qualifyTable(this.env.CORE_DB_NAME, table); }

  private page(query: PurchaseReportQuery, values: unknown[]) {
    const fields = query.report === "workload" ? ["employee", "responsibilities"] : query.report === "vendors" ? ["vendor", "vendorCode"] : ["currency", "unit"];
    const pattern = `%${query.search?.replace(/[=%_]/gu, "=$&") ?? ""}%`;
    if (query.search) values.push(...fields.map(() => pattern));
    values.push(query.limit, query.offset);
    const order = (alias: string) => query.sortBy
      ? `${["employee", "currency", "unit", "vendor", "vendorCode"].includes(query.sortBy) ? `${alias}.\`${query.sortBy}\`` : `CAST(${alias}.\`${query.sortBy}\` AS DECIMAL(60,12))`} ${query.sortDirection === "desc" ? "DESC" : "ASC"},${alias}.id`
      : query.report === "workload" ? `${alias}.employee,${alias}.id` : query.report === "vendors" ? `${alias}.vendor,${alias}.id` : `${alias}.currency,${alias}.unit,${alias}.id`;
    return `, filtered_rows AS (SELECT * FROM report_rows${query.search ? ` WHERE (${fields.map(field => `CAST(\`${field}\` AS CHAR) LIKE ? ESCAPE '='`).join(" OR ")})` : ""}),
      page_rows AS (SELECT * FROM filtered_rows ORDER BY ${order("filtered_rows")} LIMIT ? OFFSET ?),
      metadata AS (SELECT COUNT(*) reportTotal FROM filtered_rows)
      SELECT page_rows.*,metadata.reportTotal FROM metadata LEFT JOIN page_rows ON TRUE ORDER BY ${order("page_rows")}`;
  }

  async read(input: unknown, actor: AuthUser): Promise<PurchaseReportResult> {
    assertPurchasePermission(actor.permissions, "PURCHASE_VIEW");
    const query = purchaseReportQuerySchema.parse(input);
    const connection = await this.pool.getConnection();
    try {
      const records = query.report === "workload" ? await this.workload(connection, query) : query.report === "vendors" ? await this.vendors(connection, query) : await this.orders(connection, query);
      const total = Number(records[0]?.reportTotal ?? 0);
      if (!Number.isSafeInteger(total) || total < 0) throw new PurchaseError("PURCHASE_REPORT_TOTAL_INVALID", 500);
      const rows = records.filter(row => row.id !== null).map(({ reportTotal: _total, ...row }) => row);
      return { report: query.report, from: query.from, to: query.to, rows, pagination: { offset: query.offset, limit: query.limit, total, hasMore: query.offset + rows.length < total }, summary: { rowCount: total }, asOf: new Date().toISOString() };
    } finally { connection.release(); }
  }

  private workload(connection: PoolConnection, query: PurchaseReportQuery) {
    const from = sqlDate(query.from), to = sqlDate(query.to);
    const values: unknown[] = [from, to, from, to, from, to, from, to, from, to, from, to];
    if (query.employeeId) values.push(query.employeeId);
    const page = this.page(query, values);
    return connection.query<RowDataPacket[]>(`WITH active_work AS (
      SELECT a.employee_id,
        COUNT(DISTINCT CASE WHEN a.assignment_role='HUNTER' AND i.status<>'ARRIVED' THEN i.id END) activeHunterItems,
        COUNT(DISTINCT CASE WHEN a.assignment_role='ADMIN' AND i.status<>'ARRIVED' THEN i.id END) activeAdminItems,
        COUNT(DISTINCT CASE WHEN i.status='ARRIVED' THEN i.id END) currentArrivedItems
      FROM ${this.p("pur_pr_assignments")} a JOIN ${this.p("pur_pr_items")} i ON i.id=a.pr_item_id
      JOIN ${this.p("pur_pr_header")} h ON h.id=i.pr_id
      WHERE a.ended_at IS NULL AND h.status NOT IN ('CANCELLED','REJECTED') AND i.status<>'CANCELLED' GROUP BY a.employee_id
    ), assignment_events AS (
      SELECT employee_id,SUM(started_at>=? AND started_at<?) newAssignments,SUM(ended_at>=? AND ended_at<?) endedAssignments
      FROM ${this.p("pur_pr_assignments")} WHERE (started_at>=? AND started_at<?) OR (ended_at>=? AND ended_at<?) GROUP BY employee_id
    ), source_events AS (
      SELECT sourced_by employee_id,COUNT(*) sourcingEvents,COUNT(DISTINCT pr_item_id) sourcedItems
      FROM ${this.p("pur_pr_sourcing")} WHERE sourced_at>=? AND sourced_at<? GROUP BY sourced_by
    ), processed_events AS (
      SELECT actor_employee_id employee_id,
        COUNT(DISTINCT CASE WHEN operation_type='purchase.order.purchase' THEN JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.id')) END) processedOrders,
        COUNT(DISTINCT CASE WHEN operation_type='purchase.receipt.create' THEN JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.id')) END) postedReceipts,
        COUNT(DISTINCT CASE WHEN operation_type='purchase.handover.create' THEN JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.id')) END) postedHandovers,
        COUNT(DISTINCT CASE WHEN operation_type='purchase.return.create' THEN JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.id')) END) postedReturns
      FROM ${this.c("sm_transaction_operations")} WHERE completed_at>=? AND completed_at<?
        AND operation_type IN ('purchase.order.purchase','purchase.receipt.create','purchase.handover.create','purchase.return.create')
      GROUP BY actor_employee_id
    ), responsibility AS (
      SELECT r.employee_id,JSON_ARRAYAGG(s.name) scopes FROM ${this.p("pur_employee_responsibilities")} r
      JOIN ${this.p("pur_responsibility_scopes")} s ON s.code=r.scope_code WHERE r.ended_at IS NULL GROUP BY r.employee_id
    ), employee_ids AS (
      SELECT employee_id FROM active_work UNION SELECT employee_id FROM assignment_events UNION SELECT employee_id FROM source_events
      UNION SELECT employee_id FROM processed_events UNION SELECT employee_id FROM responsibility
    ), report_rows AS (
      SELECT e.employee_id id,e.employee_id employeeId,e.full_name employee,
        COALESCE(r.scopes,JSON_ARRAY()) responsibilities,
        COALESCE(a.activeHunterItems,0) activeHunterItems,COALESCE(a.activeAdminItems,0) activeAdminItems,COALESCE(a.currentArrivedItems,0) currentArrivedItems,
        COALESCE(assignment.newAssignments,0) newAssignments,COALESCE(assignment.endedAssignments,0) endedAssignments,
        COALESCE(s.sourcingEvents,0) sourcingEvents,COALESCE(s.sourcedItems,0) sourcedItems,
        COALESCE(p.processedOrders,0) processedOrders,COALESCE(p.postedReceipts,0) postedReceipts,COALESCE(p.postedHandovers,0) postedHandovers,COALESCE(p.postedReturns,0) postedReturns
      FROM employee_ids ids JOIN ${this.c("sm_employee")} e ON e.employee_id=ids.employee_id
      LEFT JOIN active_work a ON a.employee_id=e.employee_id LEFT JOIN assignment_events assignment ON assignment.employee_id=e.employee_id
      LEFT JOIN source_events s ON s.employee_id=e.employee_id LEFT JOIN processed_events p ON p.employee_id=e.employee_id
      LEFT JOIN responsibility r ON r.employee_id=e.employee_id ${query.employeeId ? "WHERE e.employee_id=?" : ""}
    )${page}`, values).then(([rows]) => rows);
  }

  private orders(connection: PoolConnection, query: PurchaseReportQuery) {
    const conditions = ["h.created_at>=?", "h.created_at<?"];
    const filter: unknown[] = [sqlDate(query.from), sqlDate(query.to)];
    if (query.employeeId) { conditions.push("h.maker_id=?"); filter.push(query.employeeId); }
    if (query.currency) { conditions.push("h.currency=?"); filter.push(query.currency); }
    const values = [...filter, ...filter], page = this.page(query, values);
    return connection.query<RowDataPacket[]>(`WITH order_lines AS (
      SELECT h.id,h.currency,h.active_revision_id,h.pending_revision_id,h.purchased_at,r.uom,r.qty,r.unit_price,'LATEST' snapshot_type
      FROM ${this.p("pur_po_header")} h JOIN ${this.p("pur_po_revision_items")} r ON r.revision_id=COALESCE(h.pending_revision_id,h.active_revision_id)
      WHERE ${conditions.join(" AND ")}
      UNION ALL
      SELECT h.id,h.currency,h.active_revision_id,h.pending_revision_id,h.purchased_at,r.uom,r.qty,r.unit_price,'APPROVED'
      FROM ${this.p("pur_po_header")} h JOIN ${this.p("pur_po_revision_items")} r ON r.revision_id=h.active_revision_id
      WHERE ${conditions.join(" AND ")}
    ), report_rows AS (
      SELECT CONCAT(currency,':',uom) id,currency,uom unit,COUNT(DISTINCT id) orderCount,
        SUM(snapshot_type='LATEST') lineCount,
        CAST(SUM(CASE WHEN snapshot_type='LATEST' THEN qty ELSE 0 END) AS CHAR) quantity,
        CAST(SUM(CASE WHEN snapshot_type='LATEST' THEN qty*unit_price ELSE 0 END) AS CHAR) amount,
        CAST(SUM(CASE WHEN snapshot_type='LATEST' AND active_revision_id IS NULL THEN qty*unit_price ELSE 0 END) AS CHAR) draftAmount,
        CAST(SUM(CASE WHEN snapshot_type='LATEST' AND active_revision_id IS NOT NULL AND pending_revision_id IS NOT NULL THEN qty*unit_price ELSE 0 END) AS CHAR) pendingRevisionAmount,
        CAST(SUM(CASE WHEN snapshot_type='APPROVED' THEN qty ELSE 0 END) AS CHAR) approvedQuantity,
        CAST(SUM(CASE WHEN snapshot_type='APPROVED' THEN qty*unit_price ELSE 0 END) AS CHAR) approvedAmount,
        CAST(SUM(CASE WHEN snapshot_type='APPROVED' AND purchased_at IS NULL THEN qty*unit_price ELSE 0 END) AS CHAR) releasedAmount,
        CAST(SUM(CASE WHEN snapshot_type='APPROVED' AND purchased_at IS NOT NULL THEN qty*unit_price ELSE 0 END) AS CHAR) purchasedAmount
      FROM order_lines GROUP BY currency,uom
    )${page}`, values).then(([rows]) => rows);
  }

  private vendors(connection: PoolConnection, query: PurchaseReportQuery) {
    const values: unknown[] = [sqlDate(query.from), sqlDate(query.to)];
    if (query.employeeId) values.push(query.employeeId);
    const page = this.page(query, values);
    return connection.query<RowDataPacket[]>(`WITH assignments AS (
      SELECT id,vendor_id,status,target_at FROM ${this.p("vnd_wo_vendor_assignments")}
      WHERE created_at>=? AND created_at<? AND status<>'CANCELLED' ${query.employeeId ? "AND maker_id=?" : ""}
    ), qc_lines AS (
      SELECT i.cycle_id,SUM(i.accepted_qty>0) acceptedQcLines,SUM(i.rejected_qty>0) rejectedQcLines,
        SUM(i.accepted_qty+i.rejected_qty<i.qty) pendingQcLines
      FROM ${this.p("vnd_wo_vendor_cycle_items")} i JOIN ${this.p("vnd_wo_vendor_cycles")} c ON c.id=i.cycle_id
      JOIN assignments a ON a.id=c.assignment_id GROUP BY i.cycle_id
    ), execution AS (
      SELECT c.assignment_id,COUNT(*) cycleCount,SUM(c.cycle_type='REWORK') reworkCycles,
        SUM(c.started_at IS NOT NULL AND c.completed_at IS NOT NULL) timedCycles,
        SUM(CASE WHEN c.started_at IS NOT NULL AND c.completed_at IS NOT NULL THEN TIMESTAMPDIFF(MICROSECOND,c.started_at,c.completed_at) ELSE 0 END) executionMicroseconds,
        MAX(c.completed_at) completedAt,SUM(COALESCE(q.acceptedQcLines,0)) acceptedQcLines,
        SUM(COALESCE(q.rejectedQcLines,0)) rejectedQcLines,SUM(COALESCE(q.pendingQcLines,0)) pendingQcLines
      FROM ${this.p("vnd_wo_vendor_cycles")} c JOIN assignments a ON a.id=c.assignment_id
      LEFT JOIN qc_lines q ON q.cycle_id=c.id GROUP BY c.assignment_id
    ), vendor_totals AS (
      SELECT a.vendor_id,COUNT(*) assignmentCount,SUM(a.status='COMPLETED') completedAssignments,
        SUM(COALESCE(e.cycleCount,0)) cycleCount,SUM(COALESCE(e.reworkCycles,0)) reworkCycles,
        SUM(COALESCE(e.acceptedQcLines,0)) acceptedQcLines,SUM(COALESCE(e.rejectedQcLines,0)) rejectedQcLines,
        SUM(COALESCE(e.pendingQcLines,0)) pendingQcLines,SUM(COALESCE(e.timedCycles,0)) timedCycles,
        SUM(COALESCE(e.executionMicroseconds,0)) executionMicroseconds,
        SUM(a.status='COMPLETED' AND a.target_at IS NOT NULL AND e.cycleCount=e.timedCycles AND e.cycleCount>0) measuredDeadlineAssignments,
        SUM(a.status='COMPLETED' AND a.target_at IS NOT NULL AND e.cycleCount=e.timedCycles AND e.cycleCount>0 AND e.completedAt<=a.target_at) onTimeAssignments
      FROM assignments a LEFT JOIN execution e ON e.assignment_id=a.id GROUP BY a.vendor_id
    ), report_rows AS (
      SELECT v.id,v.vendor_name vendor,v.vendor_code vendorCode,COALESCE(t.assignmentCount,0) assignmentCount,
        COALESCE(t.completedAssignments,0) completedAssignments,COALESCE(t.cycleCount,0) cycleCount,
        COALESCE(t.reworkCycles,0) reworkCycles,COALESCE(t.acceptedQcLines,0) acceptedQcLines,
        COALESCE(t.rejectedQcLines,0) rejectedQcLines,COALESCE(t.pendingQcLines,0) pendingQcLines,
        COALESCE(t.timedCycles,0) timedCycles,CAST(CAST(COALESCE(t.executionMicroseconds,0)/3600000000 AS DECIMAL(36,6)) AS CHAR) executionHours,
        COALESCE(t.measuredDeadlineAssignments,0) measuredDeadlineAssignments,COALESCE(t.onTimeAssignments,0) onTimeAssignments
      FROM ${this.p("pur_vendors")} v LEFT JOIN vendor_totals t ON t.vendor_id=v.id WHERE v.is_active=1 OR t.vendor_id IS NOT NULL
    )${page}`, values).then(([rows]) => rows);
  }
}
