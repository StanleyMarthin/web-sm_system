import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";

const env = { CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse", PURCHASE_DB_NAME: "sms_purchase", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
const actor: AuthUser = { employeeId: "SYNTHETIC-WAREHOUSE", fullName: "Synthetic Warehouse", email: null,
  roleId: null, roleName: "Synthetic", divisionId: null, divisionName: "Synthetic", grade: null,
  permissions: ["INVENTORY_POST"], scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } };
const command = (movementType: string) => ({ operationKey: `synthetic-${movementType}`, businessEventKey: `synthetic-${movementType}`, action: "POST", movementType,
  reason: "Synthetic command ownership check", items: [{ itemId: "synthetic-item", quantity: "1", destination: { locationId: 1, ownerPartyId: "synthetic-company", conditionCode: "GOOD", availabilityState: "AVAILABLE" } }] });

test("public warehouse posting cannot impersonate purchase, loan, adjustment, disposal or opening commands", async () => {
  let connections = 0;
  const service = new DefaultInventoryService({ getConnection: async () => { connections++; throw new Error("UNEXPECTED_RAW_DOMAIN_DATABASE_ACCESS"); } } as never, env);
  for (const type of ["PURCHASE_RECEIPT", "QC_DISPOSITION", "HANDOVER", "PURCHASE_RETURN", "LOAN_ISSUE", "LOAN_RETURN", "ADJUSTMENT", "REVERSAL", "SCRAP", "LOSS", "OPENING_BALANCE"]) {
    await rejects(service.execute(command(type), actor));
  }
  expect(connections).toBe(0);
});

test("existing Warehouse movement choices retain their authorized path", async () => {
  let connections = 0;
  const service = new DefaultInventoryService({ getConnection: async () => { connections++; throw new Error("SYNTHETIC_ALLOWED_PATH_REACHED"); } } as never, env);
  for (const type of ["CUSTOMER_RECEIPT", "STORE", "TRANSFER", "CUSTODY_TRANSFER", "UNIT_TRANSFER"]) {
    await rejects(service.execute(command(type), actor), /SYNTHETIC_ALLOWED_PATH_REACHED/u);
  }
  expect(connections).toBe(5);
  await rejects(service.execute(command("STORE"), { ...actor, permissions: [] }), /INVENTORY_FORBIDDEN/u);
  expect(connections).toBe(5);
});
