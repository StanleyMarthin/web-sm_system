import {randomUUID} from "node:crypto";
import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {Pool,RowDataPacket} from "mysql2/promise";
import {loadVerifiedLocalPool} from "../../../../tools/schema/runner";
import {insertAuditLog} from "../../src/repositories/audit/audit.repo";
import {emitTransactionEvent,runBusinessTransaction} from "../../src/services/transactions/business-transaction";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={CORE_DB_NAME:"sms_db",AUDIT_DB_NAME:"sms_log"};
const rows=async(pool:Pool,sql:string,values:unknown[]=[])=> (await pool.query<RowDataPacket[]>(sql,values))[0];
async function actor(pool:Pool,length:number){
 const id=`QA-AUDIT-${randomUUID().replaceAll("-","")}`.padEnd(50,"X").slice(0,length);
 const [result]=await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) SELECT ?,'Synthetic audit actor width','SYNTHETIC-NO-LOGIN',role_id,division_id,1 FROM sms_db.sm_employee WHERE employee_id='SM-03.004'",[id]);
 if((result as {affectedRows:number}).affectedRows!==1)throw new Error("SYNTHETIC_SEEDED_ACTOR_REQUIRED");
 return id;
}

actual("audit actor compatibility:36,37and50-character canonical employee IDs retain exact identity across atomic writes and replay",async()=>{
 const {pool}=await loadVerifiedLocalPool();
 try{
  for(const width of [36,37,50]){
   const employeeId=await actor(pool,width),itemId=randomUUID(),operationKey=`audit-width:${randomUUID()}`,businessEventKey=`audit-width:${randomUUID()}`;
   const input={operationKey,businessEventKey,operationType:"acceptance.audit_width",actorId:employeeId,request:{itemId,quantity:"0.000001"}};
   let actions=0;
   const execute=()=>runBusinessTransaction(pool,env,input,async connection=>{
    actions++;
    await connection.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,is_active,created_by) VALUES (?,?,'Synthetic audit width item','SPARE_PART','pcs',1,?)",[itemId,`QA-${itemId}`,employeeId]);
    await insertAuditLog(connection,"sms_warehouse","sms_log",{actorId:employeeId,actorName:"Synthetic audit actor width",action:"acceptance.audit_width.create",module:"wh_item_master",recordId:itemId,newValue:{quantity:"0.000001"}});
    await emitTransactionEvent(connection,env,{eventType:"acceptance.audit_width",aggregateReference:itemId,payload:{actorId:employeeId,quantity:"0.000001"}});
    return{id:itemId,quantity:"0.000001"};
   });
   const saved=await Promise.all(Array.from({length:4},execute));
   expect(actions).toBe(1);expect(saved).toEqual(Array.from({length:4},()=>({id:itemId,quantity:"0.000001"})));
   const item=(await rows(pool,"SELECT created_by FROM sms_warehouse.wh_item_master WHERE id=?",[itemId]))[0];
   expect(item.created_by).toBe(employeeId);
   const audits=await rows(pool,"SELECT performed_by,new_data FROM sms_log.log_audit_trails WHERE table_name='wh_item_master' AND record_id=?",[itemId]);
   expect(audits.length).toBe(1);expect(audits[0].performed_by).toBe(employeeId);
   expect(typeof audits[0].new_data==="string"?JSON.parse(audits[0].new_data):audits[0].new_data).toEqual({quantity:"0.000001"});
   const operation=(await rows(pool,"SELECT actor_employee_id,CAST(id AS CHAR) id FROM sms_db.sm_transaction_operations WHERE operation_key=?",[operationKey]))[0];
   expect(operation.actor_employee_id).toBe(employeeId);
   const operationAudit=await rows(pool,"SELECT performed_by FROM sms_log.log_audit_trails WHERE table_name='business_operations' AND record_id=?",[operation.id]);
   expect(operationAudit.length).toBe(1);expect(operationAudit[0].performed_by).toBe(employeeId);
   expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='acceptance.audit_width' AND aggregate_reference=?",[itemId]))[0].n)).toBe(1);
  }
 }finally{await pool.end();}
});

actual("audit actor compatibility:50-character actor rollback is atomic, system actor remains nullable and overlength identities never execute",async()=>{
 const {pool}=await loadVerifiedLocalPool();
 try{
  const employeeId=await actor(pool,50),recordId=randomUUID(),operationKey=`audit-rollback:${randomUUID()}`,businessEventKey=`audit-rollback:${randomUUID()}`;
  const input={operationKey,businessEventKey,operationType:"acceptance.audit_width",actorId:employeeId,request:{recordId}};
  await rejects(runBusinessTransaction(pool,env,input,async connection=>{
   await connection.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,is_active,created_by) VALUES (?,?,'Synthetic audit rollback item','SPARE_PART','pcs',1,?)",[recordId,`QA-${recordId}`,employeeId]);
   await insertAuditLog(connection,"sms_warehouse","sms_log",{actorId:employeeId,actorName:"Synthetic audit actor width",action:"acceptance.audit_width.rollback",module:"wh_item_master",recordId,newValue:{quantity:"1.000001"}});
   await emitTransactionEvent(connection,env,{eventType:"acceptance.audit_width",aggregateReference:recordId,payload:{actorId:employeeId}});
   throw new Error("SYNTHETIC_AUDIT_WIDTH_ROLLBACK");
  }),/SYNTHETIC_AUDIT_WIDTH_ROLLBACK/u);
  const counts=(await rows(pool,"SELECT (SELECT COUNT(*) FROM sms_warehouse.wh_item_master WHERE id=?) items,(SELECT COUNT(*) FROM sms_log.log_audit_trails WHERE record_id=?) audits,(SELECT COUNT(*) FROM sms_db.sm_transaction_operations WHERE operation_key=?) operations,(SELECT COUNT(*) FROM sms_db.sm_transaction_outbox WHERE aggregate_reference=?) events",[recordId,recordId,operationKey,recordId]))[0];
  expect(counts).toEqual({items:"0",audits:"0",operations:"0",events:"0"});
  let executed=false;
  await rejects(runBusinessTransaction(pool,env,{...input,actorId:employeeId+"X"},async()=>{executed=true;return{id:recordId};}),/INVALID_OPERATION_IDENTITY/u);
  expect(executed).toBe(false);
  const connection=await pool.getConnection();
  try{
   await connection.beginTransaction();
   await insertAuditLog(connection,"sms_warehouse","sms_log",{actorId:null,actorName:"Sistem",action:"acceptance.audit_width.system",module:"business_operations",recordId});
   const [system]=await connection.query<RowDataPacket[]>("SELECT performed_by FROM sms_log.log_audit_trails WHERE record_id=?",[recordId]);
   expect(system.length).toBe(1);expect(system[0].performed_by).toBe(null);
  }finally{await connection.rollback();connection.release();}
 }finally{await pool.end();}
});
