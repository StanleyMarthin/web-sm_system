import { describe, expect, test } from "bun:test";
import type { PoolConnection } from "mysql2/promise";
import { currentBusinessActor } from "../../../src/services/rbac/business-role";

const connection = (rows: unknown[]) => ({ query: async () => [rows] }) as unknown as PoolConnection;
const row = { employee_id: "SM-03.004", role_id: 20, division_id: 3, division_code: "MIS", role_name: "mis", permission_code: "PROFILE_VIEW" };
describe("current business actor reserved-account parity", () => {
  test("retains original role and division while matching canonical reserved permissions", async () => {
    const actor = await currentBusinessActor(connection([row]), { CORE_DB_NAME: "sms_db" }, row.employee_id);
    expect(actor.roleId).toBe(20);
    expect(actor.divisionId).toBe(3);
    expect(actor.permissions).toContain("PURCHASE_VIEW");
    expect(actor.permissions).toContain("INVENTORY_POST");
  });
  test("does not grant another employee the reserved permission set", async () => {
    const actor = await currentBusinessActor(connection([{ ...row, employee_id: "SM-TEST-OTHER" }]), { CORE_DB_NAME: "sms_db" }, "SM-TEST-OTHER");
    expect(actor.permissions).toEqual(["PROFILE_VIEW"]);
  });
  test("rejects a disabled or deleted reserved account", async () => {
    const result = await currentBusinessActor(connection([]), { CORE_DB_NAME: "sms_db" }, row.employee_id).catch(error => error);
    expect(result instanceof Error && result.message).toBe("APPROVAL_ACTOR_REVOKED");
  });
});
