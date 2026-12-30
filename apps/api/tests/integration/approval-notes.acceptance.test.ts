import { expect,test } from "bun:test";
import { rejects } from "node:assert/strict";
import type { RowDataPacket } from "mysql2/promise";
import type { ApprovalRedis } from "@/services/approval/approval.service";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createApprovalFixture } from "../../../../tools/acceptance/approval-fixture";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
actual("approval notes: reject reason survives uncertain cleanup, unchanged retry and Redis loss without another final result",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createApprovalFixture(pool,redis,{stages:2});
  let cleanupFailed=false;
  const transport:ApprovalRedis={get:key=>redis.get(key),set:(key,value,options)=>redis.set(key,value,options),async eval(script,options){if(script.includes("redis.call('DEL'")&&!cleanupFailed){cleanupFailed=true;throw Error("SYNTHETIC_CLEANUP_RESPONSE_LOST");}return redis.eval(script,options);}};
  const coordinator=f.withRedis(transport),run=await coordinator.start(f.reference,f.maker);
  await coordinator.decide(run.runKey,f.checker,"APPROVED",{notes:"Tahap awal diperiksa."});
  const [intermediate]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_approval_results WHERE pr_id=?",[f.prId]);expect(intermediate.length).toBe(0);
  await rejects(coordinator.decide(run.runKey,f.secondChecker,"REJECTED",{notes:"  Spesifikasi perlu diperbaiki.  "}),/SYNTHETIC_CLEANUP_RESPONSE_LOST/u);
  const frozen=await coordinator.get(run.runKey,f.secondChecker);expect(frozen.status).toBe("FINALIZING");
  const terminal=await coordinator.decide(run.runKey,f.secondChecker,"REJECTED",{notes:"Retry must not replace the frozen reason"});
  expect(terminal.finalizationToken).toBe(frozen.finalizationToken);
  const [rows]=await pool.query<RowDataPacket[]>("SELECT final_decision,final_evidence FROM sms_db.sm_approval_results WHERE pr_id=?",[f.prId]);expect(rows.length).toBe(1);expect(rows[0].final_decision).toBe("REJECTED");
  const evidence=typeof rows[0].final_evidence==="string"?JSON.parse(rows[0].final_evidence):rows[0].final_evidence;
  expect(evidence.decisionNotes).toEqual([{stageCode:"SYNTHETIC_STAGE_1",actorId:f.checker.employeeId,decision:"APPROVED",notes:"Tahap awal diperiksa."},{stageCode:"SYNTHETIC_STAGE_2",actorId:f.secondChecker.employeeId,decision:"REJECTED",notes:"Spesifikasi perlu diperbaiki."}]);
  expect(await redis.get(`approval:runtime:${run.runKey}`)).toBe(null);
  const recovered=await coordinator.get(run.runKey,f.maker);expect(recovered.status).toBe("TERMINAL");expect(recovered.decisionNotes).toEqual(evidence.decisionNotes);
  const [effects]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_item_master WHERE id=?",[f.effectId]);expect(effects.length).toBe(0);
 });
});
