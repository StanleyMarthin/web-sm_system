import { randomUUID } from "node:crypto";
import { expect,test } from "bun:test";
import type { Pool,RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createWarehouseFixture,commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { executeInventory } from "../../../../tools/acceptance/inventory-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
async function rows(pool:Pool,sql:string,params:unknown[]=[]){return(await pool.query<RowDataPacket[]>(sql,params))[0];}

actual("search updates retain approved content, require a reservation for ready, and expose scoped history",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("5");await f.approve(request.id);
  const command={...keys(),action:"UPDATE_REQUEST_SEARCH",requestItemId:request.itemId,expectedVersion:1,status:"FOUND",deadlineAt:new Date(Date.now()+3600000).toISOString(),notes:"Synthetic supplier confirmed stock"};
  const saved=await f.service.execute(command,f.checker);expect(saved.version).toBe(2);expect(await f.service.execute(command,f.checker)).toEqual(saved);
  await expect(f.service.execute({...command,...keys()},f.checker)).rejects.toThrow("INVENTORY_DOCUMENT_CHANGED");
  await expect(f.service.execute({...command,...keys(),expectedVersion:2,status:"READY"},f.checker)).rejects.toThrow("INVENTORY_READY_RESERVATION_REQUIRED");
  await f.service.execute({...keys(),action:"RESERVE",balanceId:f.inventory.firstBalanceId,requestItemId:request.itemId,quantity:"5"},f.checker);
  await f.service.execute({...command,...keys(),expectedVersion:2,status:"READY"},f.checker);
  const view=await f.service.read("requests",{...f.maker,permissions:[...f.maker.permissions,"WAREHOUSE_REQUEST_VIEW_OWN"]},true,{search:request.id});
  expect(view.rows).toHaveLength(1);expect((view.rows[0].history as unknown[]).length).toBe(2);
  expect(view.references.requestItems.find(item=>item.id===request.itemId)?.searchVersion).toBe(3);
  expect((await rows(pool,"SELECT document_version,document_status FROM sms_warehouse.wh_transactions WHERE id=?",[request.id]))[0]).toMatchObject({document_version:1,document_status:"APPROVED"});
  await f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:f.inventory.firstBalanceId,quantity:"5",destination:f.inventory.second},f.checker);
  await expect(f.service.execute({...command,...keys(),expectedVersion:3},f.checker)).rejects.toThrow("INVENTORY_REQUEST_CLOSED");
 });
});

actual("reservation reallocation uses a separate authorized checker, is atomic, and never reposts stock",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),source=await f.createRequest("6"),target=await f.createRequest("4");await f.approve(source.id);await f.approve(target.id);
  const reserved=await f.service.execute({...keys(),action:"RESERVE",balanceId:f.inventory.firstBalanceId,requestItemId:source.itemId,quantity:"6"},f.maker);
  const command={...keys(),action:"REALLOCATE_RESERVATION",reservationId:reserved.id,targetRequestItemId:target.itemId,quantity:"3",notes:"Synthetic reprioritization of approved requests"};
  await expect(f.service.execute({...command,...keys(),targetRequestItemId:source.itemId},f.checker)).rejects.toThrow("INVENTORY_REALLOCATION_SAME_REQUEST");
  await expect(f.service.execute(command,f.maker)).rejects.toThrow("INVENTORY_REALLOCATION_CHECKER_REQUIRED");
  const result=await f.service.execute(command,f.checker);expect(await f.service.execute(command,f.checker)).toEqual(result);
  expect((await rows(pool,"SELECT CAST(SUM(reserved_qty-fulfilled_qty-released_qty) AS CHAR) qty FROM sms_warehouse.wh_reservations WHERE balance_id=?",[f.inventory.firstBalanceId]))[0].qty).toBe("6.000000");
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]))[0].qty).toBe("10.000000");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_reservation_reallocations WHERE source_reservation_id=?",[reserved.id]))[0].n)).toBe(1);
  await expect(f.service.execute({...command,...keys(),quantity:"2"},f.checker)).rejects.toThrow("INVENTORY_RESERVATION_EXCEEDED");
  expect((await rows(pool,"SELECT CAST(SUM(reserved_qty-fulfilled_qty-released_qty) AS CHAR) qty FROM sms_warehouse.wh_reservations WHERE balance_id=?",[f.inventory.firstBalanceId]))[0].qty).toBe("6.000000");
 });
});

actual("incident investigation records versioned evidence without financial or stock postings",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),incident=await f.service.execute({...keys(),action:"INCIDENT",balanceId:f.inventory.firstBalanceId,incidentType:"DAMAGE",quantity:"1",notes:"Synthetic damage report"},f.checker);
  const command={...keys(),action:"INVESTIGATE_INCIDENT",incidentId:incident.id,expectedVersion:1,status:"RESOLVED",notes:"Synthetic inspection result"};
  await expect(f.service.execute(command,f.checker)).rejects.toThrow("INVENTORY_INCIDENT_INVESTIGATION_REQUIRED");
  await f.service.execute({...command,...keys(),status:"INVESTIGATING"},f.checker);
  const result=await f.service.execute({...command,expectedVersion:2},f.checker);expect(result.status).toBe("RESOLVED");
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]))[0].qty).toBe("10.000000");
  const view=await f.service.read("incidents",{...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_VIEW"]},false,{search:incident.id});
  expect(view.rows).toHaveLength(1);expect((view.rows[0].history as unknown[]).length).toBe(2);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_incident_events WHERE incident_id=?",[incident.id]))[0].n)).toBe(2);
 });
});

actual("replacement settlement links actual transfers, caps each item, and blocks reversal after settlement",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE","WAREHOUSE_VIEW","INVENTORY_POST","INVENTORY_ADJUST"]),service=new DefaultInventoryService(pool,env),target=randomUUID();
  await pool.execute("INSERT INTO sms_db.cars(id,unit_name,status,unit_type) VALUES (?,'Synthetic replacement target','PLAN','VIRTUAL')",[target]);
  const physicalPosition=async(carId:string)=>{
   const card=await service.execute({...keys(),action:"STOCK_CARD",carId,label:"Synthetic replacement card",items:[{itemId:f.inventory.itemId,physicalItemType:"INDIVIDUAL"}]},f.actors.KD);
   const physical=(await rows(pool,"SELECT p.id,p.stock_card_item_id FROM sms_warehouse.wh_inventory_items p JOIN sms_warehouse.wh_stock_card_items c ON c.id=p.stock_card_item_id WHERE c.stock_card_id=?",[card.id]))[0];
   return{...f.inventory.first,inventoryItemId:String(physical.id),stockCardItemId:String(physical.stock_card_item_id)};
  };
  const initialPosition=await physicalPosition(f.carId),replacementPosition=await physicalPosition(target);
  const initial=await executeInventory(pool,{businessEventKey:`original:${randomUUID()}`,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,destination:initialPosition}]});
  const original=await service.execute({...keys(),action:"POST",movementType:"UNIT_TRANSFER",carId:f.carId,destinationCarId:target,transferType:"PERMANENT",replacementRequired:true,reason:"Synthetic borrowed part",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,sourceBalanceId:initial.items[0].destinationBalanceId!,destination:{...initialPosition,locationId:f.inventory.second.locationId}}]},f.actors.KD);
  const opening=await executeInventory(pool,{businessEventKey:`replacement:${randomUUID()}`,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,destination:replacementPosition}]});
  const replacement=await service.execute({...keys(),action:"POST",movementType:"UNIT_TRANSFER",carId:target,destinationCarId:f.carId,transferType:"PERMANENT",replacementRequired:false,reason:"Synthetic replacement delivered",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,sourceBalanceId:opening.items[0].destinationBalanceId!,destination:{...replacementPosition,locationId:f.inventory.second.locationId}}]},f.actors.KD);
  const transfer=(await rows(pool,"SELECT id FROM sms_warehouse.wh_part_transfers WHERE movement_id=?",[original.id]))[0];
  const originalItem=(await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?",[original.id]))[0],replacementItem=(await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_movement_items WHERE movement_id=?",[replacement.id]))[0];
  const command={...keys(),action:"SETTLE_REPLACEMENT",transferId:transfer.id,originalMovementItemId:originalItem.id,replacementMovementItemId:replacementItem.id,quantity:"1",notes:"Synthetic matched replacement"};
  await expect(service.execute({...command,...keys(),quantity:"2"},f.actors.KD)).rejects.toThrow("INVENTORY_REPLACEMENT_QUANTITY_EXCEEDED");
  const result=await service.execute(command,f.actors.KD);expect(result.status).toBe("SATISFIED");expect(await service.execute(command,f.actors.KD)).toEqual(result);
  await expect(service.execute({...keys(),action:"REVERSE",movementId:replacement.id,reason:"Synthetic invalid reverse"},f.actors.KD)).rejects.toThrow("INVENTORY_REPLACEMENT_REVERSAL_COORDINATION_REQUIRED");
  const view=await service.read("transfers",f.actors.KD,false,{search:transfer.id});expect(view.rows).toHaveLength(1);expect(view.rows[0].status).toBe("SATISFIED");expect((view.rows[0].history as unknown[]).length).toBe(1);
 });
});
