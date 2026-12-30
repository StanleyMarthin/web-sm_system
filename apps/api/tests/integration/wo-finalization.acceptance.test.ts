import { randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { permissionCodes } from "@smsystem/permissions";
import { MySqlWoRepository } from "@/repositories/wo/wo.repo";
import { ApprovalCoordinator, type ApprovalRedis } from "@/services/approval/approval.service";
import { documentHash } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" } as ApiEnv;

async function fixture(pool: Pool, redis: ApprovalRedis) {
  const woId = randomUUID(), carId = randomUUID(), makerId = `QA-WOM-${randomUUID().slice(0, 18)}`, checkerId = `QA-WOC-${randomUUID().slice(0, 18)}`;
  const [division] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('Synthetic WO acceptance',?)", [`W${randomUUID().slice(0, 8)}`]);
  await pool.execute("INSERT INTO sms_db.cars(id,unit_name,status,unit_type) VALUES (?,'Synthetic WO unit','PLAN','PHYSICAL')", [carId]);
  const [role]=await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_role(role_name,description) VALUES (?,'Synthetic WO test authority')",[`SYN-WO-${randomUUID()}`]);
  for(const permission of [permissionCodes.woApprove,permissionCodes.woApprovePm]){
    await pool.execute("INSERT IGNORE INTO sms_db.sys_permissions(permission_code,description,module_name) VALUES (?,?,'synthetic')",[permission,permission]);
    await pool.execute("INSERT IGNORE INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code=?",[role.insertId,permission]);
  }
  for (const employee of [makerId, checkerId]) await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,division_id,role_id,is_active) VALUES (?,'Synthetic WO actor','NO-LOGIN',?,?,1)", [employee, division.insertId,role.insertId]);
  await pool.execute(`INSERT INTO sms_db.sm_jobdesc_wo(id,wo_number,car_id,from_div_id,to_div_id,panel_name,job_detail,status,created_by,document_version,request_date)
    VALUES (?,?,?,?,?,'Synthetic panel','Synthetic repair','SUBMITTED',?,1,'2026-11-28')`, [woId, `QA-${woId}`, carId, division.insertId, division.insertId, makerId]);
  const actor = (employeeId: string): AuthUser => ({ employeeId, fullName: "Synthetic WO actor", email: null, roleId: role.insertId, roleName: "synthetic", divisionId: division.insertId, divisionName: "Synthetic", grade: null,
    permissions: [permissionCodes.woApprove, permissionCodes.woApprovePm], scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } });
  const adapter = new MySqlWoRepository(() => pool, env).getApprovalAdapter();
  const policy = { version: `synthetic-wo:${woId}`, makerChecker: true, stages: [{ code: "PENDING_TARGET_KD_APPROVAL", permission: permissionCodes.woApprove, roleIds: [], employeeIds: [checkerId], requiredCount: 1 }] };
  adapter.policy = async () => ({ ...policy, hash: documentHash(policy) });
  const coordinator = new ApprovalCoordinator({ WO: adapter }, pool, async () => redis, env);
  return { woId, carId, divisionId: division.insertId, maker: actor(makerId), checker: actor(checkerId), coordinator };
}

actual("APP-03: concurrent WO finalization creates one Countdown and one exact budget increment", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis);
    const run = await f.coordinator.start({ subjectType: "WO", subjectId: f.woId }, f.maker);
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => f.coordinator.decide(run.runKey, f.checker, "APPROVED", { picId: f.checker.employeeId, estimatedHours: 2.5 })));
    expect(results.some(result => result.status === "fulfilled")).toBe(true);
    await f.coordinator.decide(run.runKey, f.checker, "APPROVED");
    const [rows] = await pool.query<RowDataPacket[]>(`SELECT
      (SELECT COUNT(*) FROM sms_db.sm_jobdesc_countdown WHERE ref_taks_id=?) countdownCount,
      (SELECT SUM(kd_allocated_hours) FROM sms_db.sm_unit_budgets WHERE car_id=? AND division_id=?) budget,
      (SELECT COUNT(*) FROM sms_db.sm_approval_results WHERE wo_id=?) finalCount`, [f.woId, f.carId, f.divisionId, f.woId]);
    expect(Number(rows[0].countdownCount)).toBe(1);
    expect(Number(rows[0].budget)).toBe(2.5);
    expect(Number(rows[0].finalCount)).toBe(1);
    for (const result of results) if (result.status === "rejected") expect(String(result.reason?.message)).toBe("APPROVAL_CONCURRENT_UPDATE");
  });
});

actual("APP-03: WO budget failure rolls back Countdown/final result and frozen approval can replay", async () => {
  await withVerifiedServices(async ({ pool, redis }) => {
    const f = await fixture(pool, redis), duplicateBudget = randomUUID();
    for (const id of [randomUUID(), duplicateBudget]) await pool.execute("INSERT INTO sms_db.sm_unit_budgets(id,car_id,division_id,kd_allocated_hours) VALUES (?,?,?,0)", [id, f.carId, f.divisionId]);
    const run = await f.coordinator.start({ subjectType: "WO", subjectId: f.woId }, f.maker);
    await expect(f.coordinator.decide(run.runKey, f.checker, "APPROVED", { picId: f.checker.employeeId, estimatedHours: 3 })).rejects.toThrow("WO_BUDGET_AMBIGUOUS");
    const [before] = await pool.query<RowDataPacket[]>("SELECT (SELECT COUNT(*) FROM sms_db.sm_jobdesc_countdown WHERE ref_taks_id=?) n,(SELECT COUNT(*) FROM sms_db.sm_approval_results WHERE wo_id=?) a", [f.woId, f.woId]);
    expect(Number(before[0].n)).toBe(0);
    expect(Number(before[0].a)).toBe(0);
    const frozen = await f.coordinator.get(run.runKey, f.checker);
    expect(frozen.status).toBe("FINALIZING");
    await pool.execute("DELETE FROM sms_db.sm_unit_budgets WHERE id=? AND car_id=?", [duplicateBudget, f.carId]);
    const terminal = await f.coordinator.decide(run.runKey, f.checker, "APPROVED");
    expect(terminal.finalizationToken).toBe(frozen.finalizationToken);
    expect(terminal.status).toBe("TERMINAL");
    const [after] = await pool.query<RowDataPacket[]>("SELECT (SELECT COUNT(*) FROM sms_db.sm_jobdesc_countdown WHERE ref_taks_id=?) n,(SELECT SUM(kd_allocated_hours) FROM sms_db.sm_unit_budgets WHERE car_id=?) budget", [f.woId, f.carId]);
    expect(Number(after[0].n)).toBe(1);
    expect(Number(after[0].budget)).toBe(3);
  });
});

actual("TC-34: revoked WO approver cannot finalize using a stale authenticated session",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await fixture(pool,redis),run=await f.coordinator.start({subjectType:"WO",subjectId:f.woId},f.maker);
    await pool.execute("UPDATE sms_db.sm_employee SET is_active=0 WHERE employee_id=?",[f.checker.employeeId]);
    await expect(f.coordinator.decide(run.runKey,f.checker,"APPROVED",{picId:f.checker.employeeId,estimatedHours:1})).rejects.toThrow("APPROVAL_ACTOR_REVOKED");
    const [rows]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) total FROM sms_db.sm_approval_results WHERE wo_id=?",[f.woId]);expect(Number(rows[0].total)).toBe(0);
  });
});
