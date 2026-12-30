import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {expect,test} from "bun:test";
import type {RowDataPacket} from "mysql2/promise";
import {UnitsRepository} from "@/repositories/units/units.repo";
import {createUnitRequestSchema,updateUnitRequestSchema} from "@smsystem/contracts/unit";
import type {ApiEnv} from "@/config/env";
import {DefaultInventoryService} from "@/services/inventory/inventory.service";
import {createOperationalFixture} from "../../../../tools/acceptance/operational-fixture";
import {executeInventory} from "../../../../tools/acceptance/inventory-fixture";
import {commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
actual("unit customer identity rejects ambiguous create/update atomically and reuses one canonical portal account",async()=>{
 await withVerifiedServices(async({pool})=>{
  const repo=new UnitsRepository(()=>pool,env as never),first=randomUUID(),second=randomUUID(),name=`Synthetic customer ${randomUUID()}`,id=randomUUID();
  await pool.execute("INSERT INTO sms_client.sm_portal_accounts(id,owner_slug,owner_name,access_code_hash,is_active) VALUES (?,?,?,'SYNTHETIC-NO-LOGIN',1),(?,?,?,'SYNTHETIC-NO-LOGIN',1)",[first,first,name,second,second,name.toUpperCase()]);
  const input=createUnitRequestSchema.parse({unitId:id,unitName:"Synthetic customer identity unit",unitType:"VIRTUAL",customerName:name});
  await assert.rejects(repo.createUnit({actorId:"SYN-CUSTOMER",input}),/UNIT_CUSTOMER_AMBIGUOUS/);
  expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.cars WHERE id=?",[id]))[0][0].n)).toBe(0);
  await pool.execute("UPDATE sms_client.sm_portal_accounts SET owner_name=? WHERE id=?",[name+" other",second]);
  const saved=await repo.createUnit({actorId:"SYN-CUSTOMER",input});expect(saved.unitId).toBe(id);
  expect((await pool.query<RowDataPacket[]>("SELECT account_id FROM sms_client.sm_portal_account_cars WHERE car_id=?",[id]))[0]).toEqual([{account_id:first}]);
  await pool.execute("UPDATE sms_client.sm_portal_accounts SET owner_name=? WHERE id=?",[name.toUpperCase(),second]);
  const before=(await pool.query<RowDataPacket[]>("SELECT * FROM sms_db.cars WHERE id=?",[id]))[0];
  await assert.rejects(repo.updateUnit({actorId:"SYN-CUSTOMER",unitId:id,input:updateUnitRequestSchema.parse({...input,unitName:"Must not be saved"})}),/UNIT_CUSTOMER_AMBIGUOUS/);
  expect((await pool.query<RowDataPacket[]>("SELECT * FROM sms_db.cars WHERE id=?",[id]))[0]).toEqual(before);
  expect((await pool.query<RowDataPacket[]>("SELECT account_id FROM sms_client.sm_portal_account_cars WHERE car_id=?",[id]))[0]).toEqual([{account_id:first}]);
  expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_client.sm_portal_accounts WHERE LOWER(owner_name)=LOWER(?)",[name]))[0][0].n)).toBe(2);
 });
});

actual("reversed cross-unit transfer is no longer displayed as an outstanding replacement obligation",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE","WAREHOUSE_VIEW","INVENTORY_POST","INVENTORY_ADJUST"]),service=new DefaultInventoryService(pool,env),target=randomUUID();
  await pool.execute("INSERT INTO sms_db.cars(id,unit_name,status,unit_type) VALUES (?,'Synthetic reverse target','PLAN','VIRTUAL')",[target]);
  const card=await service.execute({...keys(),action:"STOCK_CARD",carId:f.carId,label:"Synthetic reversal card",items:[{itemId:f.inventory.itemId,physicalItemType:"INDIVIDUAL"}]},f.actors.KD);
  const [identity]=await pool.query<RowDataPacket[]>("SELECT p.id,p.stock_card_item_id FROM sms_warehouse.wh_inventory_items p JOIN sms_warehouse.wh_stock_card_items c ON c.id=p.stock_card_item_id WHERE c.stock_card_id=?",[card.id]);
  const position={...f.inventory.first,inventoryItemId:String(identity[0].id),stockCardItemId:String(identity[0].stock_card_item_id)};
  const opening=await executeInventory(pool,{businessEventKey:`synthetic-reversal:${randomUUID()}`,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,destination:position}]});
  const transfer=await service.execute({...keys(),action:"POST",movementType:"UNIT_TRANSFER",carId:f.carId,destinationCarId:target,transferType:"PERMANENT",replacementRequired:true,reason:"Synthetic transfer reversal acceptance",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,sourceBalanceId:opening.items[0].destinationBalanceId!,destination:{...position,locationId:f.inventory.second.locationId}}]},f.actors.KD);
  const [references]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_part_transfers WHERE movement_id=?",[transfer.id]);
  await service.execute({...keys(),action:"REVERSE",movementId:transfer.id,reason:"Synthetic transfer cancelled before replacement"},f.actors.KD);
  const view=await service.read("transfers",f.actors.KD,false,{search:String(references[0].id)});expect(view.rows).toHaveLength(1);expect(view.rows[0].status).toBe("REVERSED");
  const [physical]=await pool.query<RowDataPacket[]>("SELECT current_car_id FROM sms_warehouse.wh_inventory_items WHERE id=?",[identity[0].id]);expect(physical[0].current_car_id).toBe(f.carId);
  const [balance]=await pool.query<RowDataPacket[]>("SELECT CAST(qty AS CHAR) qty,presence_active FROM sms_warehouse.wh_inventory_balances WHERE id=?",[opening.items[0].destinationBalanceId]);expect(balance[0]).toMatchObject({qty:"1.000000",presence_active:1});
 });
});
