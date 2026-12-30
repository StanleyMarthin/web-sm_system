import {randomUUID} from "node:crypto";
import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {ApiEnv} from "@/config/env";
import type {RowDataPacket} from "mysql2/promise";
import {MySqlWarehouseRepository} from "@/repositories/warehouse/warehouse.repo";
import {InventoryItemLifecycleService} from "@/services/inventory/inventory-item-lifecycle.service";
import {postInventory} from "@/services/inventory/inventory-engine";
import {runBusinessTransaction} from "@/services/transactions/business-transaction";
import {createWarehouseItemSchema} from "@smsystem/contracts/warehouse";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createOperationalFixture} from "../../../../tools/acceptance/operational-fixture";
import {executeInventory} from "../../../../tools/acceptance/inventory-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
const keys=()=>({operationKey:`uom:${randomUUID()}`,businessEventKey:`uom:${randomUUID()}`});
actual("base UOM: unregistered or inactive unit cannot enter master verification or a posting, null provisional identity stays unknown",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE"]),repo=new MySqlWarehouseRepository(pool,env),lifecycle=new InventoryItemLifecycleService(pool,env),actor=f.actors.KD;
  const code=`U${randomUUID().slice(0,8).toUpperCase()}`,input=createWarehouseItemSchema.parse({itemName:`Synthetic base unit guard ${randomUUID()}`,itemCategory:"SPARE_PART",uom:code});
  await rejects(repo.createItem(input),/INVENTORY_UOM_NOT_CONFIGURED/u);
  const [none]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_item_master WHERE item_name=?",[input.itemName]);expect(Number(none[0].n)).toBe(0);
  const provisional=await repo.createItem({...input,uom:null});expect(provisional.uom).toBe(null);
  await rejects(lifecycle.execute({...keys(),action:"VERIFY",itemId:provisional.itemId,expectedVersion:1},actor),/ITEM_UOM_REQUIRED/u);
  await rejects(repo.updateItem({...input,itemId:provisional.itemId,expectedVersion:1}),/INVENTORY_UOM_NOT_CONFIGURED/u);
  await pool.execute("UPDATE sms_warehouse.wh_item_master SET uom=? WHERE id=?",[code,provisional.itemId]);
  const before=await pool.query<RowDataPacket[]>("SELECT verification_status,document_version FROM sms_warehouse.wh_item_master WHERE id=?",[provisional.itemId]);
  await rejects(lifecycle.execute({...keys(),action:"VERIFY",itemId:provisional.itemId,expectedVersion:1},actor),/INVENTORY_UOM_NOT_CONFIGURED/u);
  const event=keys().businessEventKey;
  await rejects(executeInventory(pool,{businessEventKey:event,movementType:"OPENING_BALANCE",items:[{itemId:provisional.itemId,quantity:"1",destination:f.inventory.first}]}),/INVENTORY_UOM_NOT_CONFIGURED/u);
  expect((await pool.query<RowDataPacket[]>("SELECT verification_status,document_version FROM sms_warehouse.wh_item_master WHERE id=?",[provisional.itemId]))[0]).toEqual(before[0]);
  const [unposted]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?",[event]);expect(Number(unposted[0].n)).toBe(0);
  await pool.execute("INSERT INTO sms_warehouse.wh_uom (id,code,name,dimension,decimal_allowed,is_active,created_by) VALUES (?,?,?,'COUNT',0,0,?)",[randomUUID(),code,"Synthetic inactive base unit",actor.employeeId]);
  await rejects(repo.createItem(input),/INVENTORY_UOM_NOT_CONFIGURED/u);
  await rejects(lifecycle.execute({...keys(),action:"VERIFY",itemId:provisional.itemId,expectedVersion:1},actor),/INVENTORY_UOM_NOT_CONFIGURED/u);
  await pool.execute("UPDATE sms_warehouse.wh_uom SET is_active=1 WHERE code=?",[code]);
  expect((await lifecycle.execute({...keys(),action:"VERIFY",itemId:provisional.itemId,expectedVersion:1},actor)).status).toBe("VERIFIED");
  await rejects(executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:provisional.itemId,quantity:"0.5",destination:f.inventory.first}]}),/INVENTORY_UOM_FRACTION_FORBIDDEN/u);
  const command={businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE" as const,items:[{itemId:provisional.itemId,quantity:"2",destination:f.inventory.first}]};
  const result=await executeInventory(pool,command);expect(await executeInventory(pool,command)).toEqual(result);
  const [snapshot]=await pool.query<RowDataPacket[]>("SELECT CAST(base_qty AS CHAR) qty,input_quantity,input_uom_id,conversion_factor FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?",[result.movementId]);
  expect(snapshot).toMatchObject([{qty:"2.000000",input_quantity:null,input_uom_id:null,conversion_factor:null}]);
 });
});
actual("base UOM: shared unit lock serializes posting against deactivation without changing the committed snapshot",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE"]),repo=new MySqlWarehouseRepository(pool,env),code=`L${randomUUID().slice(0,8).toUpperCase()}`;
  await pool.execute("INSERT INTO sms_warehouse.wh_uom (id,code,name,dimension,decimal_allowed,is_active,created_by) VALUES (?,?,?,'COUNT',1,1,?)",[randomUUID(),code,"Synthetic locked base unit",f.actors.KD.employeeId]);
  const item=await repo.createItem(createWarehouseItemSchema.parse({itemName:`Synthetic lock unit item ${randomUUID()}`,itemCategory:"SPARE_PART",uom:code}));
  const editing=await pool.getConnection();let changed=false,change:Promise<void>|undefined;
  const event=keys().businessEventKey;
  try{
   await editing.beginTransaction();
   await runBusinessTransaction(pool,env,{...keys(),operationType:"acceptance.uom.lock",actorId:f.actors.KD.employeeId,request:{event}},async posting=>{
    const result=await postInventory(posting,{businessEventKey:event,movementType:"OPENING_BALANCE",items:[{itemId:item.itemId,quantity:"1.000001",destination:f.inventory.first}]},f.actors.KD.employeeId);
    change=editing.execute("UPDATE sms_warehouse.wh_uom SET is_active=0 WHERE code=?",[code]).then(()=>{changed=true;});
    await new Promise(resolve=>setTimeout(resolve,40));expect(changed).toBe(false);
    return result;
   });
   await change;await editing.commit();expect(changed).toBe(true);
   const [snapshot]=await pool.query<RowDataPacket[]>("SELECT CAST(i.base_qty AS CHAR) qty FROM sms_warehouse.wh_inventory_movement_items i JOIN sms_warehouse.wh_inventory_movements m ON m.id=i.movement_id WHERE m.business_event_key=?",[event]);expect(snapshot[0].qty).toBe("1.000001");
   await rejects(executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:item.itemId,quantity:"1",destination:f.inventory.first}]}),/INVENTORY_UOM_NOT_CONFIGURED/u);
  }catch(error){await editing.rollback();throw error;}finally{editing.release();}
 });
});
