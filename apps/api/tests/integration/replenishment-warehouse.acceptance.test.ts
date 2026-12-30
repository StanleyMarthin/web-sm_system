import {randomUUID} from "node:crypto";
import {rejects} from "node:assert/strict";
import {expect,test} from "bun:test";
import type {Pool,RowDataPacket} from "mysql2/promise";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createWarehouseFixture,commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";
import {executeInventory} from "../../../../tools/acceptance/inventory-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const rows=async(pool:Pool,sql:string,values:unknown[]=[]) => (await pool.query<RowDataPacket[]>(sql,values))[0];
async function warehouse(pool:Pool,label:string){const [saved]=await pool.execute("INSERT INTO sms_warehouse.wh_warehouses(code,name,type,is_active) VALUES (?,?,'STOCK',1)",[`SYN-${randomUUID().slice(0,20)}`,label]);return (saved as {insertId:number}).insertId;}
actual("replenishment: one warehouse policy sums both racks, survives rack transfer and excludes another warehouse and ineligible stock",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),marker=`Synthetic warehouse minimum ${randomUUID()}`,first=await warehouse(pool,marker),other=await warehouse(pool,`Synthetic other ${randomUUID()}`);
  await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_name=? WHERE id=?",[marker,f.inventory.itemId]);
  await pool.execute("UPDATE sms_warehouse.wh_storage_locations SET warehouse_id=? WHERE id IN (?,?)",[first,f.inventory.first.locationId,f.inventory.second.locationId]);
  const [rack]=await pool.execute("INSERT INTO sms_warehouse.wh_storage_locations(location_type,label,warehouse_id,is_active) VALUES ('GUDANG',?,?,1)",[`${marker} other rack`,other]);const otherRack=(rack as {insertId:number}).insertId;
  const party=randomUUID(),account=randomUUID();await pool.execute("INSERT INTO sms_client.sm_portal_accounts(id,owner_slug,owner_name,access_code_hash,is_active) VALUES (?,?,'Synthetic warehouse customer','NO-LOGIN',1)",[account,`SYN-${account}`]);
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,customer_account_id,name,is_active) VALUES (?,'CUSTOMER',?,'Synthetic excluded owner',1)",[party,account]);
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"100",destination:{...f.inventory.first,ownerPartyId:party}},{itemId:f.inventory.itemId,quantity:"100",destination:{...f.inventory.first,availabilityState:"HOLD"}},{itemId:f.inventory.itemId,quantity:"30",destination:{...f.inventory.first,locationId:otherRack}}]});
  const command={...keys(),action:"REPLENISHMENT_POLICY",itemId:f.inventory.itemId,locationId:f.inventory.first.locationId,minimumQuantity:"25",targetQuantity:"30"};
  const saved=await f.service.execute(command,f.checker);
  const alternate=await Promise.all(Array.from({length:3},()=>f.service.execute({...command,...keys(),locationId:f.inventory.second.locationId},f.checker)));
  expect(alternate.map(row=>row.id)).toEqual(Array(3).fill(saved.id));
  const viewer={...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_VIEW"]};
  const read=()=>f.service.read("replenishment",viewer,false,{search:marker,limit:10});
  expect((await read()).rows).toMatchObject([{id:saved.id,warehouseId:first,status:"ACTIVE",availableQuantity:"20.000000",replenishmentQuantity:"10.000000"}]);
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"TRANSFER",items:[{itemId:f.inventory.itemId,quantity:"3",sourceBalanceId:f.inventory.firstBalanceId,destination:f.inventory.second}]});
  expect((await read()).rows[0]).toMatchObject({availableQuantity:"20.000000",replenishmentQuantity:"10.000000"});
  const otherPolicy=await f.service.execute({...command,...keys(),locationId:otherRack,minimumQuantity:"35",targetQuantity:"40"},f.checker);
  expect((await read()).rows.find(row=>row.id===otherPolicy.id)).toMatchObject({warehouseId:other,availableQuantity:"30.000000",replenishmentQuantity:"10.000000"});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_replenishment_policies WHERE warehouse_id=? AND item_id=?",[first,f.inventory.itemId]))[0].n)).toBe(1);
  await rejects(f.service.execute({...command,...keys()},{...f.checker,permissions:[]}),/INVENTORY_FORBIDDEN/u);
 });
});
actual("replenishment: unmapped legacy rows remain unavailable and ambiguous rack policies cannot be merged by guessing",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),marker=`Synthetic legacy minimum ${randomUUID()}`;
  await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_name=? WHERE id=?",[marker,f.inventory.itemId]);
  const command={...keys(),action:"REPLENISHMENT_POLICY",itemId:f.inventory.itemId,locationId:f.inventory.first.locationId,minimumQuantity:"5",targetQuantity:"10"};
  await rejects(f.service.execute(command,f.checker),/INVENTORY_REPLENISHMENT_WAREHOUSE_REQUIRED/u);
  const ids=[randomUUID(),randomUUID()];for(const [index,locationId] of [f.inventory.first.locationId,f.inventory.second.locationId].entries())await pool.execute("INSERT INTO sms_warehouse.wh_replenishment_policies(id,item_id,location_id,minimum_qty,target_qty,is_active) VALUES (?,?,?,5,10,1)",[ids[index],f.inventory.itemId,locationId]);
  const viewer={...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_VIEW"]};
  const page=await f.service.read("replenishment",viewer,false,{search:marker});
  expect(page.rows.length).toBe(2);for(const row of page.rows)expect(row).toMatchObject({status:"NEEDS_WAREHOUSE_MAPPING",availableQuantity:null,replenishmentQuantity:null});
  const wh=await warehouse(pool,marker);await pool.execute("UPDATE sms_warehouse.wh_storage_locations SET warehouse_id=? WHERE id IN (?,?)",[wh,f.inventory.first.locationId,f.inventory.second.locationId]);
  await rejects(f.service.execute({...command,...keys()},f.checker),/INVENTORY_REPLENISHMENT_POLICY_REVIEW_REQUIRED/u);
  expect((await rows(pool,"SELECT warehouse_id,minimum_qty,target_qty FROM sms_warehouse.wh_replenishment_policies WHERE id IN (?,?)",ids)).every(row=>row.warehouse_id===null&&row.minimum_qty==="5.000000"&&row.target_qty==="10.000000")).toBe(true);
 });
});
actual("replenishment: an explicit update binds a single legacy policy without creating another document or changing physical inventory",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),wh=await warehouse(pool,`Synthetic bind ${randomUUID()}`),policy=randomUUID();
  await pool.execute("UPDATE sms_warehouse.wh_storage_locations SET warehouse_id=? WHERE id=?",[wh,f.inventory.first.locationId]);
  await pool.execute("INSERT INTO sms_warehouse.wh_replenishment_policies(id,item_id,location_id,minimum_qty,target_qty,is_active) VALUES (?,?,?,5,10,1)",[policy,f.inventory.itemId,f.inventory.first.locationId]);
  const command={...keys(),action:"REPLENISHMENT_POLICY",itemId:f.inventory.itemId,locationId:f.inventory.first.locationId,minimumQuantity:"12.000001",targetQuantity:"20.000001"};
  expect(await f.service.execute(command,f.checker)).toEqual({id:policy,status:"ACTIVE"});expect(await f.service.execute(command,f.checker)).toEqual({id:policy,status:"ACTIVE"});
  expect((await rows(pool,"SELECT warehouse_id,minimum_qty,target_qty FROM sms_warehouse.wh_replenishment_policies WHERE id=?",[policy]))[0]).toMatchObject({warehouse_id:wh,minimum_qty:"12.000001",target_qty:"20.000001"});
  expect((await rows(pool,"SELECT CAST(qty AS CHAR) qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]))[0].qty).toBe("10.000000");
 });
});
