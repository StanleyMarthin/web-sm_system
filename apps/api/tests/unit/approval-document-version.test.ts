import {expect,test} from "bun:test";
import {ApprovalCoordinator} from "@/services/approval/approval.service";
import type {AuthUser} from "@smsystem/contracts/auth";
import {rejects} from "node:assert/strict";

test("approval refuses invalid authoritative document versions before creating Redis runtime",async()=>{
 for(const version of [0,-1,1.5,Number.NaN,Number.MAX_SAFE_INTEGER+1]){
  let redisReached=false,rolledBack=false;
  const connection={async query(){return[[]];},async beginTransaction(){},async commit(){},async rollback(){rolledBack=true;},release(){}};
  const actor={employeeId:"synthetic-version-maker"} as AuthUser;
  const coordinator=new ApprovalCoordinator({PR:{async lock(){return{version,makerId:actor.employeeId,document:{synthetic:true}};}}},
   {async getConnection(){return connection;}} as never,async()=>{redisReached=true;throw Error("REDIS_MUST_NOT_BE_REACHED");},
   {CORE_DB_NAME:"sms_db",AUDIT_DB_NAME:"sms_log"} as never);
  await rejects(coordinator.start({subjectType:"PR",subjectId:"synthetic-version"},actor),/APPROVAL_DOCUMENT_VERSION_INVALID/u);
  expect(redisReached).toBe(false);expect(rolledBack).toBe(true);
 }
});
