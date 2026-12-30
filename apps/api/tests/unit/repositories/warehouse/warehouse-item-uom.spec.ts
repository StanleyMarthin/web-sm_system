import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {Pool} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {MySqlWarehouseRepository} from "@/repositories/warehouse/warehouse.repo";
import {createWarehouseItemSchema} from "@smsystem/contracts/warehouse";

const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase"} as ApiEnv;
function fixture(configured=true,used=false){
 const events:string[]=[],queries:string[]=[],writes:string[]=[];
 const current={id:"item",uom:"pcs",item_category:"SPARE_PART",tracking_policy:"QUANTITY",document_version:1,canonical_item_id:null,brand_name:null,specification:null};
 const connection={async beginTransaction(){events.push("begin");},async commit(){events.push("commit");},async rollback(){events.push("rollback");},release(){events.push("release");},
  async query(sql:string){queries.push(sql);return[sql.includes("wh_uom")?(configured?[{id:"unit",code:"pcs",decimal_allowed:1}]:[]):sql.includes("SELECT *")?[current]:[{used:used?1:0}]];},
  async execute(sql:string){writes.push(sql);return[{}];},};
 const pool={async getConnection(){return connection;},async query(){return[[{itemId:"item",itemName:"Synthetic item",itemCategory:"SPARE_PART",uom:"pcs",isActive:1}]];}} as unknown as Pool;
 return{repo:new MySqlWarehouseRepository(pool,env),events,queries,writes};
}
const input=createWarehouseItemSchema.parse({itemName:"Synthetic item",itemCategory:"SPARE_PART",uom:"pcs"});
test("master create holds an active base unit on the write connection and keeps a null provisional unit possible",async()=>{
 const f=fixture();await f.repo.createItem(input);expect(f.events).toEqual(["begin","commit","release"]);expect(f.queries[0]).toContain("FOR SHARE");expect(f.writes.length).toBe(1);
 const unknown=fixture(false);await unknown.repo.createItem({...input,uom:null});expect(unknown.queries.length).toBe(0);expect(unknown.events).toEqual(["begin","commit","release"]);
});
test("master create and update roll back before mutation for an unregistered base unit",async()=>{
 for(const action of ["create","update"]){const f=fixture(false);await rejects(action==="create"?f.repo.createItem(input):f.repo.updateItem({...input,itemId:"item",expectedVersion:1}),/INVENTORY_UOM_NOT_CONFIGURED/u);expect(f.writes.length).toBe(0);expect(f.events).toEqual(["begin","rollback","release"]);}
});
test("used item identity immutability still precedes attempted unit replacement",async()=>{
 const f=fixture(true,true);await rejects(f.repo.updateItem({...input,itemId:"item",expectedVersion:1,uom:"kg"}),/WAREHOUSE_ITEM_IDENTITY_IN_USE/u);expect(f.writes.length).toBe(0);expect(f.queries.some(sql=>sql.includes("wh_uom"))).toBe(false);
});
