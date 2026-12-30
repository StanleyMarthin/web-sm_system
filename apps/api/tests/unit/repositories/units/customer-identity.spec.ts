import {expect,test} from "bun:test";
import assert from "node:assert/strict";
import {UnitsRepository} from "@/repositories/units/units.repo";
import {createUnitRequestSchema} from "@smsystem/contracts/unit";
import {mapUnitsError} from "@/routes/units/units.routes";
const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client"};
test("unit creation refuses ambiguous customer identity before writes and rolls back",async()=>{
 const writes:string[]=[];let rolledBack=false,committed=false;
 const pool={getConnection:async()=>pool,beginTransaction:async()=>{},commit:async()=>{committed=true;},rollback:async()=>{rolledBack=true;},release:()=>{},
 query:async(sql:string)=>sql.includes("FROM cars WHERE")?[[]]:sql.includes("owner_name AS ownerName")?[[{id:"customer-a",ownerName:"Same"},{id:"customer-b",ownerName:"same"}]]:[[{unitId:"SYN-CUSTOMER",unitName:"Synthetic",unitType:"VIRTUAL"}]],
 execute:async(sql:string)=>{writes.push(sql);return[{affectedRows:1}];}};
 const repo=new UnitsRepository(()=>pool as never,env as never);
 await assert.rejects(repo.createUnit({actorId:"SYN-MAKER",input:createUnitRequestSchema.parse({unitId:"SYN-CUSTOMER",unitName:"Synthetic",unitType:"VIRTUAL",customerName:"Same"})}),/UNIT_CUSTOMER_AMBIGUOUS/);
 expect(writes).toEqual([]);expect(rolledBack).toBe(true);expect(committed).toBe(false);
});
test("ambiguous customer conflict returns actionable409 with existing error contract",async()=>{
 const response=mapUnitsError(new Request("http://localhost/api/units"),new Error("UNIT_CUSTOMER_AMBIGUOUS"));
 expect(response.status).toBe(409);expect((await response.json()).errorCode).toBe("UNIT_CUSTOMER_AMBIGUOUS");
});
