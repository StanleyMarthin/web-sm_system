import { randomUUID } from "node:crypto";
import type { Pool, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import type { ApiEnv } from "../../apps/api/src/config/env";
import { ApprovalCoordinator, type ApprovalPolicy, type ApprovalRedis } from "../../apps/api/src/services/approval/approval.service";
import { DefaultInventoryService } from "../../apps/api/src/services/inventory/inventory.service";
import { documentHash } from "../../apps/api/src/services/transactions/business-transaction";
import { syntheticFixture } from "../local/synthetic";
import { createApprovalFixture } from "./approval-fixture";
import { createInventoryFixture } from "./inventory-fixture";

export function commandIdentity() { return { operationKey: `acceptance:${randomUUID()}`, businessEventKey: `acceptance:${randomUUID()}` }; }

export async function createWarehouseFixture(pool: Pool, redis: ApprovalRedis) {
  const actors = await createApprovalFixture(pool, redis);
  const inventory = await createInventoryFixture(pool, "10.000000");
  const [divisions] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_divisi ORDER BY id LIMIT 1");
  if (!divisions[0]) throw new Error("SYNTHETIC_DIVISION_REQUIRED");
  const permissions = ["WAREHOUSE_REQUEST", "WAREHOUSE_APPROVE", "WAREHOUSE_ISSUE", "INVENTORY_POST", "WAREHOUSE_RETURN"];
  const [role]=await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_role(role_name,description) VALUES (?,'Synthetic acceptance-only authority')",[`SYN-WH-${randomUUID()}`]);
  for(const permission of permissions){
    await pool.execute("INSERT IGNORE INTO sms_db.sys_permissions(permission_code,description,module_name) VALUES (?,?,'synthetic')",[permission,permission]);
    await pool.execute("INSERT IGNORE INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code=?",[role.insertId,permission]);
  }
  await pool.execute("UPDATE sms_db.sm_employee SET role_id=? WHERE employee_id IN (?,?)",[role.insertId,actors.maker.employeeId,actors.checker.employeeId]);
  await pool.execute("UPDATE sms_db.sm_employee SET division_id=? WHERE employee_id IN (?,?)", [Number(divisions[0].id), actors.maker.employeeId, actors.checker.employeeId]);
  const maker = { ...actors.maker, roleId:role.insertId, divisionId: Number(divisions[0].id), permissions };
  const checker = { ...actors.checker, roleId:role.insertId, divisionId: Number(divisions[0].id), permissions };
  const env = { CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse", PURCHASE_DB_NAME: "sms_purchase", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
  const service = new DefaultInventoryService(pool, env);
  const adapter = service.approvalAdapters().WAREHOUSE_REQUEST!;
  const basePolicy = { version: `synthetic:${randomUUID()}`, makerChecker: true, stages: [{ code: "SYNTHETIC_WAREHOUSE_CHECK",
    permission: "WAREHOUSE_APPROVE", roleIds: [], employeeIds: [checker.employeeId], requiredCount: 1 }] };
  const policy: ApprovalPolicy = { ...basePolicy, hash: documentHash(basePolicy) };
  const coordinator = new ApprovalCoordinator({ WAREHOUSE_REQUEST: { ...adapter, async policy() { return policy; } } }, pool, async () => redis, env);
  const createRequest = async (quantity = "10.000000", purpose: "INSTALL" | "LOAN" | "MATERIAL" = "INSTALL") => {
    const request = await service.execute({ ...commandIdentity(), action: "REQUEST", carId: syntheticFixture.virtualUnitId,
      items: [{ itemId: inventory.itemId, quantity, purpose, ...(purpose === "LOAN" ? { returnDeadlineAt: new Date(Date.now() + 86_400_000).toISOString() } : {}) }] }, maker);
    const [items] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?", [request.id]);
    return { ...request, itemId: String(items[0]!.id) };
  };
  const approve = async (requestId: string) => {
    const run = await coordinator.start({ subjectType: "WAREHOUSE_REQUEST", subjectId: requestId }, maker);
    return coordinator.decide(run.runKey, checker, "APPROVED");
  };
  return { service, maker, checker, inventory, createRequest, approve };
}
