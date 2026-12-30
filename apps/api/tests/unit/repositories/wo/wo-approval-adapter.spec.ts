import assert from "node:assert/strict";
import { describe, it, expect } from "bun:test";
import { MySqlWoRepository } from "../../../../src/repositories/wo/wo.repo";
import { permissionCodes } from "@smsystem/permissions";
import { documentHash } from "../../../../src/services/transactions/business-transaction";

const actor = { employeeId: "EMP-1", permissions: [permissionCodes.woApprove], scope: { canViewAllUnits: true } } as never;
const ref = { subjectType: "WO", subjectId: "WO-1" } as const;
const run = { policy: { stages: [{ code: "PENDING_TARGET_KD_APPROVAL" }] }, stageIndex: 0, stageData: {} } as never;

describe("WO Redis approval adapter", () => {
  it("keeps the KD assignment in Redis stage data without writing intermediate SQL", async () => {
    const adapter = new MySqlWoRepository().getApprovalAdapter();
    const data = await adapter.prepareDecision!(run, actor, { picId: "MECH-1", estimatedHours: 3.25, notes: "Repair" }, "APPROVED");
    expect(data).toEqual({ picId: "MECH-1", estimatedHours: "3.250000", notes: ["Repair"] });
    const document = { jobDetail: "Repair bracket" };
    expect(documentHash(adapter.projectDocument!(document, data)) === documentHash(document)).toBe(false);
    await assert.rejects(adapter.prepareDecision!(run, actor, {}, "APPROVED"), /MISSING_KD_ASSIGNMENT/u);
  });

  it("can reject at the KD stage without assigning a mechanic or budget", async () => {
    const adapter = new MySqlWoRepository().getApprovalAdapter();
    expect(await adapter.prepareDecision!(run, actor, { reason: "Cancelled" }, "REJECTED")).toEqual({ rejectReason: "Cancelled" });
  });

  it("binds the immutable document to its version and recorded maker", async () => {
    const adapter = new MySqlWoRepository().getApprovalAdapter();
    const sql: string[] = [];
    const connection = { query: async (query: string) => {
      sql.push(query);
      if (query.includes("document_version")) return [[{ document_version: 2, created_by: "MAKER-1" }]];
      return [[{ woId: "WO-1", status: "PENDING_TARGET_KD_APPROVAL", estimatedHours: "3.250000", carId: "UNIT-1", fromDivisionId: 1, toDivisionId: 2 }]];
    } } as never;
    const locked = await adapter.lock(connection, ref, actor);
    expect(locked.version).toBe(2);
    expect(locked.makerId).toBe("MAKER-1");
    expect(sql[0]).toContain("FOR UPDATE");
    expect(sql.some(query => query.includes("UPDATE sm_jobdesc_wo"))).toBe(false);
  });

  it("blocks legacy approval step writes and final-status shortcuts", async () => {
    const repository = new MySqlWoRepository(() => ({}) as never);
    await assert.rejects(repository.approveStage({} as never, {} as never), /WO_TYPED_APPROVAL_REQUIRED/u);
    await assert.rejects(repository.updateStatus("WO-1", "APPROVED"), /WO_TYPED_APPROVAL_REQUIRED/u);
    await assert.rejects(repository.updateStatus("WO-1", "REJECTED"), /WO_TYPED_APPROVAL_REQUIRED/u);
  });
});
