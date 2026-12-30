import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {Pool} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {MySqlWarehouseRepository} from "@/repositories/warehouse/warehouse.repo";
import {sanitizeWarehouseGenericGridQuery} from "@/services/warehouse/query";
import {createWarehouseStorageLocationSchema,updateWarehouseStorageLocationSchema} from "@smsystem/contracts/warehouse";

const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase"} as ApiEnv;
const row=(warehouseId:number|null)=>({storageLocationId:42,warehouseId,warehouseCode:warehouseId?"SYN-TOOLS":null,warehouseName:warehouseId?"Synthetic tools":null,locationType:"GUDANG",label:"Rak A",zone:null,rack:null,shelf:null,isActive:1,itemCount:0});

function fixture(occupied=false){
 let warehouseId:number|null=7;
 const calls:Array<{sql:string;values:unknown[]}>=[],events:string[]=[];
 const connection={
  async beginTransaction(){events.push("begin");},async commit(){events.push("commit");},async rollback(){events.push("rollback");},release(){events.push("release");},
  async query(sql:string,values:unknown[]=[]){calls.push({sql,values});return [sql.includes("SELECT warehouse_id")?[{warehouse_id:warehouseId}]:sql.includes(" occupied ")?(occupied?[{id:"balance",occupied:1}]:[]):sql.includes("FOR SHARE")?(values[0]===7?[{id:7}]:[]):[row(warehouseId)]];},
  async execute(sql:string,values:unknown[]=[]){calls.push({sql,values});if(sql.includes("INSERT INTO"))warehouseId=values[1] as number|null;else if(values[1]===1)warehouseId=values[2] as number|null;return [{insertId:42,affectedRows:1}];},
 };
 const pool={async getConnection(){return connection;},async query(sql:string,values:unknown[]=[]){calls.push({sql,values});return [sql.includes("COUNT(*) AS total")?[{total:1}]:sql.includes("SELECT CAST(id AS CHAR)")?[{value:"7",label:"Synthetic tools"}]:[row(warehouseId)]];}} as unknown as Pool;
 return {repo:new MySqlWarehouseRepository(pool,env),calls,events};
}

test("location warehouse assignment binds an active canonical master within its write transaction",async()=>{
 const f=fixture(),saved=await f.repo.createStorageLocation(createWarehouseStorageLocationSchema.parse({locationType:"GUDANG",warehouseId:7,label:"Rak A"}));
 expect(saved).toMatchObject({warehouseId:7,warehouseName:"Synthetic tools"});
 expect(f.events).toEqual(["begin","commit","release"]);
 expect(f.calls[0].sql).toContain("FOR SHARE");expect(f.calls[0].values).toEqual([7]);
 const insert=f.calls.find(call=>call.sql.includes("INSERT INTO"))!;
 expect(insert.sql).toContain("warehouse_id");expect(insert.values.slice(0,2)).toEqual(["GUDANG",7]);
});

test("legacy location update omits warehouse assignment while explicit null clears it",async()=>{
 const f=fixture();
 const legacy=updateWarehouseStorageLocationSchema.parse({storageLocationId:42,label:"Rak diperbarui"});
 expect(legacy.warehouseId).toBe(undefined);
 expect((await f.repo.updateStorageLocation(legacy)).warehouseId).toBe(7);
 const update=f.calls.find(call=>call.sql.includes("UPDATE"))!;
 expect(update.values.slice(1,3)).toEqual([0,null]);
 expect(f.calls.some(call=>call.sql.includes("FOR SHARE"))).toBe(false);
 expect((await f.repo.updateStorageLocation({...legacy,warehouseId:null})).warehouseId).toBe(null);
 const parent=f.calls.findIndex(call=>call.sql.includes("FOR SHARE")),location=f.calls.findIndex(call=>call.sql.includes("FOR UPDATE"));
 expect(parent>=0&&parent<location).toBe(true);
 expect(f.calls[parent].values).toEqual([7]);
});

test("inactive or missing warehouse aborts a location write before mutation",async()=>{
 const f=fixture();
 await rejects(f.repo.createStorageLocation(createWarehouseStorageLocationSchema.parse({locationType:"GUDANG",warehouseId:999})),/WAREHOUSE_MASTER_NOT_ACTIVE/u);
 expect(f.events).toEqual(["begin","rollback","release"]);
 expect(f.calls.some(call=>call.sql.includes("INSERT INTO")||call.sql.includes("UPDATE"))).toBe(false);
 for(const warehouseId of [0,-1,1.5,"7"])expect(createWarehouseStorageLocationSchema.safeParse({locationType:"GUDANG",warehouseId}).success).toBe(false);
});

test("warehouse changes cannot reclassify occupied stock or physical presence without inventory posting",async()=>{
 const f=fixture(true);
 await rejects(f.repo.updateStorageLocation(updateWarehouseStorageLocationSchema.parse({storageLocationId:42,warehouseId:null})),/WAREHOUSE_LOCATION_STOCK_PRESENT/u);
 expect(f.calls.some(call=>call.sql.includes("FOR UPDATE"))).toBe(true);
 expect(f.calls.some(call=>call.sql.trim().startsWith("UPDATE"))).toBe(false);
 expect(f.events).toEqual(["begin","rollback","release"]);
});

test("location list returns canonical warehouse names and active references before UI filtering",async()=>{
 const f=fixture(),query=sanitizeWarehouseGenericGridQuery(new URLSearchParams({search:"tools",sortBy:"warehouseName",filter:"warehouseId:eq:7"}),"label");
 const listed=await f.repo.listStorageLocations({employeeId:"synthetic-reader",scope:{canViewAllUnits:true,canViewAssignedUnits:false,unitIds:[],divisionIds:[],managedDivisionIds:[]},query});
 expect(listed.rows[0].warehouseId).toBe(7);expect(listed.references?.warehouses).toEqual([{value:"7",label:"Synthetic tools"}]);
 expect(f.calls[0].sql).toContain("w.name LIKE ?");expect(f.calls[0].sql).toContain("ORDER BY w.name");
 expect(f.calls[0].sql).toContain("`sms_warehouse`.`wh_inventory_balances`");
 expect(f.calls[0].sql).toContain("b.qty <> 0 OR b.presence_active = 1");
 expect(f.calls[0].sql.includes("sc.status = 'IN_STORAGE'")).toBe(false);
 expect(f.calls[0].values.slice(0,6)).toEqual(Array(6).fill("%tools%"));
});
