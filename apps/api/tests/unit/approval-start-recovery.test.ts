import {expect,test} from "bun:test";
import type {AuthUser} from "@smsystem/contracts/auth";
import {ApprovalCoordinator} from "@/services/approval/approval.service";
const reference={subjectType:"WAREHOUSE_REQUEST" as const,subjectId:"synthetic"},actor={employeeId:"synthetic-actor"} as AuthUser;
test("post-commit approval recovery returns a sanitized warning and never invents approval",async()=>{
 for(const [failure,expected] of [[new Error("APPROVAL_POLICY_NOT_CONFIGURED"),"APPROVAL_POLICY_NOT_CONFIGURED"],[new Error("untrusted driver token=private"),"APPROVAL_START_UNAVAILABLE"],[new Error("APPROVAL_ALREADY_FINALIZED"),null]] as const){
  const coordinator={start:async()=>{throw failure;}} as unknown as ApprovalCoordinator;
  expect(await ApprovalCoordinator.prototype.startAfterCommit.call(coordinator,reference,actor,2)).toBe(expected);
 }
});
test("post-commit approval recovery binds the saved canonical identity and version",async()=>{
 let call:unknown;
 const coordinator={start:async(...args:unknown[])=>{call=args;}} as unknown as ApprovalCoordinator;
 expect(await ApprovalCoordinator.prototype.startAfterCommit.call(coordinator,reference,actor,7)).toBe(null);
 expect(call).toEqual([reference,actor,7]);
});
