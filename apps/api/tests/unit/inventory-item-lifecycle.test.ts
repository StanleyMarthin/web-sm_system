import { expect,test } from "bun:test";
import type { PoolConnection } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import type { AuthUser } from "@smsystem/contracts/auth";
import { applyItemLifecycle,InventoryItemLifecycleService } from "@/services/inventory/inventory-item-lifecycle.service";
import { warehouseItemLifecycleSchema } from "@smsystem/contracts/warehouse";

const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
const source={id:"source",item_code:"TEMP-1",item_name:"Unknown clip",part_number:null,item_category:"SPARE_PART",uom:"PCS",tracking_policy:"QUANTITY",verification_status:"PROVISIONAL",canonical_item_id:null,document_version:1,is_active:1};
const target={...source,id:"target",item_name:"Known clip",verification_status:"VERIFIED"};
async function rejects(action:Promise<unknown>,message:string){
  try{await action;}catch(error){expect((error as Error).message).toBe(message);return;}
  throw new Error(`Expected rejection: ${message}`);
}
const command={action:"REDIRECT" as const,itemId:"source",canonicalItemId:"target",expectedVersion:1,operationKey:"unit-operation",businessEventKey:"unit-event"};
function fake(overrides:{source?:Record<string,unknown>;target?:Record<string,unknown>;references?:Record<string,number>;dependents?:ReadonlyArray<unknown>;uomConfigured?:boolean}={}){
  const writes:Array<{sql:string;values:unknown[]}>=[];
  const connection={query:async(sql:string)=>{
    if(sql.includes("wh_uom"))return[overrides.uomConfigured===false?[]:[{id:"uom",code:"PCS",decimal_allowed:1}]];
    if(sql.startsWith("SELECT *"))return[[{...source,...overrides.source},{...target,...overrides.target}]];
    if(sql.startsWith("SELECT id"))return[overrides.dependents??[]];
    if(sql.startsWith("SELECT alias"))return[[{alias:"Old workshop name"}]];
    return[[{has_stock:0,has_reservations:0,has_loans:0,has_requests:0,has_purchase_requests:0,has_orders:0,has_vendor_work:0,...overrides.references}]];
  },execute:async(sql:string,values:unknown[])=>{writes.push({sql,values});return[{}];}} as unknown as PoolConnection;
  return{connection,writes};
}

test("provisional verification binds the exact version and verifier",async()=>{
  const f=fake();
  const result=await applyItemLifecycle(f.connection,env,{action:"VERIFY",itemId:"source",expectedVersion:1,operationKey:"verify",businessEventKey:"verify"},"authenticated-actor");
  expect(result).toEqual({itemId:"source",status:"VERIFIED",version:2,canonicalItemId:null});
  expect(f.writes[0].values).toEqual(["authenticated-actor",2,"source"]);
});
test("verification and redirect require a configured active base UOM without altering the provisional item",async()=>{
  for(const action of [{...command,action:"VERIFY" as const},command]){
    const f=fake({uomConfigured:false});await rejects(applyItemLifecycle(f.connection,env,action,"actor"),"INVENTORY_UOM_NOT_CONFIGURED");expect(f.writes.length).toBe(0);
  }
});
test("redirect copies aliases without rewriting historical inventory",async()=>{
  const f=fake();const result=await applyItemLifecycle(f.connection,env,command,"actor");
  expect(result.canonicalItemId).toBe("target");expect(f.writes.filter(row=>row.sql.startsWith("INSERT")).length).toBe(3);
  expect(f.writes.at(-1)?.values).toEqual(["target","actor",2,"source"]);
  expect(f.writes.some(row=>/UPDATE.*wh_inventory_/u.test(row.sql))).toBe(false);
});
for(const [name,overrides,error] of [
  ["stale version",{source:{document_version:2}},"ITEM_DOCUMENT_CHANGED"],
  ["missing unit",{source:{uom:null}},"ITEM_UOM_REQUIRED"],
  ["redirected source",{source:{canonical_item_id:"other"}},"ITEM_NOT_PROVISIONAL"],
  ["unverified target",{target:{verification_status:"PROVISIONAL"}},"ITEM_CANONICAL_NOT_VERIFIED"],
  ["incompatible tracking",{target:{tracking_policy:"INDIVIDUAL"}},"ITEM_REDIRECT_INCOMPATIBLE"],
  ["incompatible unit",{target:{uom:"KG"}},"ITEM_REDIRECT_INCOMPATIBLE"],
  ["live physical stock",{references:{has_stock:1}},"ITEM_REDIRECT_STOCK_REQUIRES_RECONCILIATION"],
  ["outstanding loan",{references:{has_loans:1}},"ITEM_REDIRECT_OUTSTANDING_DEMAND"],
  ["incoming redirect",{dependents:[{id:"old"}]},"ITEM_REDIRECT_HAS_DEPENDENTS"],
] as const)test(`redirect refuses ${name}`,async()=>{
  const f=fake(overrides);await rejects(applyItemLifecycle(f.connection,env,command,"actor"),error);expect(f.writes.length).toBe(0);
});
test("lifecycle cannot use a payload actor or actor without master permission",async()=>{
  expect(warehouseItemLifecycleSchema.safeParse({...command,actorId:"forged"}).success).toBe(false);
  let touched=false;const service=new InventoryItemLifecycleService({getConnection:async()=>{touched=true;throw new Error("unexpected database");}},env);
  await rejects(service.execute(command,{employeeId:"actor",permissions:[]} as unknown as AuthUser),"ITEM_LIFECYCLE_FORBIDDEN");expect(touched).toBe(false);
});
