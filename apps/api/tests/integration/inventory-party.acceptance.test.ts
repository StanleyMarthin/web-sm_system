import {randomUUID} from "node:crypto";
import {rejects} from "node:assert/strict";
import {expect,test} from "bun:test";
import type {Pool,RowDataPacket} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {DefaultInventoryService} from "@/services/inventory/inventory.service";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createOperationalFixture} from "../../../../tools/acceptance/operational-fixture";
import {commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
async function rows(pool:Pool,sql:string,values:unknown[]=[]){return(await pool.query<RowDataPacket[]>(sql,values))[0];}
actual("typed parties reuse canonical masters through authorized concurrent registration and searchable private reference contracts",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE","INVENTORY_VIEW"]),service=new DefaultInventoryService(pool,env),customer=randomUUID(),vendor=randomUUID();
  await pool.execute("INSERT INTO sms_client.sm_portal_accounts(id,owner_slug,owner_name,access_code_hash,is_active) VALUES (?,?,'Synthetic registered customer','NO-LOGIN',1)",[customer,`SYN-${customer}`]);
  await pool.execute("INSERT INTO sms_purchase.pur_vendors(id,vendor_code,vendor_name,is_active) VALUES (?,?,'Synthetic registered vendor',1)",[vendor,`SYN-${vendor}`]);
  for(const [partyType,referenceId,column] of [["EMPLOYEE",f.actors.OP.employeeId,"employee_id"],["CUSTOMER",customer,"customer_account_id"],["DIVISION",String(f.actors.OP.divisionId),"division_id"],["VENDOR",vendor,"vendor_id"]] as const){
   const command={...keys(),action:"REGISTER_PARTY",partyType,referenceId};
   const results=await Promise.all(Array.from({length:5},()=>service.execute(command,f.actors.KD)));
   expect(results).toEqual(Array.from({length:5},()=>results[0]));
   expect(await service.execute({...command,...keys()},f.actors.KD)).toEqual(results[0]);
   const saved=await rows(pool,`SELECT id,party_type,name,is_active FROM sms_warehouse.wh_inventory_parties WHERE ${column}=?`,[referenceId]);
   expect(saved.length).toBe(1);expect(saved[0]).toMatchObject({id:results[0].id,party_type:partyType,is_active:1});
   const refs=await service.read("references",f.actors.KD,false,{reference:"partySubjects",search:referenceId,limit:5});
   expect(refs.rows.some(row=>row.id===`${partyType}:${referenceId}`)).toBe(true);
   expect(Object.keys(refs.rows.find(row=>row.id===`${partyType}:${referenceId}`)!)).toEqual(["id","name"]);
   const parties=await service.read("references",f.actors.KD,false,{reference:"parties",search:results[0].id,limit:5});
   expect(parties.rows.some(row=>row.id===results[0].id)).toBe(true);
   const operations=await rows(pool,"SELECT CAST(id AS CHAR) id,actor_employee_id FROM sms_db.sm_transaction_operations WHERE business_event_key=?",[command.businessEventKey]);
   expect(operations.length).toBe(1);expect(operations[0].actor_employee_id).toBe(f.actors.KD.employeeId);
   expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_log.log_audit_trails WHERE table_name='business_operations' AND record_id=?",[operations[0].id]))[0].n)).toBe(1);
  }
 });
});
actual("typed party guards reject unauthorized registration, inactive master, forged type and duplicate canonical identities",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE","INVENTORY_VIEW"]),service=new DefaultInventoryService(pool,env);
  const command={...keys(),action:"REGISTER_PARTY",partyType:"EMPLOYEE",referenceId:f.actors.OP.employeeId};
  await rejects(service.execute(command,{...f.actors.KD,permissions:[]}),/INVENTORY_FORBIDDEN/u);
  await rejects(service.execute({...command,partyType:"CUSTOMER"},f.actors.KD),/INVENTORY_PARTY_REFERENCE_NOT_FOUND/u);
  await pool.execute("UPDATE sms_db.sm_employee SET is_active=0 WHERE employee_id=?",[f.actors.OP.employeeId]);
  await rejects(service.execute(command,f.actors.KD),/INVENTORY_PARTY_REFERENCE_NOT_FOUND/u);
  await pool.execute("UPDATE sms_db.sm_employee SET is_active=1 WHERE employee_id=?",[f.actors.OP.employeeId]);
  const saved=await service.execute(command,f.actors.KD);
  const connection=await pool.getConnection();
  try{
   await connection.beginTransaction();
   await rejects(connection.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Duplicate employee',1)",[randomUUID(),f.actors.OP.employeeId]),error=>(error as {code?:string}).code==="ER_DUP_ENTRY");
   await rejects(connection.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,name,is_active) VALUES (?,'EMPLOYEE','Missing typed reference',1)",[randomUUID()]),error=>(error as {code?:string}).code==="ER_CHECK_CONSTRAINT_VIOLATED");
   await rejects(connection.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,name,is_active) VALUES (?,'COMPANY','Duplicate active company',1)",[randomUUID()]),error=>(error as {code?:string}).code==="ER_DUP_ENTRY");
   expect((await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_parties WHERE employee_id=?",[f.actors.OP.employeeId]))[0].id).toBe(saved.id);
  }finally{await connection.rollback();connection.release();}
 });
});
