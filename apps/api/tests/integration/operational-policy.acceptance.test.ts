import { randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import type { Pool, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import type { AuthUser } from "@smsystem/contracts/auth";
import { MySqlVendorRepository } from "@/repositories/vendor/vendor.repo";
import { createVendorRequestSchema } from "@smsystem/contracts/vendor";
import { MySqlPrRepository } from "@/repositories/pr/pr.repo";
import { createPrRequestSchema } from "@smsystem/contracts/pr";
import { ApprovalCoordinator } from "@/services/approval/approval.service";
import { createPurchaseApprovalAdapters } from "@/services/purchase/purchase-approval";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log",CLIENT_DB_NAME:"sms_client"} as ApiEnv;
const keys=()=>({operationKey:`policy:${randomUUID()}`,businessEventKey:`policy:${randomUUID()}`});

actual("business amendment: member recommendation requires KD submission, KP then PM, and separate Purchase receipt",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await createOperationalFixture(pool),created=await f.create();
    const coordinator=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env),reference={subjectType:"PR" as const,subjectId:created.prId};
    await expect(coordinator.start(reference,f.actors.OP)).rejects.toThrow("APPROVAL_SUBMIT_FORBIDDEN");
    const run=await coordinator.start(reference,f.actors.KD);
    expect(run.makerId).toBe(f.actors.KD.employeeId);
    expect(run.policy.stages.map(stage=>stage.code)).toEqual(["PENDING_KP","PENDING_MP"]);
    await coordinator.decide(run.runKey,f.actors.KP,"APPROVED");
    await coordinator.decide(run.runKey,f.actors.PM,"APPROVED");
    const purchase=new PurchaseService(pool,env);
    await expect(purchase.execute(f.actors.OP,{...keys(),type:"request.accept",subjectType:"PR",subjectId:created.prId,expectedVersion:1})).rejects.toThrow("FORBIDDEN");
    await expect(purchase.execute(f.actors.KD,{...keys(),type:"request.accept",subjectType:"PR",subjectId:created.prId,expectedVersion:1})).rejects.toThrow("PURCHASE_ACCEPT_FORBIDDEN");
    await expect(purchase.execute(f.actors.KEPALA_GUDANG,{...keys(),type:"request.accept",subjectType:"PR",subjectId:created.prId,expectedVersion:1})).rejects.toThrow("PURCHASE_ACCEPT_FORBIDDEN");
    await purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"request.accept",subjectType:"PR",subjectId:created.prId,expectedVersion:1});
    const [rows]=await pool.query<RowDataPacket[]>("SELECT requested_by,submitted_by,purchase_received_by,status FROM sms_purchase.pur_pr_header WHERE id=?",[created.prId]);
    expect(rows[0].requested_by).toBe(f.actors.OP.employeeId);expect(rows[0].submitted_by).toBe(f.actors.KD.employeeId);expect(rows[0].purchase_received_by).toBe(f.actors.KD_PURCHASE.employeeId);expect(rows[0].status).toBe("HUNTING");
    const [count]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_purchase.pur_pr_header WHERE id=?",[created.prId]);expect(Number(count[0].n)).toBe(1);
    await redis.del(`approval:runtime:${run.runKey}`);await redis.del(`approval:subject:PR:${created.prId}:1`);
    const recovered=await coordinator.statusForSubject(reference,f.actors.OP);expect(recovered.status).toBe("TERMINAL");expect(recovered.decision).toBe("APPROVED");
  });
});

actual("business amendment: direct KP submission skips KP and assigned QA is routed before PM",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await createOperationalFixture(pool),created=await f.create(f.actors.KP);
    await pool.execute("INSERT INTO sms_db.employee_managed_divisions(employee_id,division_id) VALUES (?,?)",[f.actors.QA.employeeId,f.divisionId]);
    const coordinator=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env);
    const run=await coordinator.start({subjectType:"PR",subjectId:created.prId},f.actors.KP);
    expect(run.policy.stages.map(stage=>stage.code)).toEqual(["PENDING_ADV","PENDING_MP"]);
    await expect(coordinator.decide(run.runKey,f.actors.KP,"APPROVED")).rejects.toThrow("APPROVAL_STAGE_FORBIDDEN");
    await coordinator.decide(run.runKey,f.actors.QA,"APPROVED");
    await coordinator.decide(run.runKey,f.actors.PM,"APPROVED");
  });
});

actual("business amendment: member material requires KD; KD and configured routine tools route to Staff verification",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await createOperationalFixture(pool),service=new DefaultInventoryService(pool,env);
    const coordinator=new ApprovalCoordinator(service.approvalAdapters(),pool,async()=>redis,env);
    const request=async(actor:AuthUser,purpose:"MATERIAL"|"LOAN")=>service.execute({...keys(),action:"REQUEST",carId:f.carId,items:[{itemId:f.inventory.itemId,quantity:"1.000000",purpose,...(purpose==="LOAN"?{returnDeadlineAt:new Date(Date.now()+86400000).toISOString()}:{})}]},actor);
    const member=await request(f.actors.OP,"MATERIAL"),kd=await request(f.actors.KD,"MATERIAL");
    expect((await coordinator.start({subjectType:"WAREHOUSE_REQUEST",subjectId:member.id},f.actors.OP)).policy.stages[0].code).toBe("PENDING_KD");
    expect((await coordinator.start({subjectType:"WAREHOUSE_REQUEST",subjectId:kd.id},f.actors.KD)).policy.stages[0].code).toBe("PENDING_WAREHOUSE_VERIFICATION");
    await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_category='TOOLS' WHERE id=?",[f.inventory.itemId]);
    await service.execute({...keys(),action:"REQUEST_POLICY",itemId:f.inventory.itemId,policy:{version:1,needType:"ROUTINE_TOOLS",category:"TOOLS",purposes:["LOAN"],requesterRoles:["MEMBER"]}},f.actors.KEPALA_GUDANG);
    const routine=await request(f.actors.OP,"LOAN"),run=await coordinator.start({subjectType:"WAREHOUSE_REQUEST",subjectId:routine.id},f.actors.OP);
    expect(run.policy.stages[0].code).toBe("PENDING_WAREHOUSE_VERIFICATION");
    await expect(coordinator.decide(run.runKey,f.actors.OP,"APPROVED")).rejects.toThrow();
    await coordinator.decide(run.runKey,f.actors.KEPALA_GUDANG,"APPROVED");
  });
});

actual("business amendment: KP requires explicit division and QA configuration preserves the frozen route",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await createOperationalFixture(pool),repo=new MySqlPrRepository(()=>pool,env);
    await expect(repo.create({actorId:f.actors.KP.employeeId,actorName:f.actors.KP.fullName,divisionName:"Synthetic",scope:f.actors.KP.scope},createPrRequestSchema.parse({...keys(),carId:f.carId,items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic unallocated need",qty:1,uom:"pcs"}]}))).rejects.toThrow("DIVISION_ALLOCATION_REQUIRED");
    const workflow=randomUUID();
    await pool.execute("INSERT INTO sms_db.sm_approval_workflows(id,workflow_code,workflow_name,is_active) VALUES (?,?,'Synthetic optional QA configuration',1)",[workflow,`QA-${workflow}`]);
    const [version]=await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_approval_workflow_versions(workflow_id,version_number,transaction_type,is_published,effective_from,policy_hash,maker_checker) VALUES (?,1,'PR',1,UTC_TIMESTAMP(3),?,1)",[workflow,"0".repeat(64)]);
    try{
      await pool.execute("INSERT INTO sms_db.sm_approval_workflow_steps(workflow_version_id,step_code,stage_no,employee_id,permission_code,required_count,condition_code) VALUES (?,'QA',2,?,'PR_APPROVE',1,'QA_SKIP')",[version.insertId,f.actors.QA.employeeId]);
      const coordinator=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env),first=await f.create();
      const run=await coordinator.start({subjectType:"PR",subjectId:first.prId},f.actors.KD);
      expect(run.policy.stages.map(stage=>stage.code)).toEqual(["PENDING_KP","PENDING_MP"]);
      await pool.execute("UPDATE sms_db.sm_approval_workflow_steps SET condition_code='QA_REQUIRED' WHERE workflow_version_id=?",[version.insertId]);
      expect((await coordinator.start({subjectType:"PR",subjectId:first.prId},f.actors.KD)).runKey).toBe(run.runKey);
      const second=await f.create(),required=await coordinator.start({subjectType:"PR",subjectId:second.prId},f.actors.KD);
      expect(required.policy.stages.map(stage=>stage.code)).toEqual(["PENDING_KP","PENDING_ADV","PENDING_MP"]);
      await coordinator.decide(required.runKey,f.actors.KP,"APPROVED");await coordinator.decide(required.runKey,f.actors.QA,"APPROVED");await coordinator.decide(required.runKey,f.actors.PM,"APPROVED");
    }finally{await pool.execute("UPDATE sms_db.sm_approval_workflows SET is_active=0 WHERE id=?",[workflow]);}
  });
});

actual("business amendment: WOV recommendation and Purchase receipt retain one document without commercial authorization",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await createOperationalFixture(pool,["PURCHASE_WOV_MANAGE","PURCHASE_VENDOR_MANAGE"]),repo=new MySqlVendorRepository(()=>pool,env);
    const wov=await repo.create({actorId:f.actors.OP.employeeId,actorName:f.actors.OP.fullName,divisionName:"Synthetic",scope:f.actors.OP.scope},createVendorRequestSchema.parse({...keys(),carId:f.carId,targetDivisionId:f.divisionId,vendorName:"Uncommitted vendor recommendation",items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic WOV need",quantity:1,uom:"pcs"}]}));
    const coordinator=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env),reference={subjectType:"WOV" as const,subjectId:wov.wovId};
    await expect(coordinator.start(reference,f.actors.OP)).rejects.toThrow("APPROVAL_SUBMIT_FORBIDDEN");
    const run=await coordinator.start(reference,f.actors.KD);
    await coordinator.decide(run.runKey,f.actors.KP,"APPROVED");await coordinator.decide(run.runKey,f.actors.PM,"APPROVED");
    const purchase=new PurchaseService(pool,env);
    await purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"request.accept",subjectType:"WOV",subjectId:wov.wovId,expectedVersion:1});
    const vendor=await purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"vendor.save",code:`QA-${randomUUID()}`,name:"Synthetic uncommitted vendor",active:true});
    const [items]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?",[wov.wovId]);
    const assignment=await purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"wov.assign",wovId:wov.wovId,vendorId:vendor.id,items:[{wovItemId:String(items[0].id),qty:"1"}]});
    await expect(coordinator.start({subjectType:"WOV_ASSIGNMENT",subjectId:assignment.id},f.actors.KD_PURCHASE)).rejects.toThrow("APPROVAL_POLICY_NOT_CONFIGURED");
    await expect(purchase.execute(f.actors.KD_PURCHASE,{...keys(),type:"wov.release",assignmentId:assignment.id,expectedVersion:1,approvalResultId:run.resultId??randomUUID()})).rejects.toThrow("FINAL_APPROVAL_REQUIRED");
    const [headers]=await pool.query<RowDataPacket[]>("SELECT requested_by,submitted_by,purchase_received_by FROM sms_purchase.vnd_wo_vendor WHERE id=?",[wov.wovId]);
    expect(headers).toHaveLength(1);expect(headers[0].requested_by).toBe(f.actors.OP.employeeId);expect(headers[0].submitted_by).toBe(f.actors.KD.employeeId);expect(headers[0].purchase_received_by).toBe(f.actors.KD_PURCHASE.employeeId);
    const [events]=await pool.query<RowDataPacket[]>("SELECT payload FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=? AND event_type='notification.requested'",[`WOV:${wov.wovId}`]);
    expect(events.some(row=>(typeof row.payload==="string"?JSON.parse(row.payload):row.payload).employeeIds.includes(f.actors.KD_PURCHASE.employeeId))).toBe(true);
  });
});

actual("business amendment: Staff routine issue validates stock and sends durable Head notification",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await createOperationalFixture(pool),service=new DefaultInventoryService(pool,env);
    await service.execute({...keys(),action:"REQUEST_POLICY",itemId:f.inventory.itemId,policy:{version:1,needType:"ROUTINE",category:"SPARE_PART",purposes:["MATERIAL"],requesterRoles:["MEMBER"]}},f.actors.KEPALA_GUDANG);
    const request=await service.execute({...keys(),action:"REQUEST",carId:f.carId,items:[{itemId:f.inventory.itemId,quantity:"20",purpose:"MATERIAL"}]},f.actors.OP);
    const coordinator=new ApprovalCoordinator(service.approvalAdapters(),pool,async()=>redis,env),run=await coordinator.start({subjectType:"WAREHOUSE_REQUEST",subjectId:request.id},f.actors.OP);
    expect(run.policy.stages.map(stage=>stage.code)).toEqual(["PENDING_WAREHOUSE_VERIFICATION"]);
    await coordinator.decide(run.runKey,f.actors.STAFF_GUDANG,"APPROVED");
    const [items]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?",[request.id]);
    const materialCustodian=randomUUID();
    await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic routine material custodian',1)",[materialCustodian,f.actors.OP.employeeId]);
    const command={...keys(),action:"FULFILL" as const,requestItemId:String(items[0].id),expectedVersion:1,sourceBalanceId:f.inventory.firstBalanceId,destination:{...f.inventory.second,custodianPartyId:materialCustodian},quantity:"20"};
    await expect(service.execute(command,f.actors.STAFF_GUDANG)).rejects.toThrow("INVENTORY_INSUFFICIENT_AVAILABLE");
    await expect(service.execute({...command,...keys(),quantity:"3"},{...f.actors.OP,permissions:[]})).rejects.toThrow("FORBIDDEN");
    await service.execute({...command,...keys(),quantity:"3"},f.actors.STAFF_GUDANG);
    const [balances]=await pool.query<RowDataPacket[]>("SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]);expect(String(balances[0].qty)).toBe("7.000000");
    const [events]=await pool.query<RowDataPacket[]>("SELECT payload FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=? AND event_type='notification.requested'",[request.id]);
    expect(events.some(row=>(typeof row.payload==="string"?JSON.parse(row.payload):row.payload).employeeIds.includes(f.actors.KEPALA_GUDANG.employeeId))).toBe(true);
  });
});

actual("TC-34: current KD role is required even when an old session retains approval permission",async()=>{
  await withVerifiedServices(async({pool,redis})=>{
    const f=await createOperationalFixture(pool),service=new DefaultInventoryService(pool,env);
    const request=await service.execute({...keys(),action:"REQUEST",carId:f.carId,items:[{itemId:f.inventory.itemId,quantity:"1",purpose:"MATERIAL"}]},f.actors.OP);
    const coordinator=new ApprovalCoordinator(service.approvalAdapters(),pool,async()=>redis,env),run=await coordinator.start({subjectType:"WAREHOUSE_REQUEST",subjectId:request.id},f.actors.OP);
    await pool.execute("UPDATE sms_db.sm_employee SET role_id=? WHERE employee_id=?",[f.actors.KP.roleId,f.actors.KD.employeeId]);
    await expect(coordinator.decide(run.runKey,f.actors.KD,"APPROVED")).rejects.toThrow("APPROVAL_ACTOR_REVOKED");
    expect((await coordinator.get(run.runKey,f.actors.OP)).status).toBe("PENDING");
  });
});
