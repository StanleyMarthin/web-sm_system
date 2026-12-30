import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { PoolConnection } from "mysql2/promise";
import { documentHash } from "@/services/transactions/business-transaction";
import { loadApprovalPolicy, type LockedApprovalDocument } from "@/services/approval/approval.service";

const stage = { code: "SYNTHETIC_CHECK", permission: "SYNTHETIC_APPROVE", roleIds: [], employeeIds: ["SYNTHETIC-CHECKER"], requiredCount: 1 };
const policy = { version: "9007199254740993", makerChecker: true, stages: [stage] };
const step = { step_code: stage.code, stage_no: 1, permission_code: stage.permission, role_id: null,
  employee_id: stage.employeeIds[0], required_count: 1, minimum_amount: null, maximum_amount: null, currency_code: null, condition_code: null };
const document: LockedApprovalDocument = { version: 1, makerId: "SYNTHETIC-MAKER", document: { id: "synthetic-revision" } };
const reference = { subjectType: "PO_REVISION" as const, subjectId: "synthetic-revision" };

function connection(steps: object[], versions: object[] = [{ id: policy.version, policy_hash: documentHash(policy), maker_checker: 1 }]) {
  let reads = 0;
  return { query: async () => [reads++ === 0 ? versions : steps] } as unknown as PoolConnection;
}

test("configured approval preserves an exact workflow identity and requires an intact published policy", async () => {
  const env = { CORE_DB_NAME: "sms_db" };
  expect(await loadApprovalPolicy(connection([step]), env, reference, document)).toEqual({ ...policy, hash: documentHash(policy) });
  for (const versions of [[], [{ id: "1" }, { id: "2" }]]) {
    await rejects(loadApprovalPolicy(connection([step], versions), env, reference, document), /APPROVAL_POLICY_NOT_CONFIGURED/u);
  }
  await rejects(loadApprovalPolicy(connection([step], [{ id: policy.version, policy_hash: "stale", maker_checker: 1 }]), env, reference, document), /APPROVAL_POLICY_HASH_MISMATCH/u);
});

test("commercial amount, currency and conditional policies fail closed until their evaluator is verified", async () => {
  for (const conditions of [
    { minimum_amount: "1.0000" }, { maximum_amount: "100.0000" },
    { minimum_amount: "100.0000", maximum_amount: "1.0000" }, { minimum_amount: "-1.0000" },
    { currency_code: "IDR" }, { condition_code: "SYNTHETIC_CONDITION" },
  ]) {
    await rejects(loadApprovalPolicy(connection([{ ...step, ...conditions }]), { CORE_DB_NAME: "sms_db" }, reference, document), /APPROVAL_CONDITIONAL_POLICY_REQUIRES_REVIEW/u);
  }
  await rejects(loadApprovalPolicy(connection([]), { CORE_DB_NAME: "sms_db" }, reference, document), /APPROVAL_CONDITIONAL_POLICY_REQUIRES_REVIEW/u);
});

test("a missing approver, invalid quorum or permission cannot authorize a document", async () => {
  for (const invalid of [
    { employee_id: null }, { required_count: 0 }, { required_count: -1 },
    { required_count: 1.5 }, { required_count: "9007199254740993" }, { permission_code: "" },
  ]) {
    await rejects(loadApprovalPolicy(connection([{ ...step, ...invalid }]), { CORE_DB_NAME: "sms_db" }, reference, document), /APPROVAL_POLICY_INVALID/u);
  }
});
