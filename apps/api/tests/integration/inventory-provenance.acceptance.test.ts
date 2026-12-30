import {randomUUID} from "node:crypto";
import {rejects} from "node:assert/strict";
import {expect,test} from "bun:test";
import type {RowDataPacket} from "mysql2/promise";
import {reverseInventory} from "@/services/inventory/inventory-engine";
import {runBusinessTransaction} from "@/services/transactions/business-transaction";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createInventoryFixture,executeInventory,fixtureBalances,acceptanceActorId,acceptanceTransactionEnv} from "../../../../tools/acceptance/inventory-fixture";
import {createWarehouseFixture,commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;

actual("Inventory provenance: identical movement lines reverse to distinct original details once, without caller supplied links",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createInventoryFixture(pool,"10"),before=await fixtureBalances(pool,f);
  const moved=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"TRANSFER",items:[0,1].map(()=>({itemId:f.itemId,quantity:"1.000001",sourceBalanceId:f.firstBalanceId,destination:f.second}))});
  const identity=keys(),operation={...identity,operationType:"acceptance.provenance.reversal",actorId:acceptanceActorId,request:{movementId:moved.movementId}};
  const reverse=()=>runBusinessTransaction(pool,acceptanceTransactionEnv,operation,c=>reverseInventory(c,moved.movementId,identity.businessEventKey,acceptanceActorId));
  const reversed=await reverse();expect(await reverse()).toEqual(reversed);
  const [lines]=await pool.query<RowDataPacket[]>("SELECT r.id,r.reversal_of_item_id,o.movement_id FROM sms_warehouse.wh_inventory_movement_items r JOIN sms_warehouse.wh_inventory_movement_items o ON o.id=r.reversal_of_item_id WHERE r.movement_id=? ORDER BY r.id",[reversed.movementId]);
  expect(lines.length).toBe(2);expect(new Set(lines.map(row=>row.reversal_of_item_id)).size).toBe(2);
  expect(lines.every(row=>row.movement_id===moved.movementId)).toBe(true);
  const after=await fixtureBalances(pool,f);expect(after.map(row=>[row.id,row.qty])).toEqual(before.map(row=>[row.id,row.qty]));
  await rejects(pool.execute("UPDATE sms_warehouse.wh_inventory_movement_items SET reversal_of_item_id=? WHERE id=?",[randomUUID(),lines[0].id]),/foreign key constraint/u);
 });
});

actual("Inventory provenance: fulfillment persists the exact locked reservation",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("2");await f.approve(request.id);
  const reservation=await f.service.execute({...keys(),action:"RESERVE",balanceId:f.inventory.firstBalanceId,requestItemId:request.itemId,quantity:"2"},f.checker);
  const command={...keys(),action:"FULFILL" as const,requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:f.inventory.firstBalanceId,destination:f.inventory.second,quantity:"2",reservationId:reservation.id};
  const fulfilled=await f.service.execute(command,f.checker);expect(await f.service.execute(command,f.checker)).toEqual(fulfilled);
  const [lines]=await pool.query<RowDataPacket[]>("SELECT reservation_id,transaction_item_id FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?",[fulfilled.movementId]);
  expect(lines.length).toBe(1);expect(lines[0]).toMatchObject({reservation_id:reservation.id,transaction_item_id:request.itemId});
 });
});
