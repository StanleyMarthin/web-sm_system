import {expect,test} from "bun:test";
import type {Pool} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {MySqlWarehouseRepository} from "@/repositories/warehouse/warehouse.repo";
import {sanitizeWarehouseGenericGridQuery} from "@/services/warehouse/query";

test("Warehouse legacy responses retain quantity and nullable compatibility fields without disclosing prices",async()=>{
 const queries:string[]=[];
 const pool={async query(sql:string){queries.push(sql);return [sql.includes("COUNT(*) AS total")?[{total:1}]:sql.includes("mu.id AS usageId")?[{usageId:"usage",qty:"999999999999.123456",pricePerUnit:123,totalPrice:861}]:[{itemId:"item",isActive:1,latestPrice:987,aliasCount:0,usageCount:7}]];}} as unknown as Pool;
 const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase"} as ApiEnv;
 const repo=new MySqlWarehouseRepository(pool,env),scope={canViewAllUnits:true,canViewAssignedUnits:false,unitIds:[],divisionIds:[],managedDivisionIds:[]};
 const items=await repo.listItems({employeeId:"warehouse",scope,query:sanitizeWarehouseGenericGridQuery(new URLSearchParams({sortBy:"latestPrice"}),"itemName")});
 expect(items.rows[0].latestPrice).toBe(null);expect(items.rows[0].usageCount).toBe(7);
 const usage=await repo.listMaterialUsage({employeeId:"warehouse",scope,query:sanitizeWarehouseGenericGridQuery(new URLSearchParams({sortBy:"totalPrice"}),"usageDate")});
 expect(usage.rows[0]).toMatchObject({quantityExact:"999999999999.123456",pricePerUnit:null,totalPrice:null});
 expect(queries.some(sql=>sql.includes("mp.price_per_unit")||sql.includes("mu.total_price")||sql.includes("mu.price_per_unit"))).toBe(false);
});
