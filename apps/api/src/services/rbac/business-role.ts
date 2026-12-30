import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";

import { businessRole, permissionCatalog } from "@smsystem/permissions";
import { isSystemSuperadminEmployee } from "@smsystem/contracts/auth";
export { businessRole, type BusinessRole } from "@smsystem/permissions";

export async function currentBusinessActor(connection: PoolConnection, env: Pick<ApiEnv, "CORE_DB_NAME">, employeeId: string) {
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT e.employee_id,e.role_id,e.division_id,d.code AS division_code,r.role_name,
    p.permission_code FROM ${qualifyTable(env.CORE_DB_NAME, "sm_employee")} e
    JOIN ${qualifyTable(env.CORE_DB_NAME, "sm_role")} r ON r.id=e.role_id
    LEFT JOIN ${qualifyTable(env.CORE_DB_NAME, "sm_divisi")} d ON d.id=e.division_id
    LEFT JOIN ${qualifyTable(env.CORE_DB_NAME, "sys_role_permissions")} rp ON rp.role_id=e.role_id
    LEFT JOIN ${qualifyTable(env.CORE_DB_NAME, "sys_permissions")} p ON p.id=rp.permission_id
    WHERE e.employee_id=? AND e.is_active=1`, [employeeId]);
  if (!rows.length) throw new Error("APPROVAL_ACTOR_REVOKED");
  return { employeeId, roleId: Number(rows[0].role_id), divisionId: rows[0].division_id === null ? null : Number(rows[0].division_id),
    divisionCode: rows[0].division_code === null ? null : String(rows[0].division_code),
    role: businessRole(rows[0].role_name), permissions: [...new Set([
      ...rows.flatMap(row => row.permission_code ? [String(row.permission_code)] : []),
      ...(isSystemSuperadminEmployee(String(rows[0].employee_id)) ? permissionCatalog : []),
    ])] };
}
