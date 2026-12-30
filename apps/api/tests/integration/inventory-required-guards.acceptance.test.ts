import { randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import type { Pool, RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { loadApprovalPolicy, type ApprovalReference } from "@/services/approval/approval.service";
import { documentHash } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createWarehouseFixture, commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { syntheticFixture } from "../../../../tools/local/synthetic";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { CORE_DB_NAME: "sms_db" } as ApiEnv;
async function rows(pool: Pool, sql: string, values: unknown[] = []) { return (await pool.query<RowDataPacket[]>(sql, values))[0]; }

actual("CHECK2629: missing and past loan deadlines leave no request, operation or movement", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await createWarehouseFixture(pool, redis);
    const before = await rows(pool, "SELECT id FROM sms_warehouse.wh_transactions WHERE requester_id=?", [f.maker.employeeId]);
    for (const deadline of [undefined, new Date(Date.now() - 60_000).toISOString()]) {
      const command = { ...keys(), action: "REQUEST", carId: syntheticFixture.virtualUnitId, items: [{ itemId: f.inventory.itemId, quantity: "1", purpose: "LOAN", ...(deadline ? { returnDeadlineAt: deadline } : {}) }] };
      await expect(f.service.execute(command, f.maker)).rejects.toThrow("INVENTORY_LOAN_DEADLINE_REQUIRED");
      expect(await rows(pool, "SELECT id FROM sms_warehouse.wh_transactions WHERE requester_id=?", [f.maker.employeeId])).toEqual(before);
      expect((await rows(pool, "SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=? OR business_event_key=?", [command.operationKey, command.businessEventKey])).length).toBe(0);
      expect((await rows(pool, "SELECT id FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?", [command.businessEventKey])).length).toBe(0);
    }
    expect((await rows(pool, "SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?", [f.inventory.firstBalanceId]))[0].qty).toBe("10.000000");
  });
});

actual("CHECK2597: a reversed configuration range cannot become an active approval policy", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const connection = await pool.getConnection();
    const workflowId = randomUUID(), transactionType = `SYN-CHECK2597-${randomUUID().slice(0, 8)}`;
    try {
      await connection.beginTransaction();
      const [roles] = await connection.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_role ORDER BY id LIMIT 1");
      if (!roles[0]) throw new Error("SYNTHETIC_ROLE_REFERENCE_REQUIRED");
      await connection.execute("INSERT INTO sms_db.sm_approval_workflows(id,workflow_code,workflow_name,is_active) VALUES (?,?,'Synthetic date-range guard',1)", [workflowId, `SYN-${workflowId}`]);
      const [inserted] = await connection.execute("INSERT INTO sms_db.sm_approval_workflow_versions(workflow_id,version_number,transaction_type,is_published,effective_from,effective_until,policy_hash,maker_checker) VALUES (?,1,?,1,UTC_TIMESTAMP(3)+INTERVAL 1 DAY,UTC_TIMESTAMP(3)-INTERVAL 1 DAY,?,1)", [workflowId, transactionType, "0".repeat(64)]);
      const version = String((inserted as { insertId: number }).insertId);
      const policy = { version, makerChecker: true, stages: [{ code: "SYNTHETIC_CHECK2597", permission: "WAREHOUSE_APPROVE", roleIds: [Number(roles[0].id)], employeeIds: [], requiredCount: 1 }] };
      await connection.execute("UPDATE sms_db.sm_approval_workflow_versions SET policy_hash=? WHERE id=?", [documentHash(policy), version]);
      await connection.execute("INSERT INTO sms_db.sm_approval_workflow_steps(workflow_version_id,step_code,stage_no,role_id,permission_code,required_count) VALUES (?,'SYNTHETIC_CHECK2597',1,?,'WAREHOUSE_APPROVE',1)", [version, roles[0].id]);
      const reference = { subjectType: transactionType, subjectId: workflowId } as unknown as ApprovalReference;
      const document = { version: 1, makerId: "synthetic-range-maker", document: { synthetic: true } };
      const [reversed] = await connection.query<RowDataPacket[]>("SELECT effective_until<effective_from reversed FROM sms_db.sm_approval_workflow_versions WHERE id=?", [version]);
      expect(Number(reversed[0].reversed)).toBe(1);
      await expect(loadApprovalPolicy(connection, env, reference, document)).rejects.toThrow("APPROVAL_POLICY_NOT_CONFIGURED");
      await connection.execute("UPDATE sms_db.sm_approval_workflow_versions SET effective_from=UTC_TIMESTAMP(3)-INTERVAL 1 DAY,effective_until=UTC_TIMESTAMP(3)+INTERVAL 1 DAY WHERE id=?", [version]);
      expect(await loadApprovalPolicy(connection, env, reference, document)).toEqual({ ...policy, hash: documentHash(policy) });
    } finally {
      await connection.rollback();
      connection.release();
    }
  });
});
