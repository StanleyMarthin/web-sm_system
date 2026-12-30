import { randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { RowDataPacket } from "mysql2/promise";
import { purchaseReferenceKeys } from "@smsystem/contracts/purchase-references";
import type { ApiEnv } from "@/config/env";
import { DefaultPurchaseReferenceService } from "@/services/purchase/purchase-reference.service";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { ApprovalCoordinator } from "@/services/approval/approval.service";
import { createPurchaseApprovalAdapters } from "@/services/purchase/purchase-approval";
import { documentHash } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { commandIdentity } from "../../../../tools/acceptance/warehouse-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
const permissions = ["PURCHASE_VIEW", "PURCHASE_ORDER", "PURCHASE_VENDOR_MANAGE", "PURCHASE_RECEIVE", "PURCHASE_HANDOVER", "QC_SUBMIT", "SYNTHETIC_PURCHASE_REFERENCE_CHECK"];

actual("Purchase references: SKU beyond 2000 remains selectable by literal alias, code and part number", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createOperationalFixture(pool, permissions), service = new DefaultPurchaseReferenceService(pool, env), marker = randomUUID();
    const preceding = Array.from({ length: 2001 }, () => randomUUID());
    await pool.query(`INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,is_active) VALUES ${preceding.map(() => "(?,?,?,'TOOLS','pcs',1)").join(",")}`, preceding.flatMap(id => [id, `PUR-REF-${id}`, `AAA ${marker}`]));
    await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_name=?,part_number=? WHERE id=?", [`ZZZ ${marker}`, `PN-${marker}`, f.inventory.itemId]);
    const alias = `Purchasing %_=${marker}`;
    await pool.execute("INSERT INTO sms_warehouse.wh_item_aliases(item_id,alias,source) VALUES (?,?,'MANUAL')", [f.inventory.itemId, alias]);
    const workspace = await new PurchaseService(pool, env).workspace(f.actors.KD, "orders");
    const sorted=await new PurchaseService(pool,env).workspace(f.actors.KD,"vendors",{search:"unmatched-%_="+marker,sortBy:"title",sortDirection:"desc",limit:1,offset:1});
    expect(sorted.rows).toEqual([]);expect(sorted.meta?.total).toBe(0);
    expect(workspace.references.items.some(row => row.id === f.inventory.itemId)).toBe(false);
    expect(workspace.meta?.truncatedReferences.includes("items")).toBe(true);
    for (const search of [alias, `PN-${marker}`, `QA-${f.inventory.itemId}`]) {
      const result = await service.read({ reference: "items", search }, f.actors.OP);
      expect(result.rows.map(row => row.id)).toEqual([f.inventory.itemId]);
      expect(result.meta.total).toBe(1);
      expect(result.rows[0]).toMatchObject({ uom: "pcs",trackingPolicy:"QUANTITY" });
    }
    const page = await service.read({ reference: "items", search: marker, offset: 2000, limit: 25 }, f.actors.QA);
    expect(page.rows.length).toBe(2);
    expect(page.rows.some(row => row.id === f.inventory.itemId)).toBe(true);
    expect(page.meta).toEqual({ offset: 2000, limit: 25, total: 2002, hasMoreRows: false });
    const empty = await service.read({ reference: "items", search: marker, offset: 3000 }, f.actors.QA);
    expect(empty.rows).toEqual([]);
    expect(empty.meta.total).toBe(2002);
    await rejects(service.read({ reference: "items" }, { ...f.actors.OP, permissions: [] }), /FORBIDDEN/u);
  });
});

actual("Purchase references: old canonical PR and precise PO allocations survive paging across responsibility scopes", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createOperationalFixture(pool, permissions), reference = new DefaultPurchaseReferenceService(pool, env), service = new PurchaseService(pool, env);
    const pr = await f.create(f.actors.KD), marker = randomUUID();
    const ids = Array.from({ length: 1001 }, () => randomUUID());
    await pool.query(`INSERT INTO sms_purchase.pur_pr_header(id,pr_number,requested_by,requested_by_name,division_name,status,document_version,created_at) VALUES ${ids.map(() => "(?,?,?,'Synthetic reference requester','SYNTHETIC','OPEN',1,'2000-01-01')").join(",")}`, ids.flatMap(id => [id, `POLD-${id}`, f.actors.KD.employeeId]));
    await pool.execute("UPDATE sms_purchase.pur_pr_header SET created_at='1999-01-01' WHERE id=?", [pr.prId]);
    const adapters = createPurchaseApprovalAdapters(env), approvals = new ApprovalCoordinator(adapters, pool, async () => redis, env);
    const run = await approvals.start({ subjectType: "PR", subjectId: pr.prId }, f.actors.KD);
    await approvals.decide(run.runKey, f.actors.KP, "APPROVED");
    await approvals.decide(run.runKey, f.actors.PM, "APPROVED");
    await service.execute(f.actors.KD_PURCHASE, { ...commandIdentity(), type: "request.accept", subjectType: "PR", subjectId: pr.prId, expectedVersion: 1 });
    const [prItems] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?", [pr.prId]);
    const vendor = await service.execute(f.actors.KD, { ...commandIdentity(), type: "vendor.save", code: `PREF-${marker}`, name: "Synthetic reference vendor", active: true });
    const order = await service.execute(f.actors.KD, { ...commandIdentity(), type: "order.create", vendorId: vendor.id, currency: "IDR", method: "NORMAL", items: [{ itemId: f.inventory.itemId, qty: "0.123456", unitPrice: "9.876543", uom: "pcs", allocations: [{ prItemId: String(prItems[0]!.id), qty: "0.123456" }] }] });
    const workspace = await service.workspace(f.actors.KD, "orders");
    expect(workspace.references.requests.some(row => row.id === pr.prId)).toBe(false);
    await pool.execute("UPDATE sms_purchase.pur_pr_items SET updated_at='1998-01-01' WHERE pr_id=?",[pr.prId]);
    const [rank]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_pr_items i WHERE i.updated_at>'1998-01-01' OR (i.updated_at='1998-01-01' AND i.id<?)",[prItems[0].id]);
    const lastPage=await service.workspace(f.actors.KD,"requests",{offset:Math.floor(Number(rank[0].n)/25)*25,limit:25,sortBy:"updatedAt",sortDirection:"desc"});
    expect(lastPage.rows.some(row=>row.subjectId===pr.prId)).toBe(true);
    expect(lastPage.references.requests.find(row=>row.id===pr.prId)).toMatchObject({version:1,receivedBy:f.actors.KD_PURCHASE.employeeId,approvalDecision:"APPROVED"});
    const old = await reference.read({ reference: "requests", search: pr.prId }, f.actors.STAFF_GUDANG);
    expect(old.rows.map(row => row.id)).toEqual([pr.prId]);
    expect(old.rows[0]).toMatchObject({ version: 1, receivedBy: f.actors.KD_PURCHASE.employeeId, approvalDecision: "APPROVED" });
    const items = await reference.read({ reference: "orderItems", search: order.id }, f.actors.STAFF_GUDANG);
    expect(items.rows.length).toBe(1);
    expect(items.rows[0]).toMatchObject({ poId: order.id, qty: "0.123456", unitPrice: "9.876543", allocations: [{ prItemId: String(prItems[0]!.id), qty: "0.123456" }] });
    const cached = workspace.references.orderItems.find(row => row.poId === order.id)!;
    expect(items.rows[0]).toEqual(cached);
    const parent = await reference.read({ reference: "orderItems", parentId: order.id }, f.actors.STAFF_GUDANG);
    expect(parent.rows).toEqual(items.rows);
    const different = await reference.read({ reference: "orderItems", parentId: randomUUID() }, f.actors.STAFF_GUDANG);
    expect(different.rows).toEqual([]);
    const [orderRows] = await pool.query<RowDataPacket[]>("SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?", [order.id]);
    const policy = { version: "synthetic-purchase-reference-commercial-check", makerChecker: true, stages: [{ code: "SYNTHETIC_PURCHASE_REFERENCE_CHECK", permission: "SYNTHETIC_PURCHASE_REFERENCE_CHECK", roleIds: [], employeeIds: [f.actors.QA.employeeId], requiredCount: 1 }] };
    adapters.PO_REVISION!.policy = async () => ({ ...policy, hash: documentHash(policy) });
    const poRun = await approvals.start({ subjectType: "PO_REVISION", subjectId: String(orderRows[0]!.pending_revision_id) }, f.actors.KD);
    const approved = await approvals.decide(poRun.runKey, f.actors.QA, "APPROVED");
    await service.execute(f.actors.KD, { ...commandIdentity(), type: "order.number", poId: order.id, poNumber: `PREF-${order.id}` });
    await service.execute(f.actors.KD, { ...commandIdentity(), type: "order.release", poId: order.id, expectedVersion: 1, approvalResultId: approved.resultId! });
    await service.execute(f.actors.QA, { ...commandIdentity(), type: "order.purchase", poId: order.id, expectedVersion: 1, purchasedAt: new Date().toISOString() });
    const receipt = await service.execute(f.actors.KD, { ...commandIdentity(), type: "receipt.create", poId: order.id, items: [{ poItemId: parent.rows[0]!.id, qty: "0.123456", locationId: f.inventory.first.locationId, ownerPartyId: f.inventory.ownerPartyId, custodianPartyId: null, conditionCode: "GOOD" }] });
    const [received] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?", [receipt.id]);
    const grItemId = String(received[0]!.id);
    await service.execute(f.actors.QA, { ...commandIdentity(), type: "receipt.inspect", grItemId, acceptedQty: "0.100000", rejectedQty: "0.023456", notes: null });
    const custodian = randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic purchasing return source',1)", [custodian, f.actors.OP.employeeId]);
    await service.execute(f.actors.KD, { ...commandIdentity(), type: "handover.create", recipientEmployeeId: f.actors.OP.employeeId, items: [{ grItemId, qty: "0.040000", locationId: f.inventory.second.locationId, custodianPartyId: custodian }] });
    const [gr] = await pool.query<RowDataPacket[]>("SELECT accepted_balance_id,rejected_balance_id FROM sms_purchase.pur_gr_items WHERE id=?", [grItemId]);
    const [handed] = await pool.query<RowDataPacket[]>("SELECT DISTINCT m.destination_balance_id id FROM sms_purchase.pur_handover_items h JOIN sms_warehouse.wh_inventory_movement_items m ON m.id=h.movement_item_id WHERE h.gr_item_id=?", [grItemId]);
    const accepted = await reference.read({ reference: "returnSources", parentId: grItemId, disposition: "ACCEPTED" }, f.actors.STAFF_GUDANG);
    expect(new Set(accepted.rows.map(row => row.id))).toEqual(new Set([String(gr[0]!.accepted_balance_id), String(handed[0]!.id)]));
    expect(accepted.meta.total).toBe(2);
    const rejected = await reference.read({ reference: "returnSources", parentId: grItemId, disposition: "REJECTED" }, f.actors.STAFF_GUDANG);
    expect(rejected.rows.map(row => row.id)).toEqual([String(gr[0]!.rejected_balance_id)]);
    expect(rejected.rows[0]).toMatchObject({ grItemId, disposition: "REJECTED", quantity: "0.023456" });
    const unrelated = await reference.read({ reference: "returnSources", parentId: randomUUID() }, f.actors.STAFF_GUDANG);
    expect(unrelated.rows).toEqual([]);
    for (const key of purchaseReferenceKeys) {
      const page = await reference.read({ reference: key,...(["wovPositions","wovDispatches","wovRejectedReturns","vendorCustodians","wovCycleItems"].includes(key)?{parentId:"unmatched-assignment-item"}:{}), search: `unmatched-${marker}`, limit: 1 }, f.actors.QA);
      expect(page.rows).toEqual([]);
      expect(page.meta.total).toBe(0);
    }
  });
});
