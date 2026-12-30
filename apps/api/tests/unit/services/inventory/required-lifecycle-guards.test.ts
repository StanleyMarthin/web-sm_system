import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { AuthUser } from "@smsystem/contracts/auth";
import { inventoryCommandSchema } from "@smsystem/contracts/inventory";
import type { ApiEnv } from "@/config/env";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";

const env = { CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse", PURCHASE_DB_NAME: "sms_purchase", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
const actor = { employeeId: "synthetic-lifecycle-maker", divisionId: 1, permissions: ["WAREHOUSE_REQUEST", "INVENTORY_POST"], scope: { canViewAllUnits: true, unitIds: [], divisionIds: [], managedDivisionIds: [] } } as unknown as AuthUser;
const keys = () => ({ operationKey: randomUUID(), businessEventKey: randomUUID() });

function rejectedCommandService() {
  let operation: Record<string, unknown> | undefined;
  let rolledBack = false;
  let committed = false;
  const connection = {
    async beginTransaction() {},
    async rollback() { rolledBack = true; },
    async commit() { committed = true; },
    release() {},
    async query(sql: string) {
      if (sql.startsWith("SET TRANSACTION")) return [[]];
      if (sql.includes("sm_transaction_operations")) return [[operation]];
      if (sql.includes("FROM `sms_db`.`cars`")) return [[{ id: "synthetic-unit", unit_name: "Synthetic unit" }]];
      if (sql.includes("wh_item_master")) return [[{ id: "synthetic-item" }]];
      throw new Error(`UNEXPECTED_QUERY: ${sql}`);
    },
    async execute(sql: string, values: unknown[]) {
      if (!sql.includes("INSERT INTO `sms_db`.`sm_transaction_operations`")) throw new Error(`UNEXPECTED_WRITE: ${sql}`);
      operation = { id: "1", operation_key: values[0], business_event_key: values[1], operation_type: values[2], request_hash: values[3], actor_employee_id: values[4], result_json: null, completed_at: null };
      return [{ affectedRows: 1 }];
    },
  };
  const service = new DefaultInventoryService({ async getConnection() { return connection; } } as never, env);
  return { service, state: () => ({ rolledBack, committed }) };
}

test("CHECK2629: missing and past loan deadlines reject the public command and roll back", async () => {
  for (const deadline of [undefined, new Date(Date.now() - 60_000).toISOString()]) {
    const f = rejectedCommandService();
    await rejects(f.service.execute({ ...keys(), action: "REQUEST", carId: "synthetic-unit", items: [{ itemId: "synthetic-item", quantity: "1", purpose: "LOAN", ...(deadline ? { returnDeadlineAt: deadline } : {}) }] }, actor), /INVENTORY_LOAN_DEADLINE_REQUIRED/u);
    expect(f.state()).toEqual({ rolledBack: true, committed: false });
  }
});

test("CHECK2623: a same-unit transfer cannot post or commit", async () => {
  const f = rejectedCommandService();
  await rejects(f.service.execute({ ...keys(), action: "POST", movementType: "UNIT_TRANSFER", carId: "synthetic-unit", destinationCarId: "synthetic-unit", transferType: "TEMPORARY", reason: "Synthetic invalid same-unit transfer", items: [{ itemId: "synthetic-item", quantity: "1", destination: { locationId: 1, ownerPartyId: "synthetic-owner", conditionCode: "GOOD", availabilityState: "AVAILABLE" } }] }, actor), /INVENTORY_TRANSFER_CONTEXT_REQUIRED/u);
  expect(f.state()).toEqual({ rolledBack: true, committed: false });
});

test("CHECK2621/CHECK2632: callers cannot supply assembly or count lifecycle timestamps", () => {
  const assembly = { ...keys(), action: "ASSEMBLE", parentInventoryItemId: "synthetic-parent", componentInventoryItemId: "synthetic-component", detach: true };
  expect(inventoryCommandSchema.parse(assembly).action).toBe("ASSEMBLE");
  for (const field of ["joinedAt", "detachedAt", "startedAt", "endedAt"]) expect(() => inventoryCommandSchema.parse({ ...assembly, [field]: "2000-01-01T00:00:00.000Z" })).toThrow();
  const count = { ...keys(), action: "COUNT", balanceId: "synthetic-balance", quantity: "1", presence: false, countedAt: new Date().toISOString(), expectedVersion: "1" };
  expect(inventoryCommandSchema.parse(count).action).toBe("COUNT");
  for (const field of ["startedAt", "endedAt"]) expect(() => inventoryCommandSchema.parse({ ...count, [field]: "2000-01-01T00:00:00.000Z" })).toThrow();
});
