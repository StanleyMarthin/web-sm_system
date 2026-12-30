import {randomUUID} from "node:crypto";
import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {ResultSetHeader,RowDataPacket} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {MySqlWarehouseRepository} from "@/repositories/warehouse/warehouse.repo";
import {sanitizeWarehouseGenericGridQuery} from "@/services/warehouse/query";
import {createWarehouseStorageLocationSchema,updateWarehouseStorageLocationSchema} from "@smsystem/contracts/warehouse";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createInventoryFixture,executeInventory,acceptanceActorId,acceptanceTransactionEnv} from "../../../../tools/acceptance/inventory-fixture";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase"} as ApiEnv;
const scope={canViewAllUnits:true,canViewAssignedUnits:false,unitIds:[],divisionIds:[],managedDivisionIds:[]};

actual("Warehouse occupancy follows canonical balances without a legacy Stock Card and clears after consumption",async()=>{
 await withVerifiedServices(async({pool})=>{
  const inventory=await createInventoryFixture(pool,"1"),repo=new MySqlWarehouseRepository(pool,env);
  const query=sanitizeWarehouseGenericGridQuery(new URLSearchParams({search:inventory.itemId,limit:"25"}),"label");
  const read=()=>repo.listStorageLocations({employeeId:acceptanceActorId,scope,query});
  const occupied=await read();expect(occupied.total).toBe(2);
  expect(occupied.rows.map(row=>row.itemCount)).toEqual([1,1]);
  await executeInventory(pool,{businessEventKey:`occupancy:${randomUUID()}`,movementType:"CONSUMPTION",items:[
   {itemId:inventory.itemId,quantity:"1",sourceBalanceId:inventory.firstBalanceId},
   {itemId:inventory.itemId,quantity:"1",sourceBalanceId:inventory.secondBalanceId},
  ]});
  expect((await read()).rows.map(row=>row.itemCount)).toEqual([0,0]);
 });
});

actual("Warehouse membership: canonical warehouse selection, legacy omission, active validation and paged filtering preserve location identity",async()=>{
 await withVerifiedServices(async({pool})=>{
  const marker=randomUUID().slice(0,8),repo=new MySqlWarehouseRepository(pool,env),ids:number[]=[];
  for(const type of ["RESTORE","STOCK","BAHAN","TOOLS"]){
   const [inserted]=await pool.execute<ResultSetHeader>("INSERT INTO sms_warehouse.wh_warehouses(code,name,type,is_active) VALUES (?,?,?,1)",[`QA-${type}-${marker}`,`Synthetic ${type} ${marker}`,type]);
   ids.push(inserted.insertId);
  }
  const saved=await repo.createStorageLocation(createWarehouseStorageLocationSchema.parse({locationType:"GUDANG",warehouseId:ids[0],label:`Synthetic rack ${marker}`}));
  expect(saved.warehouseId).toBe(ids[0]);expect(saved.warehouseName).toBe(`Synthetic RESTORE ${marker}`);
  const updated=await repo.updateStorageLocation(updateWarehouseStorageLocationSchema.parse({storageLocationId:saved.storageLocationId,label:`Synthetic rack updated ${marker}`}));
  expect(updated.warehouseId).toBe(ids[0]);expect(updated.storageLocationId).toBe(saved.storageLocationId);
  const moved=await repo.updateStorageLocation(updateWarehouseStorageLocationSchema.parse({storageLocationId:saved.storageLocationId,warehouseId:ids[3]}));
  expect(moved.warehouseId).toBe(ids[3]);expect(moved.warehouseCode).toBe(`QA-TOOLS-${marker}`);
  const query=sanitizeWarehouseGenericGridQuery(new URLSearchParams({search:marker,sortBy:"warehouseName",limit:"1",filter:`warehouseId:eq:${ids[3]}`}),"label");
  const listed=await repo.listStorageLocations({employeeId:"synthetic-membership-reader",scope,query});
  expect(listed.rows.length).toBe(1);expect(listed.total).toBe(1);expect(listed.rows[0].storageLocationId).toBe(saved.storageLocationId);
  expect(listed.references?.warehouses.filter(row=>ids.some(id=>row.value===String(id))).length).toBe(4);
  await pool.execute("UPDATE sms_warehouse.wh_warehouses SET is_active=0 WHERE id=?",[ids[3]]);
  await rejects(repo.updateStorageLocation(updateWarehouseStorageLocationSchema.parse({storageLocationId:saved.storageLocationId,warehouseId:ids[3],label:"Rejected synthetic update"})),/WAREHOUSE_MASTER_NOT_ACTIVE/u);
  const [afterDenied]=await pool.query<RowDataPacket[]>("SELECT warehouse_id,label FROM sms_warehouse.wh_storage_locations WHERE id=?",[saved.storageLocationId]);
  expect(afterDenied[0].warehouse_id).toBe(ids[3]);expect(afterDenied[0].label).toBe(`Synthetic rack updated ${marker}`);
  const legacy=await repo.updateStorageLocation(updateWarehouseStorageLocationSchema.parse({storageLocationId:saved.storageLocationId,rack:"B"}));
  expect(legacy.warehouseId).toBe(ids[3]);
  const inactiveReferences=await repo.listStorageLocations({employeeId:"synthetic-membership-reader",scope,query});
  expect(inactiveReferences.references?.warehouses.some(row=>row.value===String(ids[3]))).toBe(false);
  const cleared=await repo.updateStorageLocation(updateWarehouseStorageLocationSchema.parse({storageLocationId:saved.storageLocationId,warehouseId:null}));
  expect(cleared.warehouseId).toBe(null);expect(cleared.warehouseName).toBe(null);
  const stocked=await createInventoryFixture(pool,"1");
  await rejects(repo.updateStorageLocation(updateWarehouseStorageLocationSchema.parse({storageLocationId:stocked.first.locationId,warehouseId:ids[0]})),/WAREHOUSE_LOCATION_STOCK_PRESENT/u);
  const [unchanged]=await pool.query<RowDataPacket[]>("SELECT warehouse_id FROM sms_warehouse.wh_storage_locations WHERE id=?",[stocked.first.locationId]);
  expect(unchanged[0].warehouse_id).toBe(null);
 });
});

actual("Warehouse master: idempotent create, stale edit and occupied/deactivation guards use one audited transaction",async()=>{
 await withVerifiedServices(async({pool})=>{
  await createInventoryFixture(pool,"1");
  const repo=new MySqlWarehouseRepository(pool,{...env,...acceptanceTransactionEnv}),marker=randomUUID().slice(0,8);
  const command={operationKey:`master:${randomUUID()}`,businessEventKey:`master:${randomUUID()}`,warehouseCode:`SYN-${marker}`,warehouseName:`Synthetic master ${marker}`,warehouseType:"TOOLS" as const,isActive:true};
  const saved=await repo.saveWarehouse(command,acceptanceActorId);
  expect(await repo.saveWarehouse(command,acceptanceActorId)).toEqual(saved);
  const [operations]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?",[command.operationKey]);expect(operations.length).toBe(1);
  const duplicate={...command,operationKey:`master:${randomUUID()}`,businessEventKey:`master:${randomUUID()}`};
  await rejects(repo.saveWarehouse(duplicate,acceptanceActorId),/WAREHOUSE_MASTER_CODE_EXISTS/u);
  const expected={warehouseCode:saved.warehouseCode,warehouseName:saved.warehouseName,warehouseType:saved.warehouseType,isActive:saved.isActive};
  const edit={...duplicate,warehouseId:saved.warehouseId,expected,warehouseName:`Synthetic renamed ${marker}`};
  const renamed=await repo.saveWarehouse(edit,acceptanceActorId);expect(renamed.warehouseName).toBe(edit.warehouseName);
  await rejects(repo.saveWarehouse({...edit,operationKey:`master:${randomUUID()}`,businessEventKey:`master:${randomUUID()}`},acceptanceActorId),/WAREHOUSE_MASTER_CHANGED/u);
  const location=await repo.createStorageLocation(createWarehouseStorageLocationSchema.parse({locationType:"GUDANG",warehouseId:saved.warehouseId,label:`Synthetic empty ${marker}`}));
  const deactivate={...edit,operationKey:`master:${randomUUID()}`,businessEventKey:`master:${randomUUID()}`,isActive:false,expected:{...expected,warehouseName:renamed.warehouseName}};
  await rejects(repo.saveWarehouse(deactivate,acceptanceActorId),/WAREHOUSE_MASTER_ACTIVE_LOCATIONS/u);
  await repo.updateStorageLocation(updateWarehouseStorageLocationSchema.parse({storageLocationId:location.storageLocationId,isActive:false}));
  const inactive=await repo.saveWarehouse({...deactivate,operationKey:`master:${randomUUID()}`,businessEventKey:`master:${randomUUID()}`},acceptanceActorId);expect(inactive.isActive).toBe(false);
  await rejects(repo.createStorageLocation(createWarehouseStorageLocationSchema.parse({locationType:"GUDANG",warehouseId:saved.warehouseId,label:"Synthetic forbidden inactive"})),/WAREHOUSE_MASTER_NOT_ACTIVE/u);
  const query=sanitizeWarehouseGenericGridQuery(new URLSearchParams({search:marker,limit:"1",sortBy:"locationCount",sortDirection:"desc"}),"warehouseName");
  const result=await repo.listWarehouses({employeeId:acceptanceActorId,scope,query});expect(result.total).toBe(1);expect(result.rows[0].locationCount).toBe(1);expect(result.rows[0].warehouseId).toBe(saved.warehouseId);
 });
});
