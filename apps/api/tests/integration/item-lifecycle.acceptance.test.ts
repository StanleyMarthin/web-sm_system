import { randomUUID } from "node:crypto";
import { expect,test } from "bun:test";
import type { Pool,RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { MySqlWarehouseRepository } from "@/repositories/warehouse/warehouse.repo";
import { applyItemLifecycle,InventoryItemLifecycleService } from "@/services/inventory/inventory-item-lifecycle.service";
import { createWarehouseItemSchema } from "@smsystem/contracts/warehouse";
import { createPrRequestSchema } from "@smsystem/contracts/pr";
import { MySqlPrRepository } from "@/repositories/pr/pr.repo";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { executeInventory } from "../../../../tools/acceptance/inventory-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
const keys=()=>({operationKey:`item:${randomUUID()}`,businessEventKey:`item:${randomUUID()}`});
async function rows(pool:Pool,sql:string,values:unknown[]=[]){return(await pool.query<RowDataPacket[]>(sql,values))[0];}

test("item identity contract preserves separate brand and specification with bounded input",()=>{
 const input={itemName:"Synthetic bearing",itemCategory:"SPARE_PART",brandName:" Synthetic brand ",specification:" 20 x 47 mm ",description:"Separate storage note"};
 expect(createWarehouseItemSchema.parse(input)).toMatchObject({brandName:"Synthetic brand",specification:"20 x 47 mm",description:"Separate storage note"});
 expect(()=>createWarehouseItemSchema.parse({...input,brandName:"x".repeat(101)})).toThrow();
 expect(()=>createWarehouseItemSchema.parse({...input,specification:"x".repeat(4001)})).toThrow();
});

actual("canonical item brand/specification roundtrip preserves legacy omissions and used identity",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE"]),repo=new MySqlWarehouseRepository(pool,env);
  const input=createWarehouseItemSchema.parse({itemName:`Synthetic branded item ${randomUUID()}`,itemCategory:"SPARE_PART",uom:"pcs",brandName:"Synthetic bearing brand",specification:"20 x 47 mm",description:"Separate storage note"});
  const item=await repo.createItem(input);expect(item).toMatchObject({brandName:input.brandName,specification:input.specification,description:input.description});
  const listed=await repo.listItems({employeeId:f.actors.KD.employeeId,scope:f.actors.KD.scope,query:{page:1,limit:50,search:input.itemName,sortBy:"itemName",sortDirection:"asc",view:null,filters:[],dateFrom:null,dateTo:null}});
  expect(listed.rows.find(row=>row.itemId===item.itemId)).toMatchObject({brandName:input.brandName,specification:input.specification});
  const {brandName,specification,...legacy}=input;
  const preserved=await repo.updateItem({...legacy,itemId:item.itemId,expectedVersion:1});
  expect(preserved).toMatchObject({brandName,specification});
  const cleared=await repo.updateItem({...input,itemId:item.itemId,expectedVersion:2,brandName:null,specification:null});expect(cleared).toMatchObject({brandName:null,specification:null,description:input.description});
  await expect(repo.updateItem({...legacy,itemId:f.inventory.itemId,expectedVersion:1,brandName:"Different identity"})).rejects.toThrow("WAREHOUSE_ITEM_IDENTITY_IN_USE");
  const source=await repo.createItem(input),target=await repo.createItem({...input,brandName:"Other bearing brand"}),lifecycle=new InventoryItemLifecycleService(pool,env);
  await lifecycle.execute({...keys(),action:"VERIFY",itemId:target.itemId,expectedVersion:1},f.actors.KD);
  await expect(lifecycle.execute({...keys(),action:"REDIRECT",itemId:source.itemId,canonicalItemId:target.itemId,expectedVersion:1},f.actors.KD)).rejects.toThrow("ITEM_REDIRECT_INCOMPATIBLE");
 });
});

actual("AC-20: provisional SKU verifies and redirects with replay, alias search and unchanged historical ledger",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE"]),service=new InventoryItemLifecycleService(pool,env),repo=new MySqlWarehouseRepository(pool,env);
  const actor=f.actors.KD,source=f.inventory.itemId;
  const original=(await rows(pool,"SELECT item_name,item_code FROM sms_warehouse.wh_item_master WHERE id=?",[source]))[0];
  const target=await repo.createItem(createWarehouseItemSchema.parse({itemName:`Synthetic canonical ${randomUUID()}`,itemCategory:"SPARE_PART",uom:"pcs",partNumber:"QA-PART-20",trackingPolicy:"QUANTITY"}));
  expect(target.verificationStatus).toBe("PROVISIONAL");expect(target.partNumber).toBe("QA-PART-20");
  const verification={...keys(),action:"VERIFY",itemId:target.itemId,expectedVersion:1};
  const verified=await service.execute(verification,actor);expect(verified.status).toBe("VERIFIED");
  expect(await service.execute(verification,actor)).toEqual(verified);
  await expect(service.execute({...keys(),action:"REDIRECT",itemId:source,canonicalItemId:target.itemId,expectedVersion:1},actor)).rejects.toThrow("ITEM_REDIRECT_STOCK_REQUIRES_RECONCILIATION");
  for(const balance of [f.inventory.firstBalanceId,f.inventory.secondBalanceId])await executeInventory(pool,{businessEventKey:`drain:${randomUUID()}`,movementType:"CONSUMPTION",items:[{itemId:source,quantity:"10",sourceBalanceId:balance}]});
  const history=await rows(pool,"SELECT * FROM sms_warehouse.wh_inventory_movement_items WHERE item_id=? ORDER BY id",[source]);
  const positions=await rows(pool,"SELECT * FROM sms_warehouse.wh_inventory_balances WHERE item_id=? ORDER BY id",[source]);
  const redirect={...keys(),action:"REDIRECT",itemId:source,canonicalItemId:target.itemId,expectedVersion:1};
  const redirected=await service.execute(redirect,actor);expect(await service.execute(redirect,actor)).toEqual(redirected);
  const current=(await rows(pool,"SELECT verification_status,canonical_item_id,is_active FROM sms_warehouse.wh_item_master WHERE id=?",[source]))[0];
  expect(current).toEqual({verification_status:"REDIRECTED",canonical_item_id:target.itemId,is_active:0});
  expect(await rows(pool,"SELECT * FROM sms_warehouse.wh_inventory_movement_items WHERE item_id=? ORDER BY id",[source])).toEqual(history);
  expect(await rows(pool,"SELECT * FROM sms_warehouse.wh_inventory_balances WHERE item_id=? ORDER BY id",[source])).toEqual(positions);
  const search=await repo.listItems({employeeId:actor.employeeId,scope:actor.scope,query:{page:1,limit:50,search:String(original.item_code),sortBy:"itemName",sortDirection:"asc",view:null,filters:[],dateFrom:null,dateTo:null}});
  expect(search.rows.some(item=>item.itemId===target.itemId&&item.verificationStatus==="VERIFIED")).toBe(true);
  await expect(service.execute({...keys(),action:"VERIFY",itemId:source,expectedVersion:2},actor)).rejects.toThrow("ITEM_NOT_PROVISIONAL");
 });
});

actual("AC-20 safeguards: stale edit, incompatible redirect and identity edits after stock usage fail closed",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE"]),service=new InventoryItemLifecycleService(pool,env),repo=new MySqlWarehouseRepository(pool,env),actor=f.actors.KD;
  const code=`K${randomUUID().slice(0,8).toUpperCase()}`;
  await pool.execute("INSERT INTO sms_warehouse.wh_uom (id,code,name,dimension,decimal_allowed,is_active,created_by) VALUES (?,?,?,'MASS',1,1,?)",[randomUUID(),code,"Synthetic lifecycle mass unit",actor.employeeId]);
  const input=createWarehouseItemSchema.parse({itemName:`Synthetic provisional ${randomUUID()}`,itemCategory:"SPARE_PART",uom:code});
  const target=await repo.createItem(input);await service.execute({...keys(),action:"VERIFY",itemId:target.itemId,expectedVersion:1},actor);
  await expect(service.execute({...keys(),action:"REDIRECT",itemId:f.inventory.itemId,canonicalItemId:target.itemId,expectedVersion:1},actor)).rejects.toThrow("ITEM_REDIRECT_INCOMPATIBLE");
  await expect(repo.updateItem({...input,itemId:target.itemId,expectedVersion:1})).rejects.toThrow("WAREHOUSE_ITEM_CHANGED");
  await expect(repo.updateItem({...input,itemId:f.inventory.itemId,expectedVersion:1,uom:code})).rejects.toThrow("WAREHOUSE_ITEM_IDENTITY_IN_USE");
  const current=(await rows(pool,"SELECT item_name,item_category,uom FROM sms_warehouse.wh_item_master WHERE id=?",[target.itemId]))[0];
  const edited=await repo.updateItem({...input,itemId:target.itemId,expectedVersion:2,itemName:String(current.item_name)+" revised"});
  expect(edited.verificationStatus).toBe("PROVISIONAL");expect(edited.verifiedBy).toBe(null);expect(edited.documentVersion).toBe(3);
  await expect(service.execute({...keys(),action:"VERIFY",itemId:target.itemId,expectedVersion:2},actor)).rejects.toThrow("ITEM_DOCUMENT_CHANGED");
  await expect(service.execute({...keys(),action:"VERIFY",itemId:target.itemId,expectedVersion:3},{...actor,permissions:[]})).rejects.toThrow("ITEM_LIFECYCLE_FORBIDDEN");
 });
});

actual("AC-20 concurrency: redirect and new canonical PR demand cannot both commit",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE"]),service=new InventoryItemLifecycleService(pool,env),repo=new MySqlWarehouseRepository(pool,env),actor=f.actors.KD;
  const input=createWarehouseItemSchema.parse({itemName:`Synthetic concurrent item ${randomUUID()}`,itemCategory:"SPARE_PART",uom:"pcs"});
  const source=await repo.createItem(input),target=await repo.createItem({...input,itemName:input.itemName+" canonical"});
  await service.execute({...keys(),action:"VERIFY",itemId:target.itemId,expectedVersion:1},actor);
  const lock=await pool.getConnection();await lock.beginTransaction();await lock.query("SELECT id FROM sms_warehouse.wh_item_master WHERE id=? FOR UPDATE",[source.itemId]);
  const pr=new MySqlPrRepository(()=>pool,env),requester=f.actors.OP;
  const redirect=service.execute({...keys(),action:"REDIRECT",itemId:source.itemId,canonicalItemId:target.itemId,expectedVersion:1},actor);
  const create=pr.create({actorId:requester.employeeId,actorName:requester.fullName,divisionName:requester.divisionName!,scope:requester.scope},createPrRequestSchema.parse({...keys(),carId:f.carId,targetDivisionId:f.divisionId,items:[{masterItemId:source.itemId,itemName:source.itemName,qty:1,uom:"pcs",originType:"LOKAL"}]}));
  const settled=Promise.allSettled([redirect,create]);
  try{await new Promise(resolve=>setTimeout(resolve,40));await lock.commit();}finally{lock.release();}
  const result=await settled;
  expect(result.filter(row=>row.status==="fulfilled").length).toBe(1);
  const current=(await rows(pool,"SELECT is_active,canonical_item_id FROM sms_warehouse.wh_item_master WHERE id=?",[source.itemId]))[0];
  const demands=(await rows(pool,"SELECT COUNT(*) total FROM sms_purchase.pur_pr_items WHERE item_id=?",[source.itemId]))[0];
  if(result[0].status==="fulfilled"){expect(current.is_active).toBe(0);expect(Number(demands.total)).toBe(0);}
  else{expect(current.is_active).toBe(1);expect(current.canonical_item_id).toBe(null);expect(Number(demands.total)).toBe(1);}
 });
});

actual("AC-20 posting race: a receipt waiting behind a frozen redirect cannot repopulate the retired SKU",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE"]),repo=new MySqlWarehouseRepository(pool,env),service=new InventoryItemLifecycleService(pool,env),actor=f.actors.KD;
  for(const balance of [f.inventory.firstBalanceId,f.inventory.secondBalanceId])await executeInventory(pool,{businessEventKey:`drain:${randomUUID()}`,movementType:"CONSUMPTION",items:[{itemId:f.inventory.itemId,quantity:"10",sourceBalanceId:balance}]});
  const target=await repo.createItem(createWarehouseItemSchema.parse({itemName:`Synthetic receipt target ${randomUUID()}`,itemCategory:"SPARE_PART",uom:"pcs"}));
  await service.execute({...keys(),action:"VERIFY",itemId:target.itemId,expectedVersion:1},actor);
  const redirect=await pool.getConnection();await redirect.beginTransaction();
  await redirect.query("SELECT id FROM sms_warehouse.wh_item_master WHERE id=? FOR UPDATE",[f.inventory.itemId]);
  const event=`frozen-receipt:${randomUUID()}`;
  const receipt=executeInventory(pool,{businessEventKey:event,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",destination:f.inventory.first}]}).then(()=>({posted:true as const,error:""}),error=>({posted:false as const,error:(error as Error).message}));
  try{
    await new Promise(resolve=>setTimeout(resolve,40));
    await applyItemLifecycle(redirect,env,{...keys(),action:"REDIRECT",itemId:f.inventory.itemId,canonicalItemId:target.itemId,expectedVersion:1},actor.employeeId);
    await redirect.commit();
  }catch(error){await redirect.rollback();throw error;}finally{redirect.release();}
  expect(await receipt).toEqual({posted:false,error:"INVENTORY_ITEM_NOT_FOUND"});
  const balances=await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE item_id=? ORDER BY id",[f.inventory.itemId]);
  expect(balances.map(balance=>String(balance.qty))).toEqual(["0.000000","0.000000"]);
  expect(Number((await rows(pool,"SELECT COUNT(*) total FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?",[event]))[0].total)).toBe(0);
 });
});
