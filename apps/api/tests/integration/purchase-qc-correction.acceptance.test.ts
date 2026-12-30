import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { MySqlVendorRepository } from "@/repositories/vendor/vendor.repo";
import { ApprovalCoordinator, type ApprovalRedis } from "@/services/approval/approval.service";
import { createPurchaseApprovalAdapters } from "@/services/purchase/purchase-approval";
import { documentHash } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { executeInventory } from "../../../../tools/acceptance/inventory-fixture";
import { purchaseQcCorrectionSchema, type PurchaseQcCorrection } from "../../../../packages/contracts/src/purchase/qc-correction";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
const rows = async (pool: Pool, sql: string, values: unknown[] = []) => (await pool.query<RowDataPacket[]>(sql, values))[0];

test("QC correction contract rejects actor injection, missing reason, fractional versions and signed quantities", () => {
  const input = { ...keys(), type: "receipt.correct-inspection", inspectionId: randomUUID(), expectedVersion: 2, acceptedQty: "1.000001", rejectedQty: "0", reason: "Correct recorded disposition" };
  expect(purchaseQcCorrectionSchema.parse(input).acceptedQty).toBe("1.000001");
  for (const changed of [{ ...input, userId: "forged" }, { ...input, reason: " " }, { ...input, expectedVersion: 1.5 }, { ...input, acceptedQty: "-1" }]) expect(() => purchaseQcCorrectionSchema.parse(changed)).toThrow();
});

async function fixture(pool: Pool, redis: ApprovalRedis, physical = false) {
  const op = await createOperationalFixture(pool, ["PURCHASE_VIEW", "PURCHASE_ORDER", "PURCHASE_RECEIVE", "PURCHASE_HANDOVER", "PURCHASE_RETURN", "PURCHASE_VENDOR_MANAGE", "PURCHASE_WOV_MANAGE", "PURCHASE_ACCEPT", "PURCHASE_ASSIGN", "QC_SUBMIT", "QC_VALIDATE", "SYNTHETIC_QC_CORRECTION"]);
  const maker = op.actors.KD, inspector = op.actors.QA, corrector = op.actors.KP, service = new PurchaseService(pool, env);
  if (physical) await pool.execute("UPDATE sms_warehouse.wh_item_master SET tracking_policy='INDIVIDUAL' WHERE id=?", [op.inventory.itemId]);
  const vendor = await service.execute(maker, { ...keys(), type: "vendor.save", code: `SYN-QCC-${randomUUID()}`, name: "Synthetic correction vendor", active: true });
  const adapters = createPurchaseApprovalAdapters(env), approvals = new ApprovalCoordinator(adapters, pool, async () => redis, env);
  for (const subjectType of ["PO_REVISION", "WOV_ASSIGNMENT"] as const) adapters[subjectType]!.policy = async () => {
    const base = { version: "synthetic-qc-correction-v1", makerChecker: true, stages: [{ code: "SYNTHETIC_QC_CORRECTION", permission: "SYNTHETIC_QC_CORRECTION", roleIds: [], employeeIds: [inspector.employeeId], requiredCount: 1 }] };
    return { ...base, hash: documentHash(base) };
  };
  const approve = async (subjectType: "PO_REVISION" | "WOV_ASSIGNMENT", subjectId: string) => {
    const run = await approvals.start({ subjectType, subjectId }, maker);
    return approvals.decide(run.runKey, inspector, "APPROVED");
  };
  const correct = (input: PurchaseQcCorrection, actor: AuthUser = corrector, selectedPool: Pick<Pool, "getConnection"> = pool) => {
    return new PurchaseService(selectedPool as Pool, env).execute(actor, purchaseQcCorrectionSchema.parse(input));
  };
  const receipt = async () => {
    const quantity = physical ? "1" : "4";
    const order = await service.execute(maker, { ...keys(), type: "order.create", vendorId: vendor.id, currency: "IDR", method: "NORMAL", items: [{ itemId: op.inventory.itemId, qty: quantity, unitPrice: "100", uom: "pcs", allocations: [] }] });
    const pending = (await rows(pool, "SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?", [order.id]))[0];
    const approved = await approve("PO_REVISION", String(pending.pending_revision_id));
    await service.execute(maker, { ...keys(), type: "order.number", poId: order.id, poNumber: `SYN-QCC-${order.id}` });
    await service.execute(maker, { ...keys(), type: "order.release", poId: order.id, expectedVersion: 1, approvalResultId: approved.resultId! });
    await service.execute(maker, { ...keys(), type: "order.purchase", poId: order.id, expectedVersion: 1, purchasedAt: new Date().toISOString() });
    const [line] = await rows(pool, "SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?", [order.id]);
    const gr = await service.execute(maker, { ...keys(), type: "receipt.create", poId: order.id, items: [{ poItemId: String(line.id), qty: quantity, locationId: op.inventory.first.locationId, ownerPartyId: op.inventory.ownerPartyId, custodianPartyId: null, conditionCode: "GOOD", ...(physical ? { physicalItems: [{ itemType: "INDIVIDUAL", quantity: "1", serialNumber: `SYN-QCC-${randomUUID()}` }] } : {}) }] });
    const [item] = await rows(pool, "SELECT * FROM sms_purchase.pur_gr_items WHERE gr_id=?", [gr.id]);
    await service.execute(inspector, { ...keys(), type: "receipt.inspect", grItemId: String(item.id), acceptedQty: physical ? "1" : "3", rejectedQty: physical ? "0" : "1", notes: "Synthetic original inspection retained" });
    const [inspection] = await rows(pool, "SELECT * FROM sms_db.sm_qc_inspections WHERE gr_item_id=? AND supersedes_inspection_id IS NULL", [item.id]);
    const command = { ...keys(), type: "receipt.correct-inspection" as const, inspectionId: String(inspection.id), expectedVersion: 2, acceptedQty: physical ? "0" : "2", rejectedQty: physical ? "1" : "2", reason: "Synthetic checker corrects recorded disposition" };
    return { item, inspection, command };
  };
  const wov = async (executionLocation: "ON_SITE" | "OFF_SITE" = "OFF_SITE", options: {pendingPhysicalReturn?:boolean;secondAssignment?:boolean} = {}) => {
    const created = await new MySqlVendorRepository(() => pool, env).create({ actorId: maker.employeeId, actorName: maker.fullName, divisionName: "SYNTHETIC", scope: maker.scope }, { ...keys(), carId: op.carId, targetDivisionId: op.divisionId, coreId: null, prId: null, vendorId: vendor.id, vendorName: "Synthetic correction vendor", picVendor: null, itemName: null, quantity: null, uom: null, goodsConditionOut: null, targetDateReturn: null, estimatedCost: null, remarks: null, items: [{ masterItemId: op.inventory.itemId, itemName: "Synthetic correction work", quantity: options.secondAssignment?4:2, uom: "pcs", goodsConditionOut: null, estimatedCost: null }] });
    const run = await approvals.start({ subjectType: "WOV", subjectId: created.wovId }, maker);
    await approvals.decide(run.runKey, op.actors.KP, "APPROVED"); await approvals.decide(run.runKey, op.actors.PM, "APPROVED");
    await service.execute(op.actors.KD_PURCHASE, { ...keys(), type: "request.accept", subjectType: "WOV", subjectId: created.wovId, expectedVersion: 1 });
    const [wovItem] = await rows(pool, "SELECT id FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?", [created.wovId]);
    const assigned = await service.execute(maker, { ...keys(), type: "wov.assign", wovId: created.wovId, vendorId: vendor.id, executionLocation, scopeDescription: "Synthetic correction scope", agreedAmount: "100.0000", currencyCode: "IDR", items: [{ wovItemId: String(wovItem.id), qty: "2" }] });
    const proof = await approve("WOV_ASSIGNMENT", assigned.id);
    await service.execute(maker, { ...keys(), type: "wov.release", assignmentId: assigned.id, expectedVersion: 1, approvalResultId: proof.resultId! });
    const [assignedItem] = await rows(pool, "SELECT id FROM sms_purchase.vnd_wo_vendor_assignment_items WHERE assignment_id=?", [assigned.id]);
    let dispatchId: string | undefined, secondDispatchId:string|undefined, inspectedPhysicalId:string|undefined, pendingPhysicalId:string|undefined;
    if (executionLocation === "OFF_SITE") {
      const party = randomUUID(); await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,vendor_id,name,is_active) VALUES (?,'VENDOR',?,'Synthetic correction custody',1)", [party, vendor.id]);
      if(options.pendingPhysicalReturn){
        for(let n=0;n<2;n++){
          const physicalId=randomUUID();
          await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items(id,item_id,item_type,serial_number) VALUES (?,?,'INDIVIDUAL',?)",[physicalId,op.inventory.itemId,`SYN-QCC-${physicalId}`]);
          const opening=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:op.inventory.itemId,quantity:"1",presenceMove:true,destination:{...op.inventory.first,inventoryItemId:physicalId}}]});
          const dispatch=await service.execute(maker,{...keys(),type:"wov.dispatch",assignmentItemId:String(assignedItem.id),sourceBalanceId:opening.items[0].destinationBalanceId!,locationId:op.inventory.second.locationId,vendorCustodianPartyId:party,qty:"1"});
          if(n===0){dispatchId=dispatch.id;inspectedPhysicalId=physicalId;}else{secondDispatchId=dispatch.id;pendingPhysicalId=physicalId;}
        }
      }else{
        const dispatch = await service.execute(maker, { ...keys(), type: "wov.dispatch", assignmentItemId: String(assignedItem.id), sourceBalanceId: op.inventory.firstBalanceId, locationId: op.inventory.second.locationId, vendorCustodianPartyId: party, qty: "2" }); dispatchId = dispatch.id;
      }
    }
    const cycle = await service.execute(maker, { ...keys(), type: "wov.cycle", assignmentId: assigned.id, cycleType: "INITIAL", items: [{ assignmentItemId: String(assignedItem.id), qty: "2", rejectedCycleItemId: null }] });
    const [cycleItem] = await rows(pool, "SELECT id FROM sms_purchase.vnd_wo_vendor_cycle_items WHERE cycle_id=?", [cycle.id]);
    let inspectedReturnId:string|undefined,pendingReturnId:string|undefined;
    if (dispatchId) for (let n = 0; n < (options.pendingPhysicalReturn?1:2); n++){const returned=await service.execute(maker, { ...keys(), type: "wov.return", dispatchId, cycleItemId: String(cycleItem.id), locationId: op.inventory.first.locationId, qty: "1" });inspectedReturnId=returned.id;}
    await service.execute(inspector, { ...keys(), type: "wov.inspect", cycleItemId: String(cycleItem.id), acceptedQty: options.pendingPhysicalReturn?"0":"1", rejectedQty: "1", notes: "Synthetic vendor result to correct" });
    if(secondDispatchId){
      const returned=await service.execute(maker,{...keys(),type:"wov.return",dispatchId:secondDispatchId,cycleItemId:String(cycleItem.id),locationId:op.inventory.first.locationId,qty:"1"});
      pendingReturnId=`00000000-${randomUUID().slice(9)}`;
      await pool.execute("UPDATE sms_purchase.vnd_wo_vendor_inventory_links SET id=? WHERE id=?",[pendingReturnId,returned.id]);
      expect(pendingReturnId<inspectedReturnId!).toBe(true);
    }
    let secondCycleItemId:string|undefined;
    if(options.secondAssignment){
      const second=await service.execute(maker,{...keys(),type:"wov.assign",wovId:created.wovId,vendorId:vendor.id,executionLocation:"ON_SITE",scopeDescription:"Synthetic concurrent second scope",agreedAmount:"100",currencyCode:"IDR",items:[{wovItemId:String(wovItem.id),qty:"2"}]});
      const proof=await approve("WOV_ASSIGNMENT",second.id);
      await service.execute(maker,{...keys(),type:"wov.release",assignmentId:second.id,expectedVersion:1,approvalResultId:proof.resultId!});
      const [secondItem]=await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_assignment_items WHERE assignment_id=?",[second.id]);
      const secondCycle=await service.execute(maker,{...keys(),type:"wov.cycle",assignmentId:second.id,cycleType:"INITIAL",items:[{assignmentItemId:String(secondItem.id),qty:"2",rejectedCycleItemId:null}]});
      secondCycleItemId=String((await rows(pool,"SELECT id FROM sms_purchase.vnd_wo_vendor_cycle_items WHERE cycle_id=?",[secondCycle.id]))[0].id);
    }
    const [inspection] = await rows(pool, "SELECT * FROM sms_db.sm_qc_inspections WHERE wov_cycle_item_id=? AND supersedes_inspection_id IS NULL", [cycleItem.id]);
    const command = { ...keys(), type: "wov.correct-inspection" as const, inspectionId: String(inspection.id), expectedVersion: 2, acceptedQty: options.pendingPhysicalReturn?"1":"2", rejectedQty: "0", reason: "Synthetic independent checker corrects vendor result" };
    return { inspection, command, cycleItemId: String(cycleItem.id), assignmentId: assigned.id, assignmentItemId: String(assignedItem.id), wovId: created.wovId,inspectedPhysicalId,pendingPhysicalId,inspectedReturnId,pendingReturnId,secondCycleItemId };
  };
  return { op, maker, inspector, corrector, service, correct, receipt, wov };
}

actual("QC correction: immutable GR history, same-total disposition and concurrent replay reconcile one canonical correction", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis), gr = await f.receipt();
    const results = await Promise.all(Array.from({ length: 5 }, () => f.correct({ ...gr.command, operationKey: keys().operationKey })));
    expect(new Set(results.map(result => result.inspectionId)).size).toBe(1);
    expect(await f.correct(gr.command)).toEqual(results[0]);
    expect((await rows(pool, "SELECT accepted_qty,rejected_qty,inspector_id,qc_notes,supersedes_inspection_id FROM sms_db.sm_qc_inspections WHERE id=?", [gr.inspection.id]))[0]).toMatchObject({ accepted_qty: "3.000000", rejected_qty: "1.000000", inspector_id: f.inspector.employeeId, qc_notes: "Synthetic original inspection retained", supersedes_inspection_id: null });
    expect((await rows(pool, "SELECT accepted_qty,rejected_qty,document_version FROM sms_purchase.pur_gr_items WHERE id=?", [gr.item.id]))[0]).toMatchObject({ accepted_qty: "2.000000", rejected_qty: "2.000000", document_version: 3 });
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_qc_inspections WHERE supersedes_inspection_id=?", [gr.inspection.id]))[0].n)).toBe(1);
    const detail=await f.service.detail({section:"receiving",id:String(gr.item.gr_id)},f.corrector);
    expect(detail.history.total).toBe(2);
    expect(detail.history.rows.find(row=>row.inspectionId===gr.inspection.id)?.status).toBe("SUPERSEDED");
    expect(detail.history.rows.find(row=>row.inspectionId===results[0].inspectionId)).toMatchObject({status:"CURRENT",sourceVersion:3,type:"QC_CORRECTION",correctionReason:gr.command.reason,supersedesInspectionId:gr.inspection.id,acceptedQty:"2.000000",rejectedQty:"2.000000"});

    const [balances] = await rows(pool, "SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE item_id=?", [f.op.inventory.itemId]);
    expect(balances.qty).toBe("24.000000");
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements r JOIN sms_db.sm_qc_inspection_movements l ON l.movement_id=r.reverses_movement_id WHERE l.inspection_id=?", [gr.inspection.id]))[0].n)).toBe(2);
    await rejects(f.correct({ ...gr.command, ...keys(), expectedVersion: 3 }), /QC_INSPECTION_ALREADY_SUPERSEDED/u);
    const competing = await f.receipt();
    const raced = await Promise.allSettled([f.correct({ ...competing.command, ...keys() }), f.correct({ ...competing.command, ...keys() })]);
    expect(raced.filter(result => result.status === "fulfilled").length).toBe(1);
    expect(raced.filter(result => result.status === "rejected").length).toBe(1);
  });
});

actual("QC correction: maker-checker, revoked permission, stale version, wrong subject and changed totals cannot alter QC or stock", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis), gr = await f.receipt();
    await rejects(f.correct(gr.command, f.inspector), /QC_CORRECTION_MAKER_CHECKER_REQUIRED/u);
    await rejects(f.correct({ ...gr.command, ...keys(), expectedVersion: 1 }), /QC_CORRECTION_DOCUMENT_CHANGED/u);
    await rejects(f.correct({ ...gr.command, ...keys(), acceptedQty: "1" }), /QC_CORRECTION_TOTAL_MISMATCH/u);
    await rejects(f.correct({ ...gr.command, ...keys(), type: "wov.correct-inspection" }), /QC_INSPECTION_NOT_FOUND/u);
    await pool.execute("DELETE rp FROM sms_db.sys_role_permissions rp JOIN sms_db.sys_permissions p ON p.id=rp.permission_id WHERE rp.role_id=? AND p.permission_code='QC_VALIDATE'", [f.corrector.roleId]);
    try { await rejects(f.correct({ ...gr.command, ...keys() }, f.corrector), /QC_CORRECTION_FORBIDDEN/u); }
    finally { await pool.execute("INSERT IGNORE INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code='QC_VALIDATE'", [f.corrector.roleId]); }
    expect((await rows(pool, "SELECT accepted_qty,rejected_qty,document_version FROM sms_purchase.pur_gr_items WHERE id=?", [gr.item.id]))[0]).toMatchObject({ accepted_qty: "3.000000", rejected_qty: "1.000000", document_version: 2 });
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_qc_inspections WHERE supersedes_inspection_id=?", [gr.inspection.id]))[0].n)).toBe(0);
  });
});

actual("QC correction: downstream stock movement and handed quantity require coordinated correction instead of another receipt's pooled stock", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis), gr = await f.receipt();
    const party = randomUUID(); await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic correction recipient',1)", [party, f.maker.employeeId]);
    await f.service.execute(f.maker, { ...keys(), type: "handover.create", recipientEmployeeId: f.maker.employeeId, items: [{ grItemId: String(gr.item.id), qty: "1", locationId: f.op.inventory.second.locationId, custodianPartyId: party }] });
    await rejects(f.correct(gr.command), /QC_CORRECTION_COORDINATION_REQUIRED/u);
    const second = await f.receipt();
    const [position] = await rows(pool, "SELECT accepted_balance_id FROM sms_purchase.pur_gr_items WHERE id=?", [second.item.id]);
    await rejects(executeInventory(pool, { businessEventKey: keys().businessEventKey, movementType: "TRANSFER", items: [{ itemId: f.op.inventory.itemId, sourceBalanceId: String(position.accepted_balance_id), quantity: "1", destination: f.op.inventory.second }] }), /INVENTORY_HANDOVER_REQUIRED/u);
    await f.receipt();
    await rejects(f.correct(second.command), /QC_CORRECTION_COORDINATION_REQUIRED/u);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_qc_inspections WHERE supersedes_inspection_id IN (?,?)", [gr.inspection.id, second.inspection.id]))[0].n)).toBe(0);
  });
});

actual("QC correction: missing or mismatched historical movement lineage fails closed without inventing a posting", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis), gr = await f.receipt();
    const links = await rows(pool, "SELECT * FROM sms_db.sm_qc_inspection_movements WHERE inspection_id=? ORDER BY movement_id", [gr.inspection.id]);
    await pool.execute("DELETE FROM sms_db.sm_qc_inspection_movements WHERE inspection_id=?", [gr.inspection.id]);
    try { await rejects(f.correct(gr.command), /QC_CORRECTION_LINEAGE_REQUIRED/u); }
    finally { for (const link of links) await pool.execute("INSERT INTO sms_db.sm_qc_inspection_movements(inspection_id,movement_id,disposition,vendor_return_id) VALUES (?,?,?,?)", [link.inspection_id, link.movement_id, link.disposition, link.vendor_return_id]); }
    await pool.execute("UPDATE sms_db.sm_qc_inspection_movements SET disposition=IF(disposition='ACCEPTED','REJECTED','ACCEPTED') WHERE inspection_id=?", [gr.inspection.id]);
    try { await rejects(f.correct({ ...gr.command, ...keys() }), /QC_CORRECTION_LINEAGE_INVALID/u); }
    finally { for (const link of links) await pool.execute("UPDATE sms_db.sm_qc_inspection_movements SET disposition=? WHERE inspection_id=? AND movement_id=?", [link.disposition, link.inspection_id, link.movement_id]); }
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_qc_inspections WHERE supersedes_inspection_id=?", [gr.inspection.id]))[0].n)).toBe(0);
  });
});

actual("QC correction: physical identity stays whole and an independent corrected inspection has one active presence", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis, true), gr = await f.receipt();
    await rejects(f.correct({ ...gr.command, ...keys(), acceptedQty: "0.5", rejectedQty: "0.5" }), /PURCHASE_PHYSICAL_SPLIT_QC_FORBIDDEN/u);
    await f.correct(gr.command);
    const active = await rows(pool, "SELECT b.qty,b.availability_state,b.presence_active FROM sms_warehouse.wh_inventory_balances b JOIN sms_warehouse.wh_inventory_balances origin ON origin.inventory_item_id=b.inventory_item_id WHERE origin.id=? AND b.presence_active=1", [gr.item.balance_id]);
    expect(active.length).toBe(1); expect(active[0]).toMatchObject({ qty: "1.000000", availability_state: "UNVERIFIED", presence_active: 1 });
  });
});

actual("QC correction: a commit failure rolls back reversal, new inspection, projections, audit and outbox", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis), gr = await f.receipt();
    const before = await rows(pool, "SELECT id,qty,row_version FROM sms_warehouse.wh_inventory_balances WHERE item_id=? ORDER BY id", [f.op.inventory.itemId]);
    const [eventsBefore] = await rows(pool, "SELECT (SELECT COUNT(*) FROM sms_log.log_audit_trails WHERE performed_by=?) audits,(SELECT COUNT(*) FROM sms_db.sm_transaction_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.actorId'))=?) outbox", [f.corrector.employeeId, f.corrector.employeeId]);
    const failing = { async getConnection() { const connection = await pool.getConnection(); return new Proxy(connection, { get(target, property) { if (property === "commit") return async () => { throw new Error("SYNTHETIC_QC_CORRECTION_COMMIT_FAILURE"); }; const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value; } }); } };
    await rejects(f.correct(gr.command, f.corrector, failing), /SYNTHETIC_QC_CORRECTION_COMMIT_FAILURE/u);
    expect(await rows(pool, "SELECT id,qty,row_version FROM sms_warehouse.wh_inventory_balances WHERE item_id=? ORDER BY id", [f.op.inventory.itemId])).toEqual(before);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [gr.command.businessEventKey]))[0].n)).toBe(0);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_qc_inspections WHERE supersedes_inspection_id=?", [gr.inspection.id]))[0].n)).toBe(0);
    expect((await rows(pool, "SELECT (SELECT COUNT(*) FROM sms_log.log_audit_trails WHERE performed_by=?) audits,(SELECT COUNT(*) FROM sms_db.sm_transaction_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.actorId'))=?) outbox", [f.corrector.employeeId, f.corrector.employeeId]))[0]).toEqual(eventsBefore);
    expect((await f.correct(gr.command)).status).toBe("CORRECTED");
  });
});

actual("QC correction: off-site multi-return WOV reverses exact linked QC and reuses return counters without duplicate work or stock", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis), work = await f.wov();
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_qc_inspection_movements WHERE inspection_id=? AND vendor_return_id IS NOT NULL", [work.inspection.id]))[0].n)).toBe(2);
    await f.correct(work.command);
    expect((await rows(pool, "SELECT accepted_qty,rejected_qty,qc_version FROM sms_purchase.vnd_wo_vendor_cycle_items WHERE id=?", [work.cycleItemId]))[0]).toMatchObject({ accepted_qty: "2.000000", rejected_qty: "0.000000", qc_version: 3 });
    expect((await rows(pool, "SELECT status FROM sms_purchase.vnd_wo_vendor_assignments WHERE id=?", [work.assignmentId]))[0].status).toBe("COMPLETED");
    expect((await rows(pool, "SELECT status FROM sms_purchase.vnd_wo_vendor WHERE id=?", [work.wovId]))[0].status).toBe("RECEIVED");
    const detail=await f.service.detail({section:"wov",id:work.wovId},f.corrector);
    expect(detail.history.rows.find(row=>row.inspectionId===work.inspection.id)?.status).toBe("SUPERSEDED");
    const correction=detail.history.rows.find(row=>row.type==="QC_CORRECTION");
    expect(correction).toMatchObject({assignmentId:work.assignmentId,status:"CURRENT",sourceVersion:3,acceptedQty:"2.000000",rejectedQty:"0.000000",supersedesInspectionId:work.inspection.id});

    expect((await rows(pool, "SELECT CAST(SUM(accepted_qty) AS CHAR) accepted,CAST(SUM(rejected_qty) AS CHAR) rejected FROM sms_purchase.vnd_wo_vendor_inventory_links WHERE cycle_item_id=?", [work.cycleItemId]))[0]).toMatchObject({ accepted: "2.000000", rejected: "0.000000" });
    expect((await rows(pool, "SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE item_id=?", [f.op.inventory.itemId]))[0].qty).toBe("20.000000");
  });
});

actual("QC correction: on-site WOV can reopen QC completion without posting inventory or recreating its WOV", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis), work = await f.wov("ON_SITE");
    const before = Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements WHERE actor_id=?", [f.corrector.employeeId]))[0].n);
    const completed = await f.correct(work.command);
    const reopen = { ...keys(), type: "wov.correct-inspection" as const, inspectionId: completed.inspectionId!, expectedVersion: 3, acceptedQty: "1", rejectedQty: "1", reason: "Synthetic another checker preserves revision history" };
    await f.correct(reopen, f.inspector);
    expect((await rows(pool, "SELECT status FROM sms_purchase.vnd_wo_vendor_assignments WHERE id=?", [work.assignmentId]))[0].status).toBe("IN_PROGRESS");
    expect((await rows(pool, "SELECT status FROM sms_purchase.vnd_wo_vendor WHERE id=?", [work.wovId]))[0].status).toBe("REWORK_VENDOR");
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements WHERE actor_id=?", [f.corrector.employeeId]))[0].n)).toBe(before);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor WHERE id=?", [work.wovId]))[0].n)).toBe(1);
  });
});

actual("QC correction: later pending physical return cannot replace the identity of the original inspected return",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),work=await f.wov("OFF_SITE",{pendingPhysicalReturn:true});
  const pendingBefore=await rows(pool,"SELECT id,qty,row_version,presence_active,availability_state FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? ORDER BY id",[work.pendingPhysicalId]);
  const correction=await f.correct(work.command);
  expect(await rows(pool,"SELECT id,qty,row_version,presence_active,availability_state FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? ORDER BY id",[work.pendingPhysicalId])).toEqual(pendingBefore);
  const [inspected]=await rows(pool,"SELECT qty,availability_state FROM sms_warehouse.wh_inventory_balances WHERE inventory_item_id=? AND presence_active=1",[work.inspectedPhysicalId]);
  expect(inspected).toMatchObject({qty:"1.000000",availability_state:"AVAILABLE"});
  const linked=await rows(pool,"SELECT vendor_return_id FROM sms_db.sm_qc_inspection_movements WHERE inspection_id=?",[correction.inspectionId]);
  expect(linked.length).toBe(1);expect(linked[0].vendor_return_id).toBe(work.inspectedReturnId);
  expect((await rows(pool,"SELECT accepted_qty,rejected_qty FROM sms_purchase.vnd_wo_vendor_inventory_links WHERE id=?",[work.pendingReturnId]))[0]).toMatchObject({accepted_qty:"0.000000",rejected_qty:"0.000000"});
  expect((await rows(pool,"SELECT accepted_qty,rejected_qty,qc_version FROM sms_purchase.vnd_wo_vendor_cycle_items WHERE id=?",[work.cycleItemId]))[0]).toMatchObject({accepted_qty:"1.000000",rejected_qty:"0.000000",qc_version:3});
 });
});

actual("QC correction: another assignment's concurrent inspection cannot close a WOV whose accepted scope was reopened",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await fixture(pool,redis),work=await f.wov("ON_SITE",{secondAssignment:true});
  await f.service.execute(f.op.actors.KD_PURCHASE,{...keys(),type:"assignment.set",wovId:work.wovId,employeeId:f.op.actors.KD_PURCHASE.employeeId,role:"HUNTER"});
  const first=await f.correct(work.command);
  const reopen={...keys(),type:"wov.correct-inspection" as const,inspectionId:first.inspectionId!,expectedVersion:3,acceptedQty:"1",rejectedQty:"1",reason:"Synthetic reopen concurrently with a distinct assignment"};
  let unlock!:()=>void,correctionReady!:()=>void,normalObserved!:(step:string)=>void;
  const gate=new Promise<void>(resolve=>{unlock=resolve;}),ready=new Promise<void>(resolve=>{correctionReady=resolve;}),observed=new Promise<string>(resolve=>{normalObserved=resolve;});
  const wrapped=(mode:"correction"|"normal")=>({async getConnection(){
   const connection=await pool.getConnection();
   return new Proxy(connection,{get(target,property){
    if(property==="execute")return async(sql:string,...args:unknown[])=>{
     const result=await (target.execute as Function).call(target,sql,...args);
     if(mode==="correction"&&sql.startsWith("UPDATE `sms_purchase`.`vnd_wo_vendor_assignment_items` SET accepted_qty=?")){correctionReady();await gate;}
     return result;
    };
    if(property==="query")return async(sql:string,...args:unknown[])=>{
     if(mode==="normal"&&sql.startsWith("SELECT * FROM `sms_purchase`.`vnd_wo_vendor` WHERE id=? FOR UPDATE"))normalObserved("HEADER_LOCK");
     if(mode==="normal"&&sql.startsWith("SELECT i.id FROM `sms_purchase`.`vnd_wo_vendor_items` i WHERE i.wov_id=?"))normalObserved("COMPLETION_READ");
     return (target.query as Function).call(target,sql,...args);
    };
    const value=Reflect.get(target,property);return typeof value==="function"?value.bind(target):value;
   }}) as PoolConnection;
  }});
  const correction=f.correct(reopen,f.inspector,wrapped("correction"));
  let normal:Promise<unknown>|undefined,firstNormalStep:string|undefined;
  try{
   await Promise.race([ready,correction.then(()=>{throw new Error("CORRECTION_DID_NOT_REOPEN_SCOPE");})]);
   normal=new PurchaseService(wrapped("normal") as Pool,env).execute(f.inspector,{...keys(),type:"wov.inspect",cycleItemId:work.secondCycleItemId!,acceptedQty:"2",rejectedQty:"0",notes:"Synthetic second assignment accepted"});
   firstNormalStep=await Promise.race([observed,normal.then(()=>{throw new Error("NORMAL_QC_DID_NOT_LOCK_HEADER");})]);
  }finally{unlock();await Promise.all([correction,...(normal?[normal]:[])]);}
  expect(firstNormalStep).toBe("HEADER_LOCK");
  expect((await rows(pool,"SELECT accepted_qty FROM sms_purchase.vnd_wo_vendor_assignment_items WHERE id=?",[work.assignmentItemId]))[0].accepted_qty).toBe("1.000000");
  expect((await rows(pool,"SELECT status FROM sms_purchase.vnd_wo_vendor WHERE id=?",[work.wovId]))[0].status==="RECEIVED").toBe(false);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_pic_assignments WHERE wov_id=? AND ended_at IS NULL",[work.wovId]))[0].n)).toBe(1);
 });
});
