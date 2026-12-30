import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {AuthUser} from "@smsystem/contracts/auth";
import type {ApiEnv} from "@/config/env";
import {PurchaseService} from "@/services/purchase/purchase.service";

const env={CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
test("return checks all sorted locked GR vendor identities before writing a mixed-supplier document",async()=>{
 const writes:unknown[]=[],locks:string[]=[];
 const connection={
  async query(sql:string,values:unknown[]){
   const id=String(values[0]);locks.push(id);expect(sql).toContain("FOR UPDATE");
   return [[{id,gr_id:`header-${id}`,vendor_id:id==="first"?"vendor-a":"vendor-b",po_item_id:`po-${id}`,accepted_qty:"1",accepted_returned_qty:"0"}],[]];
  },
  async execute(...input:unknown[]){writes.push(input);throw Error("MUST_NOT_WRITE");},
 };
 const service=new PurchaseService({} as never,env) as unknown as {returnGoods:(...input:unknown[])=>Promise<unknown>};
 await rejects(service.returnGoods(connection,{employeeId:"synthetic-actor"} as AuthUser,{type:"return.create",reason:"Synthetic vendor boundary",items:[{grItemId:"second"},{grItemId:"first"}]}),/RETURN_VENDOR_MISMATCH/u);
 expect(locks).toEqual(["first","second"]);expect(writes).toEqual([]);
});
