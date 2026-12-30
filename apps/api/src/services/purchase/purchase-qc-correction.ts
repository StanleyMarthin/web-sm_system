import { createHash, randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { MySqlAuthContextRepository } from "@/repositories/auth-context/auth-context.repo";
import { insertAuditLog } from "@/repositories/audit/audit.repo";
import { documentHash, emitTransactionEvent } from "@/services/transactions/business-transaction";
import { formatQuantity, parseQuantity } from "@/services/transactions/decimal";
import { postInventory, reverseInventory, positionFromBalance, type InventoryBalance } from "@/services/inventory/inventory-engine";
import { purchaseQcCorrectionSchema, type PurchaseQcCorrection } from "../../../../../packages/contracts/src/purchase/qc-correction";
import { lockPurchaseApprovalDocument } from "./purchase-approval";
import { PurchaseError } from "./purchase-policy";
import { receiptPresenceMove } from "./purchase-physical.service";
import { inspectWovReturns } from "./wov-logistics.service";

export interface InspectionPostingReference {
  movementId: string;
  disposition: "ACCEPTED" | "REJECTED";
  vendorReturnId?: string | null;
}
type Subject = { grItemId?: string; cycleItemId?: string };
const q = (value: unknown) => parseQuantity(String(value));
const event = (key: string, suffix: string) => createHash("sha256").update(`${key}:${suffix}`).digest("hex");

export async function recordPurchaseInspection(connection: PoolConnection, env: ApiEnv, actorId: string,
  subject: Subject, acceptedQty: string, rejectedQty: string, notes: string | null,
  postings: readonly InspectionPostingReference[] = [], correction?: { supersedesInspectionId: string; reason: string }) {
  const c = (table: string) => qualifyTable(env.CORE_DB_NAME, table), p = (table: string) => qualifyTable(env.PURCHASE_DB_NAME, table), w = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  if (Boolean(subject.grItemId) === Boolean(subject.cycleItemId) || q(acceptedQty) < 0n || q(rejectedQty) < 0n || q(acceptedQty) + q(rejectedQty) <= 0n) throw new PurchaseError("QC_CORRECTION_QUANTITY_INVALID", 400);
  let requiresPosting = Boolean(subject.grItemId);
  if (subject.cycleItemId) {
    const [context] = await connection.query<RowDataPacket[]>(`SELECT a.execution_location,i.item_id FROM ${p("vnd_wo_vendor_cycle_items")} ci JOIN ${p("vnd_wo_vendor_assignment_items")} ai ON ai.id=ci.assignment_item_id JOIN ${p("vnd_wo_vendor_assignments")} a ON a.id=ai.assignment_id JOIN ${p("vnd_wo_vendor_items")} i ON i.id=ai.wov_item_id WHERE ci.id=?`, [subject.cycleItemId]);
    if (!context[0]) throw new PurchaseError("WOV_CYCLE_ITEM_NOT_FOUND", 404);
    requiresPosting = context[0].execution_location === "OFF_SITE" && context[0].item_id !== null;
  }
  const totals = { ACCEPTED: 0n, REJECTED: 0n };
  if (new Set(postings.map(posting => posting.movementId)).size !== postings.length) throw new PurchaseError("QC_MOVEMENT_LINEAGE_INVALID");
  for (const posting of postings) {
    const [movements] = await connection.query<RowDataPacket[]>(`SELECT h.movement_type,h.actor_id,i.base_qty FROM ${w("wh_inventory_movements")} h JOIN ${w("wh_inventory_movement_items")} i ON i.movement_id=h.id WHERE h.id=?`, [posting.movementId]);
    if (movements.length !== 1 || movements[0].movement_type !== "QC_DISPOSITION" || movements[0].actor_id !== actorId || !["ACCEPTED", "REJECTED"].includes(posting.disposition) || Boolean(posting.vendorReturnId) !== Boolean(subject.cycleItemId)) throw new PurchaseError("QC_MOVEMENT_LINEAGE_INVALID");
    totals[posting.disposition] += q(movements[0].base_qty);
  }
  if (requiresPosting ? totals.ACCEPTED !== q(acceptedQty) || totals.REJECTED !== q(rejectedQty) : postings.length !== 0) throw new PurchaseError("QC_MOVEMENT_LINEAGE_REQUIRED");
  const id = randomUUID();
  await connection.execute(`INSERT INTO ${c("sm_qc_inspections")} (id,core_id,gr_item_id,wov_cycle_item_id,inspector_id,result_status,qc_notes,accepted_qty,rejected_qty,supersedes_inspection_id,correction_reason) VALUES (?,NULL,?,?,?,?,?,?,?,?,?)`,
    [id, subject.grItemId ?? null, subject.cycleItemId ?? null, actorId, q(rejectedQty) > 0n ? "REJECT" : "GOOD", notes, acceptedQty, rejectedQty, correction?.supersedesInspectionId ?? null, correction?.reason ?? null]);
  for (const posting of postings) await connection.execute(`INSERT INTO ${c("sm_qc_inspection_movements")} (inspection_id,movement_id,disposition,vendor_return_id) VALUES (?,?,?,?)`, [id, posting.movementId, posting.disposition, posting.vendorReturnId ?? null]);
  return id;
}

async function reversiblePostings(connection: PoolConnection, env: ApiEnv, prior: RowDataPacket, source: RowDataPacket) {
  const c = (table: string) => qualifyTable(env.CORE_DB_NAME, table), p = (table: string) => qualifyTable(env.PURCHASE_DB_NAME, table), w = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  const [links] = await connection.query<RowDataPacket[]>(`SELECT l.movement_id,l.disposition,l.vendor_return_id FROM ${c("sm_qc_inspection_movements")} l WHERE l.inspection_id=? ORDER BY l.movement_id`, [prior.id]);
  if (!links.length) throw new PurchaseError("QC_CORRECTION_LINEAGE_REQUIRED");
  const ids = links.map(link => String(link.movement_id));
  const [headers] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${w("wh_inventory_movements")} WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, ids);
  const [reversals] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${w("wh_inventory_movements")} WHERE reverses_movement_id IN (${ids.map(() => "?").join(",")}) LIMIT 1`, ids);
  const [items] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${w("wh_inventory_movement_items")} WHERE movement_id IN (${ids.map(() => "?").join(",")}) ORDER BY movement_id,id`, ids);
  if (headers.length !== ids.length || items.length !== ids.length || reversals.length || headers.some(header => header.movement_type !== "QC_DISPOSITION" || header.movement_status !== "POSTED" || header.actor_id !== prior.inspector_id)) throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
  const balanceIds = [...new Set(items.flatMap(item => [item.source_balance_id, item.destination_balance_id].filter(Boolean)))].map(String).sort();
  const [physical] = await connection.query<RowDataPacket[]>(`SELECT DISTINCT inventory_item_id FROM ${w("wh_inventory_balances")} WHERE id IN (${balanceIds.map(() => "?").join(",")}) AND inventory_item_id IS NOT NULL ORDER BY inventory_item_id`, balanceIds);
  if (physical.length) await connection.query(`SELECT id FROM ${w("wh_inventory_items")} WHERE id IN (${physical.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, physical.map(row => row.inventory_item_id));
  const [locked] = await connection.query<InventoryBalance[]>(`SELECT *,CAST(row_version AS CHAR) row_version FROM ${w("wh_inventory_balances")} WHERE id IN (${balanceIds.map(() => "?").join(",")}) ORDER BY id FOR UPDATE`, balanceIds);
  const balances = new Map(locked.map(balance => [balance.id, balance])), versions = new Map<string, bigint>(), totals = { ACCEPTED: 0n, REJECTED: 0n };
  const amounts = new Map<string, { accepted: bigint; rejected: bigint }>();
  for (const link of links) {
    const item = items.find(item => item.movement_id === link.movement_id), from = item && balances.get(String(item.source_balance_id)), to = item && balances.get(String(item.destination_balance_id));
    const validState = link.disposition === "ACCEPTED" ? (prior.gr_item_id ? ["AVAILABLE", "PENDING_HANDOVER"] : ["AVAILABLE"]).includes(to?.availability_state ?? "") : to?.availability_state === "UNVERIFIED";
    if (!item || !from || !to || from.availability_state !== "HOLD" || !validState || documentHash({ ...positionFromBalance(from), availabilityState: to.availability_state }) !== documentHash(positionFromBalance(to)) || from.item_id !== item.item_id || to.item_id !== item.item_id) throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
    if (prior.gr_item_id) {
      if (link.vendor_return_id !== null || from.id !== source.balance_id || item.item_id !== source.item_id) throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
    } else {
      const [returns] = await connection.query<RowDataPacket[]>(`SELECT l.id,l.cycle_item_id,m.destination_balance_id FROM ${p("vnd_wo_vendor_inventory_links")} l JOIN ${w("wh_inventory_movement_items")} m ON m.id=l.movement_item_id WHERE l.id=? AND l.link_type='RETURN' FOR UPDATE`, [link.vendor_return_id]);
      if (!returns[0] || returns[0].cycle_item_id !== prior.wov_cycle_item_id || returns[0].destination_balance_id !== from.id) throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
      const amount = amounts.get(String(link.vendor_return_id)) ?? { accepted: 0n, rejected: 0n };
      if (link.disposition === "ACCEPTED") amount.accepted += q(item.base_qty); else amount.rejected += q(item.base_qty);
      amounts.set(String(link.vendor_return_id), amount);
    }
    totals[link.disposition as "ACCEPTED" | "REJECTED"] += q(item.base_qty);
    for (const [id, value] of [[from.id, item.source_version_after], [to.id, item.destination_version_after]] as const) {
      const version = BigInt(String(value));
      if (version > (versions.get(id) ?? 0n)) versions.set(id, version);
    }
  }
  if (totals.ACCEPTED !== q(prior.accepted_qty) || totals.REJECTED !== q(prior.rejected_qty)) throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
  if (locked.length !== balanceIds.length || locked.some(balance => BigInt(balance.row_version) !== versions.get(balance.id))) throw new PurchaseError("QC_CORRECTION_COORDINATION_REQUIRED");
  return { links, balances, amounts };
}

export async function correctPurchaseInspection(connection: PoolConnection, env: ApiEnv, actor: AuthUser, input: PurchaseQcCorrection) {
  const command = purchaseQcCorrectionSchema.parse(input), c = (table: string) => qualifyTable(env.CORE_DB_NAME, table), p = (table: string) => qualifyTable(env.PURCHASE_DB_NAME, table), w = (table: string) => qualifyTable(env.WAREHOUSE_DB_NAME, table);
  const current = await new MySqlAuthContextRepository(() => connection).findByEmployeeId(actor.employeeId);
  if (!current?.permissions.includes("QC_SUBMIT") || !current.permissions.includes("QC_VALIDATE")) throw new PurchaseError("QC_CORRECTION_FORBIDDEN", 403);
  const [references] = await connection.query<RowDataPacket[]>(`SELECT gr_item_id,wov_cycle_item_id FROM ${c("sm_qc_inspections")} WHERE id=?`, [command.inspectionId]);
  const reference = references[0];
  if (!reference || (command.type === "receipt.correct-inspection" ? !reference.gr_item_id || reference.wov_cycle_item_id : !reference.wov_cycle_item_id || reference.gr_item_id)) throw new PurchaseError("QC_INSPECTION_NOT_FOUND", 404);
  let source: RowDataPacket, assignment: RowDataPacket | undefined, assigned: RowDataPacket | undefined;
  if (reference.gr_item_id) {
    const [rows] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("pur_gr_items")} WHERE id=? FOR UPDATE`, [reference.gr_item_id]);
    if (!rows[0]) throw new PurchaseError("GR_ITEM_NOT_FOUND", 404);
    source = rows[0];
  } else {
    const [context] = await connection.query<RowDataPacket[]>(`SELECT cy.assignment_id,ci.assignment_item_id FROM ${p("vnd_wo_vendor_cycle_items")} ci JOIN ${p("vnd_wo_vendor_cycles")} cy ON cy.id=ci.cycle_id WHERE ci.id=?`, [reference.wov_cycle_item_id]);
    if (!context[0]) throw new PurchaseError("WOV_CYCLE_ITEM_NOT_FOUND", 404);
    const [assignments] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("vnd_wo_vendor_assignments")} WHERE id=? FOR UPDATE`, [context[0].assignment_id]);
    assignment = assignments[0];
    if (!assignment || !["IN_PROGRESS", "COMPLETED"].includes(assignment.status)) throw new PurchaseError("WOV_ASSIGNMENT_NOT_IN_PROGRESS");
    await lockPurchaseApprovalDocument(connection, env, { subjectType: "WOV", subjectId: String(assignment.wov_id) }, current);
    const [assignedItems] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("vnd_wo_vendor_assignment_items")} WHERE id=? FOR UPDATE`, [context[0].assignment_item_id]);
    assigned = assignedItems[0];
    const [cycles] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${p("vnd_wo_vendor_cycle_items")} WHERE id=? FOR UPDATE`, [reference.wov_cycle_item_id]);
    if (!assigned || !cycles[0]) throw new PurchaseError("WOV_CYCLE_ITEM_NOT_FOUND", 404);
    source = cycles[0];
  }
  const version = Number(reference.gr_item_id ? source.document_version : source.qc_version);
  if (version !== command.expectedVersion) throw new PurchaseError("QC_CORRECTION_DOCUMENT_CHANGED");
  const [inspections] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${c("sm_qc_inspections")} WHERE id=? FOR UPDATE`, [command.inspectionId]), prior = inspections[0];
  if (!prior || prior.gr_item_id !== reference.gr_item_id || prior.wov_cycle_item_id !== reference.wov_cycle_item_id) throw new PurchaseError("QC_INSPECTION_NOT_FOUND", 404);
  if (prior.inspector_id === actor.employeeId) throw new PurchaseError("QC_CORRECTION_MAKER_CHECKER_REQUIRED", 403);
  const [later] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${c("sm_qc_inspections")} WHERE supersedes_inspection_id=? LIMIT 1`, [prior.id]);
  if (later.length) throw new PurchaseError("QC_INSPECTION_ALREADY_SUPERSEDED");
  const beforeAccepted = q(prior.accepted_qty), beforeRejected = q(prior.rejected_qty), accepted = q(command.acceptedQty), rejected = q(command.rejectedQty);
  if (accepted + rejected !== beforeAccepted + beforeRejected || accepted + rejected <= 0n) throw new PurchaseError("QC_CORRECTION_TOTAL_MISMATCH", 400);
  const acceptedTotal = q(source.accepted_qty) - beforeAccepted + accepted, rejectedTotal = q(source.rejected_qty) - beforeRejected + rejected;
  if (acceptedTotal < 0n || rejectedTotal < 0n) throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
  if (reference.gr_item_id) {
    if (q(source.handed_qty) > 0n || q(source.accepted_returned_qty) > 0n || q(source.rejected_returned_qty) > 0n) throw new PurchaseError("QC_CORRECTION_COORDINATION_REQUIRED");
    const [ordered] = await connection.query<RowDataPacket[]>(`SELECT item_id FROM ${p("pur_po_revision_items")} WHERE id=?`, [source.po_revision_item_id]);
    if (!ordered[0] || accepted > 0n && ordered[0].item_id !== source.item_id) throw new PurchaseError("GR_WRONG_SKU_ACCEPTANCE_FORBIDDEN");
  } else if (q(source.reworked_qty) > 0n) throw new PurchaseError("QC_CORRECTION_COORDINATION_REQUIRED");
  let postings: InspectionPostingReference[] = [];
  const [existingPostings] = await connection.query<RowDataPacket[]>(`SELECT movement_id FROM ${c("sm_qc_inspection_movements")} WHERE inspection_id=? LIMIT 1`, [prior.id]);
  const stock = Boolean(reference.gr_item_id || existingPostings.length || assignment?.execution_location === "OFF_SITE" && assigned && (await connection.query<RowDataPacket[]>(`SELECT item_id FROM ${p("vnd_wo_vendor_items")} WHERE id=?`, [assigned.wov_item_id]))[0][0]?.item_id);
  if (existingPostings.length && assignment?.execution_location === "ON_SITE") throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
  if (stock) {
    const reversible = await reversiblePostings(connection, env, prior, source);
    if (reference.gr_item_id && [...reversible.balances.values()].some(balance => balance.inventory_item_id) && accepted > 0n && rejected > 0n) throw new PurchaseError("PURCHASE_PHYSICAL_SPLIT_QC_FORBIDDEN", 400);
    for (const link of [...reversible.links].reverse()) await reverseInventory(connection, String(link.movement_id), event(command.businessEventKey, `reverse:${link.movement_id}`), actor.employeeId, env.WAREHOUSE_DB_NAME);
    if (reference.gr_item_id) {
      const [sources] = await connection.query<InventoryBalance[]>(`SELECT * FROM ${w("wh_inventory_balances")} WHERE id=?`, [source.balance_id]);
      const balance = sources[0];
      if (!balance) throw new PurchaseError("INVENTORY_BALANCE_NOT_FOUND", 404);
      for (const [disposition, quantity] of [["ACCEPTED", command.acceptedQty], ["REJECTED", command.rejectedQty]] as const) {
        if (q(quantity) === 0n) continue;
        const posting = await postInventory(connection, { businessEventKey: event(command.businessEventKey, disposition), movementType: "QC_DISPOSITION", items: [{ itemId: String(source.item_id), sourceBalanceId: balance.id, quantity, presenceMove: receiptPresenceMove(balance, quantity), destination: { ...positionFromBalance(balance), availabilityState: disposition === "ACCEPTED" ? "PENDING_HANDOVER" : "UNVERIFIED" } }] }, actor.employeeId, env.WAREHOUSE_DB_NAME, {purchaseSource:true});
        postings.push({ movementId: posting.movementId, disposition });
        if (disposition === "ACCEPTED") source.accepted_balance_id = posting.items[0].destinationBalanceId; else source.rejected_balance_id = posting.items[0].destinationBalanceId;
      }
    } else {
      for (const [returnId, amount] of reversible.amounts) await connection.execute(`UPDATE ${p("vnd_wo_vendor_inventory_links")} SET accepted_balance_id=IF(accepted_qty=? ,NULL,accepted_balance_id),rejected_balance_id=IF(rejected_qty=? ,NULL,rejected_balance_id),accepted_qty=accepted_qty-?,rejected_qty=rejected_qty-? WHERE id=?`, [formatQuantity(amount.accepted), formatQuantity(amount.rejected), formatQuantity(amount.accepted), formatQuantity(amount.rejected), returnId]);
      postings = await inspectWovReturns(connection, env, actor.employeeId, String(source.id), command.acceptedQty, command.rejectedQty, command.businessEventKey,new Map([...reversible.amounts].map(([id,amount])=>[id,amount.accepted+amount.rejected])));
    }
  }
  const inspectionId = await recordPurchaseInspection(connection, env, actor.employeeId, reference.gr_item_id ? { grItemId: String(source.id) } : { cycleItemId: String(source.id) }, command.acceptedQty, command.rejectedQty, command.reason, postings, { supersedesInspectionId: String(prior.id), reason: command.reason });
  if (reference.gr_item_id) await connection.execute(`UPDATE ${p("pur_gr_items")} SET accepted_qty=?,rejected_qty=?,accepted_balance_id=?,rejected_balance_id=?,document_version=document_version+1 WHERE id=?`, [formatQuantity(acceptedTotal), formatQuantity(rejectedTotal), acceptedTotal > 0n ? source.accepted_balance_id : null, rejectedTotal > 0n ? source.rejected_balance_id : null, source.id]);
  else {
    const assignmentAccepted = q(assigned!.accepted_qty) - beforeAccepted + accepted;
    if (assignmentAccepted < 0n || assignmentAccepted > q(assigned!.qty)) throw new PurchaseError("WOV_ACCEPTED_QUANTITY_EXCEEDED");
    await connection.execute(`UPDATE ${p("vnd_wo_vendor_cycle_items")} SET accepted_qty=?,rejected_qty=?,qc_version=qc_version+1 WHERE id=?`, [formatQuantity(acceptedTotal), formatQuantity(rejectedTotal), source.id]);
    await connection.execute(`UPDATE ${p("vnd_wo_vendor_assignment_items")} SET accepted_qty=? WHERE id=?`, [formatQuantity(assignmentAccepted), assigned!.id]);
    const [pending] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${p("vnd_wo_vendor_assignment_items")} WHERE assignment_id=? AND accepted_qty<qty LIMIT 1`, [assignment!.id]);
    await connection.execute(`UPDATE ${p("vnd_wo_vendor_assignments")} SET status=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [pending.length ? "IN_PROGRESS" : "COMPLETED", assignment!.id]);
    const [allPending] = await connection.query<RowDataPacket[]>(`SELECT i.id FROM ${p("vnd_wo_vendor_items")} i WHERE i.wov_id=? AND i.qty>COALESCE((SELECT SUM(a.accepted_qty) FROM ${p("vnd_wo_vendor_assignment_items")} a JOIN ${p("vnd_wo_vendor_assignments")} h ON h.id=a.assignment_id WHERE a.wov_item_id=i.id AND h.status<>'CANCELLED'),0) LIMIT 1`, [assignment!.wov_id]);
    await connection.execute(`UPDATE ${p("vnd_wo_vendor")} SET status=? WHERE id=?`, [!allPending.length ? "RECEIVED" : rejectedTotal > 0n ? "REWORK_VENDOR" : "PROSES_VENDOR", assignment!.wov_id]);
    if (!allPending.length) await connection.execute(`UPDATE ${p("vnd_wo_vendor_pic_assignments")} SET ended_at=UTC_TIMESTAMP(3) WHERE wov_id=? AND ended_at IS NULL`, [assignment!.wov_id]);
  }
  const result = { id: String(source.id), status: "CORRECTED", version: version + 1, inspectionId };
  await insertAuditLog(connection, env.CORE_DB_NAME, env.AUDIT_DB_NAME, { actorId: actor.employeeId, actorName: current.fullName, action: command.type, module: "sm_qc_inspections", recordId: inspectionId, oldValue: { inspectionId: prior.id, acceptedQty: String(prior.accepted_qty), rejectedQty: String(prior.rejected_qty), inspectorId: prior.inspector_id }, newValue: { ...result, supersedesInspectionId: prior.id, acceptedQty: command.acceptedQty, rejectedQty: command.rejectedQty, reason: command.reason } });
  await emitTransactionEvent(connection, env, { eventType: "qc.corrected", aggregateReference: inspectionId, aggregateVersion: result.version, payload: { ...result, supersedesInspectionId: prior.id, actorId: actor.employeeId } });
  return result;
}
