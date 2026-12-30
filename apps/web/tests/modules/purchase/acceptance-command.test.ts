import { expect, test } from "bun:test";
import type { PurchaseWorkspace } from "@smsystem/contracts/purchase";
import { buildPurchaseCommand, purchaseActions, requestAcceptanceValues } from "@/modules/purchase/command-form";

const references: PurchaseWorkspace["references"] = {
  requests: [{ id: "canonical-pr", label: "PR / Synthetic", version: 3 }],
  wov: [{ id: "canonical-wov", label: "WOV / Synthetic", version: 7 }],
  requestItems: [], vendors: [], employees: [], items: [], locations: [], parties: [], orders: [], orderItems: [],
  approvalResults: [], receiptItems: [], wovItems: [], assignments: [], assignmentItems: [], cycleItems: [], responsibilities: [],
};
const action = purchaseActions.find(action => action.type === "request.accept")!;
const keys = { operationKey: "synthetic-operation", businessEventKey: "synthetic-business" };

test("Purchase acceptance binds the selected canonical PR or WOV to its server version", () => {
  for (const [subjectType, subjectId, version] of [["PR", "canonical-pr", 3], ["WOV", "canonical-wov", 7]] as const) {
    const values = requestAcceptanceValues(references, subjectType, subjectId);
    expect(buildPurchaseCommand(action, values, [], keys)).toEqual({ ...keys, type: "request.accept", subjectType, subjectId, expectedVersion: version });
  }
});

test("Purchase acceptance never invents a version for missing or mismatched references", () => {
  const unversioned = { ...references, requests: [{ id: "legacy-pr", label: "Legacy" }] };
  for (const values of [requestAcceptanceValues(references, "PR", "canonical-wov"), requestAcceptanceValues(unversioned, "PR", "legacy-pr")]) {
    expect(values.expectedVersion).toBe("");
    expect(() => buildPurchaseCommand(action, values, [], keys)).toThrow();
  }
});

test("shared assignment form selects PR or WOV without sending a hidden stale target",()=>{
  const assign=purchaseActions.find(action=>action.type==="assignment.set")!;
  expect(buildPurchaseCommand(assign,{assignmentSubjectType:"PR",prItemId:"pr-item",wovId:"stale-wov",employeeId:"employee",role:"ADMIN"},[],keys)).toEqual({...keys,type:"assignment.set",prItemId:"pr-item",employeeId:"employee",role:"ADMIN"});
  expect(buildPurchaseCommand(assign,{assignmentSubjectType:"WOV",wovId:"canonical-wov",prItemId:"stale-pr",employeeId:"employee",role:"HUNTER"},[],keys)).toEqual({...keys,type:"assignment.set",wovId:"canonical-wov",employeeId:"employee",role:"HUNTER"});
  expect(()=>buildPurchaseCommand(assign,{assignmentSubjectType:"WOV",prItemId:"stale-pr",employeeId:"employee",role:"HUNTER"},[],keys)).toThrow("Pilih WOV");
});
