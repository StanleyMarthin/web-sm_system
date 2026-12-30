import { randomUUID } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "../../apps/api/src/config/env";
import type { AuthUser } from "../../packages/contracts/src/auth/auth";
import { ApprovalCoordinator, type ApprovalPolicy, type ApprovalRedis, type ApprovalStage, type ApprovalSubjectAdapter } from "../../apps/api/src/services/approval/approval.service";
import { documentHash, emitTransactionEvent } from "../../apps/api/src/services/transactions/business-transaction";

export async function createApprovalFixture(pool: Pool, redis: ApprovalRedis, options: { stages?: number; requiredCount?: number } = {}) {
  const prId = randomUUID();
  const makerId = `QA-M-${randomUUID().slice(0, 18)}`;
  const checkerId = `QA-C-${randomUUID().slice(0, 18)}`;
  const secondCheckerId = `QA-D-${randomUUID().slice(0, 18)}`;
  const effectId = randomUUID();
  const permission = "approve_purchase_request";
  const stages: ApprovalStage[] = Array.from({ length: options.stages ?? 1 }, (_, index) => ({
    code: `SYNTHETIC_STAGE_${index + 1}`, permission, roleIds: [], employeeIds: index === 0 ? [makerId, checkerId, secondCheckerId] : [secondCheckerId],
    requiredCount: options.requiredCount ?? 1,
  }));
  const basePolicy = { version: `synthetic:${randomUUID()}`, makerChecker: true, stages };
  let policy: ApprovalPolicy = { ...basePolicy, hash: documentHash(basePolicy) };
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    for (const employeeId of [makerId, checkerId, secondCheckerId]) {
      await connection.execute("INSERT INTO sms_db.sm_employee (employee_id,full_name,password_hash,is_active) VALUES (?,?,'SYNTHETIC-NO-LOGIN',1)", [employeeId, "Synthetic acceptance actor"]);
    }
    await connection.execute(`INSERT INTO sms_purchase.pur_pr_header
      (id,pr_number,requested_by,requested_by_name,division_name,status,notes,document_version)
      VALUES (?,?,?,'Synthetic requester','SYNTHETIC','OPEN',?,1)`, [prId, `QA-${prId}`, makerId, JSON.stringify({ quantity: "0.100001", fixture: "synthetic" })]);
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
  const actor = (employeeId: string, allowed = true): AuthUser => ({ employeeId, fullName: "Synthetic acceptance actor", email: null,
    roleId: null, roleName: "synthetic", divisionId: null, divisionName: "SYNTHETIC", grade: null,
    permissions: allowed ? [permission] : [], scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [prId] } });
  let failSideEffect = false;
  const adapter: ApprovalSubjectAdapter = {
    async lock(connection, reference, authenticatedActor) {
      if (!authenticatedActor.scope.unitIds.includes(reference.subjectId)) throw new Error("APPROVAL_SCOPE_FORBIDDEN");
      const [rows] = await connection.query<RowDataPacket[]>(`SELECT id,requested_by,notes,document_version
        FROM sms_purchase.pur_pr_header WHERE id=? FOR UPDATE`, [reference.subjectId]);
      if (!rows[0]) throw new Error("SYNTHETIC_PR_NOT_FOUND");
      return { version: Number(rows[0].document_version), makerId: String(rows[0].requested_by), document: { id: String(rows[0].id), notes: String(rows[0].notes) } };
    },
    async policy() { return policy; },
    async onFinal(connection, reference, decision) {
      if (decision !== "APPROVED") return;
      await connection.execute(`INSERT INTO sms_warehouse.wh_item_master
        (id,item_code,item_name,item_category,uom,is_active) VALUES (?,?,?,'SPARE_PART','pcs',1)`,
      [effectId, `QA-${effectId}`, "Synthetic approval atomic side effect"]);
      await connection.execute("UPDATE sms_purchase.pur_pr_header SET acc_tracking='APPROVED' WHERE id=?", [reference.subjectId]);
      await emitTransactionEvent(connection, { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" }, {
        eventType: "acceptance.approval_effect", aggregateReference: reference.subjectId, payload: { effectId, synthetic: true },
      });
      if (failSideEffect) throw new Error("SYNTHETIC_APPROVAL_SIDE_EFFECT_FAILURE");
    },
  };
  const env = { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
  return {
    prId, effectId, maker: actor(makerId), checker: actor(checkerId), secondChecker: actor(secondCheckerId), actor,
    reference: { subjectType: "PR" as const, subjectId: prId },
    coordinator: new ApprovalCoordinator({ PR: adapter }, pool, async () => redis, env),
    withRedis: (transport: ApprovalRedis) => new ApprovalCoordinator({ PR: adapter }, pool, async () => transport, env),
    setSideEffectFailure(value: boolean) { failSideEffect = value; },
    changePolicy() { const changed = { ...basePolicy, version: `synthetic:${randomUUID()}` }; policy = { ...changed, hash: documentHash(changed) }; },
  };
}
