import { expect,test } from "bun:test";
import { rejects } from "node:assert/strict";
import { ApprovalCoordinator,type ApprovalRun } from "@/services/approval/approval.service";
import type { AuthUser } from "@smsystem/contracts/auth";

test("approval keeps actor-bound notes in frozen runtime without changing the business document",async()=>{
 const actor={employeeId:"synthetic-checker",roleId:2,permissions:["CHECK"]} as AuthUser;
 const document={id:"synthetic-pr",quantity:"1.000001"};
 const run={runKey:"a".repeat(64),subject:{subjectType:"PR",subjectId:document.id,documentVersion:1,documentHash:"stable-document-hash"},makerId:"synthetic-maker",document,baseDocument:document,policy:{version:"1",hash:"frozen-policy",makerChecker:true,stages:[{code:"CHECK",permission:"CHECK",roleIds:[2],employeeIds:[],requiredCount:1},{code:"FINAL",permission:"FINAL",roleIds:[3],employeeIds:[],requiredCount:1}]},stageIndex:0,status:"PENDING",votes:{}} as ApprovalRun;
 const {documentHash:hash}=await import("@/services/transactions/business-transaction");run.subject.documentHash=hash(document);
 let saved:ApprovalRun|undefined;
 const connection={async beginTransaction(){},async commit(){},async rollback(){},release(){}};
 const coordinator=new ApprovalCoordinator({PR:{async lock(){return{version:1,makerId:run.makerId,document};}}},{async getConnection(){return connection;}} as never,async()=>({async eval(_script:unknown,options:{arguments:string[]}){saved=JSON.parse(options.arguments[1]);return 1;}}) as never,{} as never);
 coordinator.get=async()=>structuredClone(run);
 const result=await coordinator.decide(run.runKey,actor,"APPROVED",{notes:"  Jumlah sesuai kebutuhan.  ",actorId:"forged"});
 expect(saved?.decisionNotes).toEqual([{stageCode:"CHECK",actorId:actor.employeeId,decision:"APPROVED",notes:"Jumlah sesuai kebutuhan."}]);
 expect(result.subject.documentHash).toBe(run.subject.documentHash);expect(result.stageIndex).toBe(1);
 for(const notes of [42,"x".repeat(2001)])await rejects(coordinator.decide(run.runKey,actor,"APPROVED",{notes}),/APPROVAL_NOTES_INVALID/u);
});
