import {expect,test} from "bun:test";
import type {AuthService} from "@/services/auth/auth.service";
import type {WebSession} from "@/services/auth/session.service";
import type {WarehouseService} from "@/services/warehouse/warehouse.service";
import {handleWarehouseStorageLocationCreateRoute,handleWarehouseStorageLocationsRoute,handleWarehouseMasterSaveRoute} from "@/routes/warehouse/warehouse.routes";

const session={user:{employeeId:"synthetic-actor",permissions:["WAREHOUSE_LOCATION_MANAGE","WAREHOUSE_VIEW"],scope:{canViewAllUnits:true,canViewAssignedUnits:false,unitIds:[],divisionIds:[],managedDivisionIds:[]}}} as unknown as WebSession;
const auth=(value:WebSession|null)=>({getCurrentSession:async()=>value}) as unknown as AuthService;
const request=(warehouseId:unknown=7)=>new Request("http://localhost/api/warehouse/storage-locations",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({locationType:"GUDANG",warehouseId,label:"Synthetic rack",userId:"forged"})});

test("location membership mutation requires existing location permission and a valid numeric reference",async()=>{
 let writes=0;
 const service={createStorageLocation:async(actor:WebSession,input:unknown)=>{writes++;expect(actor.user.employeeId).toBe(session.user.employeeId);return input;}} as unknown as WarehouseService;
 expect((await handleWarehouseStorageLocationCreateRoute(request(),auth(null),service)).status).toBe(401);
 expect((await handleWarehouseStorageLocationCreateRoute(request(),auth({...session,user:{...session.user,permissions:["WAREHOUSE_VIEW"]}}),service)).status).toBe(403);
 expect((await handleWarehouseStorageLocationCreateRoute(request(0),auth(session),service)).status).toBe(400);
 expect(writes).toBe(0);
 const saved=await handleWarehouseStorageLocationCreateRoute(request(),auth(session),service);
 expect(saved.status).toBe(200);expect((await saved.json()).data.warehouseId).toBe(7);expect(writes).toBe(1);
});

test("missing warehouse policy is explicit and location read returns reusable canonical references",async()=>{
 const missing={createStorageLocation:async()=>{throw new Error("WAREHOUSE_MASTER_NOT_ACTIVE");}} as unknown as WarehouseService;
 const denied=await handleWarehouseStorageLocationCreateRoute(request(),auth(session),missing);
 expect(denied.status).toBe(409);expect((await denied.json()).message).toContain("gudang yang aktif");
 const service={listStorageLocations:async()=>({data:[],meta:{page:1,limit:25,total:0,totalPages:1,hasNext:false,hasPrev:false},query:{},references:{warehouses:[{value:"7",label:"Synthetic tools"}]}})} as unknown as WarehouseService;
 const listed=await handleWarehouseStorageLocationsRoute(new Request("http://localhost/api/warehouse/storage-locations"),auth(session),service);
 expect(listed.status).toBe(200);expect((await listed.json()).references.warehouses).toEqual([{value:"7",label:"Synthetic tools"}]);
});

test("canonical warehouse mutation requires permission and binds the authenticated actor",async()=>{
 let writes=0;
 const service={saveWarehouse:async(actor:WebSession,input:unknown)=>{writes++;expect(actor.user.employeeId).toBe(session.user.employeeId);return input;}} as unknown as WarehouseService;
 const body={warehouseCode:"SYN",warehouseName:"Synthetic",warehouseType:"TOOLS",isActive:true,operationKey:"synthetic-op",businessEventKey:"synthetic-event"};
 const make=(data=body)=>new Request("http://localhost/api/warehouse/warehouses",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)});
 expect((await handleWarehouseMasterSaveRoute(make(),auth(null),service)).status).toBe(401);
 expect((await handleWarehouseMasterSaveRoute(make(),auth({...session,user:{...session.user,permissions:["WAREHOUSE_VIEW"]}}),service)).status).toBe(403);
 expect((await handleWarehouseMasterSaveRoute(make({...body,userId:"forged"} as typeof body),auth(session),service)).status).toBe(400);
 expect(writes).toBe(0);
 expect((await handleWarehouseMasterSaveRoute(make(),auth(session),service)).status).toBe(200);expect(writes).toBe(1);
});
