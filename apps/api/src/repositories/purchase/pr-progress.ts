import {qualifyTable} from "@/db/identifier";

export function prProgressSource(purchaseDb:string):string {
  const p=(table:string)=>qualifyTable(purchaseDb,table);
  return `SELECT i.pr_id,COUNT(*) item_count,
    SUM(IF(i.completed_at IS NOT NULL OR i.status='CANCELLED' OR i.qty-i.cancelled_qty<=COALESCE(receipts.received_qty,0),1,0)) completed_count,
    SUM(IF(i.completed_at IS NOT NULL OR i.cancelled_qty>0 OR COALESCE(receipts.received_qty,0)>0,1,0)) started_count
    FROM ${p("pur_pr_items")} i LEFT JOIN (
      SELECT a.pr_item_id,SUM(g.qty-g.returned_qty) received_qty FROM ${p("pur_pr_po_allocations")} a
      JOIN ${p("pur_gr_allocations")} g ON g.pr_po_allocation_id=a.id GROUP BY a.pr_item_id
    ) receipts ON receipts.pr_item_id=i.id GROUP BY i.pr_id`;
}

export const prProcessingStatusSql=`CASE WHEN h.status IN ('CANCELLED','REJECTED') THEN h.status
  WHEN h.purchase_received_by IS NULL THEN 'OPEN'
  WHEN progress.item_count>0 AND progress.completed_count=progress.item_count THEN 'CLOSED'
  WHEN progress.started_count>0 THEN 'PARTIAL' ELSE 'ACTIVE' END`;
