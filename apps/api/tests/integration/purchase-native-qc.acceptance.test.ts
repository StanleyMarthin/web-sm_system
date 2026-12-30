import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import type { AuthService } from "@/services/auth/auth.service";
import { MySqlAuthContextRepository } from "@/repositories/auth-context/auth-context.repo";
import { MySqlVendorRepository } from "@/repositories/vendor/vendor.repo";
import { ApprovalCoordinator, type ApprovalRedis } from "@/services/approval/approval.service";
import { createPurchaseApprovalAdapters } from "@/services/purchase/purchase-approval";
import { PurchaseQcService } from "@/services/purchase/purchase-qc.service";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { documentHash } from "@/services/transactions/business-transaction";
import { handleNativeQcRoute } from "@/routes/native/native-qc.routes";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
const rows = async (pool: Pool, sql: string, values: unknown[] = []) => (await pool.query<RowDataPacket[]>(sql, values))[0];

async function qcActor(pool: Pool, divisionId: number) {
  const [role] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_role(role_name,description) VALUES (?,'Synthetic QC-only acceptance')", [`SYN-QC-${randomUUID()}`]);
  for (const permission of ["QC_VIEW", "QC_SUBMIT"]) {
    await pool.execute("INSERT IGNORE INTO sms_db.sys_permissions(permission_code,description,module_name) VALUES (?,?,'synthetic')", [permission, permission]);
    await pool.execute("INSERT INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code=?", [role.insertId, permission]);
  }
  const id = `QA-QC-${randomUUID()}`;
  await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) VALUES (?,'Synthetic scoped inspector','SYNTHETIC-NO-LOGIN',?,?,1)", [id, role.insertId, divisionId]);
  const actor = await new MySqlAuthContextRepository(() => pool).findByEmployeeId(id);
  if (!actor) throw new Error("SYNTHETIC_QC_ACTOR_REQUIRED");
  expect(actor.permissions.includes("PURCHASE_VIEW")).toBe(false);
  expect(actor.scope.canViewAllUnits).toBe(false);
  return actor;
}

function native(service: PurchaseQcService, actor: AuthUser | null, path: string, body?: unknown) {
  const auth = { getCurrentSession: async () => actor ? { user: actor } : null } as unknown as AuthService;
  return handleNativeQcRoute(new Request(`http://synthetic.test${path}`, { method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), auth, service, undefined, { SM_LOGIN_BASE_URL: "http://127.0.0.1:1" });
}

async function fixture(pool: Pool, redis: ApprovalRedis) {
  const op = await createOperationalFixture(pool, ["PURCHASE_VIEW", "PURCHASE_ORDER", "PURCHASE_RECEIVE", "PURCHASE_VENDOR_MANAGE", "PURCHASE_WOV_MANAGE", "SYNTHETIC_NATIVE_QC"]);
  const maker = op.actors.KD, service = new PurchaseService(pool, env), qc = new PurchaseQcService(pool, env);
  const inspector = await qcActor(pool, op.divisionId);
  const [otherDivision] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('Synthetic other QC scope',?)", [`Q${randomUUID().slice(0, 8)}`]);
  const outsider = await qcActor(pool, otherDivision.insertId);
  const vendor = await service.execute(maker, { ...keys(), type: "vendor.save", code: `SYN-NQC-${randomUUID()}`, name: "Synthetic native QC vendor", active: true });
  const adapters = createPurchaseApprovalAdapters(env), approvals = new ApprovalCoordinator(adapters, pool, async () => redis, env);
  for (const subject of ["PO_REVISION", "WOV_ASSIGNMENT"] as const) adapters[subject]!.policy = async () => {
    const base = { version: "synthetic-native-qc", makerChecker: true, stages: [{ code: "SYNTHETIC_NATIVE_QC", permission: "SYNTHETIC_NATIVE_QC", employeeIds: [op.actors.PM.employeeId], roleIds: [], requiredCount: 1 }] };
    return { ...base, hash: documentHash(base) };
  };
  const approve = async (subjectType: "PO_REVISION" | "WOV_ASSIGNMENT", subjectId: string) => {
    const run = await approvals.start({ subjectType, subjectId }, maker);
    return approvals.decide(run.runKey, op.actors.PM, "APPROVED");
  };
  const pr = await op.create(maker);
  const prRun = await approvals.start({ subjectType: "PR", subjectId: pr.prId }, maker);
  await approvals.decide(prRun.runKey, op.actors.KP, "APPROVED"); await approvals.decide(prRun.runKey, op.actors.PM, "APPROVED");
  await service.execute(op.actors.KD_PURCHASE, { ...keys(), type: "request.accept", subjectType: "PR", subjectId: pr.prId, expectedVersion: 1 });
  const prItem = (await rows(pool, "SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?", [pr.prId]))[0];
  const order = await service.execute(maker, { ...keys(), type: "order.create", vendorId: vendor.id, currency: "IDR", method: "NORMAL", items: [{ itemId: op.inventory.itemId, qty: "2", unitPrice: "100", uom: "pcs", allocations: [{ prItemId: String(prItem.id), qty: "1" }] }] });
  const po = (await rows(pool, "SELECT pending_revision_id FROM sms_purchase.pur_po_header WHERE id=?", [order.id]))[0];
  const approved = await approve("PO_REVISION", String(po.pending_revision_id));
  await service.execute(maker, { ...keys(), type: "order.number", poId: order.id, poNumber: `SYN-NQC-${order.id}` });
  await service.execute(maker, { ...keys(), type: "order.release", poId: order.id, expectedVersion: 1, approvalResultId: approved.resultId! });
  await service.execute(maker, { ...keys(), type: "order.purchase", poId: order.id, expectedVersion: 1, purchasedAt: new Date().toISOString() });
  const poItem = (await rows(pool, "SELECT id FROM sms_purchase.pur_po_items WHERE po_id=?", [order.id]))[0];
  const gr = await service.execute(maker, { ...keys(), type: "receipt.create", poId: order.id, items: [{ poItemId: String(poItem.id), qty: "2", locationId: op.inventory.first.locationId, ownerPartyId: op.inventory.ownerPartyId, custodianPartyId: null, conditionCode: "GOOD" }] });
  const grItemId = String((await rows(pool, "SELECT id FROM sms_purchase.pur_gr_items WHERE gr_id=?", [gr.id]))[0].id);
  const wov = await new MySqlVendorRepository(() => pool, env).create({ actorId: maker.employeeId, actorName: maker.fullName, divisionName: maker.divisionName!, scope: maker.scope }, {
    ...keys(), carId: op.carId, targetDivisionId: op.divisionId, coreId: null, prId: null, vendorId: vendor.id, vendorName: "Synthetic native QC vendor", picVendor: null, itemName: null, quantity: null, uom: null, goodsConditionOut: null, targetDateReturn: null, estimatedCost: null, remarks: null,
    items: [{ masterItemId: op.inventory.itemId, itemName: "Synthetic scoped vendor work", quantity: 2, uom: "pcs", goodsConditionOut: null, estimatedCost: null }],
  });
  const wovRun = await approvals.start({ subjectType: "WOV", subjectId: wov.wovId }, maker);
  await approvals.decide(wovRun.runKey, op.actors.KP, "APPROVED"); await approvals.decide(wovRun.runKey, op.actors.PM, "APPROVED");
  await service.execute(op.actors.KD_PURCHASE, { ...keys(), type: "request.accept", subjectType: "WOV", subjectId: wov.wovId, expectedVersion: 1 });
  const wovItem = (await rows(pool, "SELECT id FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?", [wov.wovId]))[0];
  const assignment = await service.execute(maker, { ...keys(), type: "wov.assign", wovId: wov.wovId, vendorId: vendor.id, executionLocation: "ON_SITE", scopeDescription: "Synthetic on-site QC", agreedAmount: "100", currencyCode: "IDR", items: [{ wovItemId: String(wovItem.id), qty: "2" }] });
  const assignmentProof = await approve("WOV_ASSIGNMENT", assignment.id);
  await service.execute(maker, { ...keys(), type: "wov.release", assignmentId: assignment.id, expectedVersion: 1, approvalResultId: assignmentProof.resultId! });
  const assignedItem = (await rows(pool, "SELECT id FROM sms_purchase.vnd_wo_vendor_assignment_items WHERE assignment_id=?", [assignment.id]))[0];
  const cycle = await service.execute(maker, { ...keys(), type: "wov.cycle", assignmentId: assignment.id, cycleType: "INITIAL", executionResult: "Synthetic result awaiting QC", startedAt: new Date(Date.now() - 1000).toISOString(), completedAt: new Date().toISOString(), items: [{ assignmentItemId: String(assignedItem.id), qty: "2" }] });
  const cycleItemId = String((await rows(pool, "SELECT id FROM sms_purchase.vnd_wo_vendor_cycle_items WHERE cycle_id=?", [cycle.id]))[0].id);
  return { op, service, qc, inspector, outsider, prId: pr.prId, wovId: wov.wovId, grItemId, cycleItemId };
}

actual("native QC: a revoked cached actor cannot read the typed queue", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const [division] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('Synthetic revoked QC',?)", [`Q${randomUUID().slice(0, 8)}`]);
    const actor = await qcActor(pool, division.insertId), service = new PurchaseQcService(pool, env);
    await pool.execute("UPDATE sms_db.sm_employee SET is_active=0 WHERE employee_id=?", [actor.employeeId]);
    await rejects(service.queue(actor, {}), /QC_ACTOR_REVOKED/u);
  });
});

actual("native QC: scoped GR/WOV queues, exact partial inspection and concurrent replay retain canonical identities", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis);
    const baseline = await rows(pool, "SELECT (SELECT COUNT(*) FROM sms_purchase.pur_pr_header) pr,(SELECT COUNT(*) FROM sms_purchase.vnd_wo_vendor) wov");
    expect((await native(f.qc, null, "/sm/qc/purchase")).status).toBe(401);
    for (const [subjectType, subjectId] of [["GR", f.grItemId], ["WOV", f.cycleItemId]] as const) {
      const detailPath = `/sm/qc/purchase/detail?subjectType=${subjectType}&subjectId=${subjectId}`;
      const response = await native(f.qc, f.inspector, detailPath); expect(response.status).toBe(200);
      const detail = (await response.json()).data; expect(detail.item.subjectId).toBe(subjectId); expect(detail.item.pendingQty).toBe("2.000000");
      const queue = await native(f.qc, f.inspector, `/sm/qc/purchase?subjectType=${subjectType}&search=${encodeURIComponent(detail.item.documentNumber)}`);
      expect(queue.status).toBe(200); expect((await queue.json()).data.rows.some((r: { subjectId: string }) => r.subjectId === subjectId)).toBe(true);
      const forged = { ...f.outsider, scope: { ...f.outsider.scope, canViewAllUnits: true } };
      expect((await native(f.qc, forged, detailPath)).status).toBe(404);
      const hidden = await native(f.qc, forged, `/sm/qc/purchase?subjectType=${subjectType}&search=${encodeURIComponent(detail.item.documentNumber)}`);
      expect((await hidden.json()).data.rows.length).toBe(0);
      const denied = { ...keys(), subjectType, subjectId, acceptedQty: "1", rejectedQty: "0", notes: null };
      expect((await native(f.qc, forged, "/sm/qc/purchase/inspect", denied)).status).toBe(403);
      const directCommand = subjectType === "GR"
        ? { ...keys(), type: "receipt.inspect" as const, grItemId: subjectId, acceptedQty: "1", rejectedQty: "0", notes: null }
        : { ...keys(), type: "wov.inspect" as const, cycleItemId: subjectId, acceptedQty: "1", rejectedQty: "0", notes: null };
      await rejects(f.service.execute(forged, directCommand), /QC_SCOPE_FORBIDDEN|APPROVAL_SCOPE_FORBIDDEN/u);
      const command = { ...keys(), subjectType, subjectId, acceptedQty: "0.500001", rejectedQty: "0.499999", notes: "Synthetic exact partial QC" };
      const movementCount = async () => Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE item_id=?", [f.op.inventory.itemId]))[0].n);
      const beforeMovement = await movementCount();
      const failingPool = new Proxy(pool, { get(target, key) {
        if (key === "getConnection") return async () => {
          const connection = await target.getConnection();
          return new Proxy(connection, { get(current, method) {
            if (method === "execute") return async (sql: string, values: unknown[]) => {
              if (sql.includes("sm_transaction_outbox")) throw new Error("SYNTHETIC_QC_OUTBOX_ROLLBACK");
              return current.execute(sql, values);
            };
            const value = Reflect.get(current, method); return typeof value === "function" ? value.bind(current) : value;
          } });
        };
        const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
      } });
      expect((await native(new PurchaseQcService(failingPool, env), f.inspector, "/sm/qc/purchase/inspect", command)).status).toBe(503);
      const rolledBack = (await (await native(f.qc, f.inspector, detailPath)).json()).data;
      expect(rolledBack.item).toMatchObject({ acceptedQty: "0.000000", rejectedQty: "0.000000", pendingQty: "2.000000" });
      expect(rolledBack.history.length).toBe(0); expect(await movementCount()).toBe(beforeMovement);
      expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [command.businessEventKey]))[0].n)).toBe(0);
      const raced = await Promise.all(Array.from({ length: 5 }, () => native(f.qc, f.inspector, "/sm/qc/purchase/inspect", command)));
      expect(raced.map(r => r.status)).toEqual([200, 200, 200, 200, 200]);
      const after = (await (await native(f.qc, f.inspector, detailPath)).json()).data;
      expect(after.item).toMatchObject({ acceptedQty: "0.500001", rejectedQty: "0.499999", pendingQty: "1.000000" }); expect(after.history.length).toBe(1);
      const field = subjectType === "GR" ? "gr_item_id" : "wov_cycle_item_id";
      expect((await rows(pool, `SELECT inspector_id FROM sms_db.sm_qc_inspections WHERE ${field}=?`, [subjectId]))[0].inspector_id).toBe(f.inspector.employeeId);
      const [operation] = await rows(pool, "SELECT CAST(id AS CHAR) id FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [command.businessEventKey]);
      expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='operation.committed' AND aggregate_reference=?", [command.businessEventKey]))[0].n)).toBe(1);
      expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_log.log_audit_trails WHERE record_id=? AND change_reason=?", [operation.id, `purchase.${subjectType === "GR" ? "receipt.inspect" : "wov.inspect"}`]))[0].n)).toBe(1);
      await pool.execute("DELETE rp FROM sms_db.sys_role_permissions rp JOIN sms_db.sys_permissions p ON p.id=rp.permission_id WHERE rp.role_id=? AND p.permission_code='QC_SUBMIT'", [f.inspector.roleId]);
      try {
        expect((await native(f.qc, f.inspector, "/sm/qc/purchase/inspect", command)).status).toBe(403);
        await rejects(f.service.execute(f.inspector, { ...directCommand, ...keys() }), /FORBIDDEN/u);
      }
      finally { await pool.execute("INSERT IGNORE INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code='QC_SUBMIT'", [f.inspector.roleId]); }
      expect((await native(f.qc, f.inspector, "/sm/qc/purchase/inspect", { ...keys(), subjectType, subjectId, acceptedQty: "1", rejectedQty: "0", notes: null, userId: f.outsider.employeeId })).status).toBe(400);
      const finish = await Promise.all(Array.from({ length: 2 }, () => native(f.qc, f.inspector, "/sm/qc/purchase/inspect", { ...keys(), subjectType, subjectId, acceptedQty: "1", rejectedQty: "0", notes: null })));
      expect(finish.map(response => response.status).sort()).toEqual([200, 409]);
      const final = (await (await native(f.qc, f.inspector, detailPath)).json()).data; expect(final.item.pendingQty).toBe("0.000000"); expect(final.history.length).toBe(2);
    }
    expect(await rows(pool, "SELECT (SELECT COUNT(*) FROM sms_purchase.pur_pr_header) pr,(SELECT COUNT(*) FROM sms_purchase.vnd_wo_vendor) wov")).toEqual(baseline);
    const [gr] = await rows(pool, "SELECT CAST(received_qty AS CHAR) received,CAST(accepted_qty AS CHAR) accepted,CAST(rejected_qty AS CHAR) rejected FROM sms_purchase.pur_gr_items WHERE id=?", [f.grItemId]);
    expect(gr).toMatchObject({ received: "2.000000", accepted: "1.500001", rejected: "0.499999" });
    const [balance] = await rows(pool, "SELECT CAST(SUM(qty) AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE item_id=?", [f.op.inventory.itemId]); expect(balance.qty).toBe("22.000000");
    expect((await native(f.qc, f.inspector, "/sm/qc/purchase/inspect", { ...keys(), subjectType: "CORE", subjectId: f.grItemId, acceptedQty: "1", rejectedQty: "0" })).status).toBe(400);
  });
});
