import { randomUUID } from "node:crypto";
import { expect,test } from "bun:test";
import type { Pool,RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { getAvailability } from "@/services/inventory/inventory-engine";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { ApprovalCoordinator } from "@/services/approval/approval.service";
import { documentHash } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { createWarehouseFixture,commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { executeInventory,fixtureBalances } from "../../../../tools/acceptance/inventory-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",CLIENT_DB_NAME:"sms_client",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
async function rows(pool:Pool,sql:string,values:unknown[]=[]){return(await pool.query<RowDataPacket[]>(sql,values))[0];}

actual("incident quantity: zero is only valid for an identified empty container that is still present",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["INVENTORY_POST"]),service=new DefaultInventoryService(pool,env),actor=f.actors.KD;
  const report=(balanceId:string,quantity="0")=>service.execute({...keys(),action:"INCIDENT",balanceId,quantity,incidentType:"DAMAGE",notes:"Synthetic mandatory incident quantity validation"},actor);
  await expect(report(f.inventory.firstBalanceId)).rejects.toThrow("INVENTORY_POSITIVE_QUANTITY_REQUIRED");
  expect((await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_incidents WHERE balance_id=?",[f.inventory.firstBalanceId])).length).toBe(0);
  await expect(service.execute({...keys(),action:"INCIDENT",balanceId:f.inventory.firstBalanceId,quantity:"1",incidentType:"DAMAGE",notes:"Synthetic unauthorized incident"},{...actor,permissions:[]})).rejects.toThrow("INVENTORY_FORBIDDEN");
  await expect(report(f.inventory.firstBalanceId,"11")).rejects.toThrow("INVENTORY_INCIDENT_QUANTITY_EXCEEDED");
  expect((await report(f.inventory.firstBalanceId,"1")).status).toBe("OPEN");
  const physicalId=randomUUID();
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_items(id,item_id,item_type,serial_number) VALUES (?,?,'CONTAINER',?)",[physicalId,f.inventory.itemId,`Synthetic incident container ${physicalId}`]);
  const position={...f.inventory.first,inventoryItemId:physicalId};
  const opening=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",destination:position,presenceMove:true}]});
  const balanceId=opening.items[0].destinationBalanceId!;
  await expect(report(balanceId)).rejects.toThrow("INVENTORY_POSITIVE_QUANTITY_REQUIRED");
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",items:[{itemId:f.inventory.itemId,quantity:"1",sourceBalanceId:balanceId,presenceMove:false}]});
  const command={...keys(),action:"INCIDENT",balanceId,quantity:"0",incidentType:"DAMAGE",notes:"Synthetic empty identified container incident"};
  const incident=await service.execute(command,actor);expect(await service.execute(command,actor)).toEqual(incident);
  expect((await rows(pool,"SELECT CAST(qty AS CHAR) quantity,presence_active presence FROM sms_warehouse.wh_inventory_balances WHERE id=?",[balanceId]))[0]).toMatchObject({quantity:"0.000000",presence:1});
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"TRANSFER",items:[{itemId:f.inventory.itemId,quantity:"0",sourceBalanceId:balanceId,destination:{...position,locationId:f.inventory.second.locationId},presenceMove:true}]});
  await expect(report(balanceId)).rejects.toThrow("INVENTORY_POSITIVE_QUANTITY_REQUIRED");
 });
});

actual("baseline lineage FKs reject parent deletion for aliases, PR details and WOV media",async()=>{
 await withVerifiedServices(async({pool})=>{
  const connection=await pool.getConnection(),item=randomUUID(),pr=randomUUID(),prItem=randomUUID(),wov=randomUUID(),media=randomUUID();
  try{
   await connection.beginTransaction();
   await connection.execute("INSERT INTO sms_warehouse.wh_item_master(id,item_code,item_name,item_category,uom,is_active) VALUES (?,?,?,'TOOLS','pcs',1)",[item,`SYN-FK-${item}`,"Synthetic restrict fixture"]);
   await connection.execute("INSERT INTO sms_warehouse.wh_item_aliases(item_id,alias,source) VALUES (?,?,'MANUAL')",[item,`Synthetic alias ${item}`]);
   await connection.execute("INSERT INTO sms_purchase.pur_pr_header(id,pr_number,requested_by,requested_by_name,division_name,status) VALUES (?,?,'SM-03.004','Synthetic requester','SYNTHETIC','OPEN')",[pr,`SYN-FK-${pr}`]);
   await connection.execute("INSERT INTO sms_purchase.pur_pr_items(id,pr_id,item_name,qty,uom) VALUES (?,?,'Synthetic retained PR detail',1,'pcs')",[prItem,pr]);
   await connection.execute("INSERT INTO sms_purchase.vnd_wo_vendor(id,wov_number,vendor_name,item_name,status) VALUES (?,?,'Synthetic vendor','Synthetic retained WOV','OPEN')",[wov,`SYN-FK-${wov}`]);
   await connection.execute("INSERT INTO sms_purchase.vnd_wo_vendor_media(id,wov_id,media_url,created_by) VALUES (?,?,'https://example.test/synthetic-evidence','SM-03.004')",[media,wov]);
   for(const [table,id] of [["sms_warehouse.wh_item_master",item],["sms_purchase.pur_pr_header",pr],["sms_purchase.vnd_wo_vendor",wov]]){
    try{await connection.execute(`DELETE FROM ${table} WHERE id=?`,[id]);throw Error("PARENT_DELETE_NOT_RESTRICTED");}
    catch(error){expect((error as {code?:string}).code).toBe("ER_ROW_IS_REFERENCED_2");}
   }
   const [kept]=await connection.query<RowDataPacket[]>("SELECT (SELECT COUNT(*) FROM sms_warehouse.wh_item_aliases WHERE item_id=?) aliases,(SELECT COUNT(*) FROM sms_purchase.pur_pr_items WHERE id=?) prDetails,(SELECT COUNT(*) FROM sms_purchase.vnd_wo_vendor_media WHERE id=?) media",[item,prItem,media]);
   expect(Object.values(kept[0]).map(Number)).toEqual([1,1,1]);
  }finally{await connection.rollback();connection.release();}
  expect((await rows(pool,"SELECT id FROM sms_purchase.pur_pr_header WHERE id=?",[pr])).length).toBe(0);
 });
});

actual("replenishment uses company eligible free stock, excludes customer and HOLD stock, and retains zero-stock policies",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),marker=`Synthetic replenishment ${randomUUID()}`;
  for(const locationId of [f.inventory.first.locationId,f.inventory.second.locationId]){
   const [warehouse]=await pool.execute("INSERT INTO sms_warehouse.wh_warehouses(code,name,type,is_active) VALUES (?,?,'STOCK',1)",[`SYN-${randomUUID().slice(0,20)}`,`Synthetic replenishment ${locationId}`]);
   await pool.execute("UPDATE sms_warehouse.wh_storage_locations SET warehouse_id=? WHERE id=?",[(warehouse as {insertId:number}).insertId,locationId]);
  }
  await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_name=? WHERE id=?",[marker,f.inventory.itemId]);
  const request=await f.createRequest("2");await f.approve(request.id);
  await f.service.execute({...keys(),action:"RESERVE",requestItemId:request.itemId,balanceId:f.inventory.firstBalanceId,quantity:"2"},f.checker);
  const account=randomUUID(),party=randomUUID();
  await pool.execute("INSERT INTO sms_client.sm_portal_accounts(id,owner_slug,owner_name,access_code_hash,is_active) VALUES (?,?,'Synthetic replenishment customer','NO-LOGIN',1)",[account,`QA-${account}`]);
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,customer_account_id,name,is_active) VALUES (?,'CUSTOMER',?,'Synthetic excluded customer stock',1)",[party,account]);
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"100",destination:{...f.inventory.first,ownerPartyId:party}},{itemId:f.inventory.itemId,quantity:"50",destination:{...f.inventory.first,availabilityState:"HOLD"}}]});
  await f.service.execute({...keys(),action:"REPLENISHMENT_POLICY",itemId:f.inventory.itemId,locationId:f.inventory.first.locationId,minimumQuantity:"12",targetQuantity:"20"},f.checker);
  const viewer={...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_VIEW"]};
  const result=await f.service.read("replenishment",viewer,false,{search:marker,limit:1});
  expect(result.rows.length).toBe(1);expect(result.rows[0].availableQuantity).toBe("8.000000");expect(result.rows[0].replenishmentQuantity).toBe("12.000000");
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",items:[{itemId:f.inventory.itemId,sourceBalanceId:f.inventory.secondBalanceId,quantity:"10"}]});
  await f.service.execute({...keys(),action:"REPLENISHMENT_POLICY",itemId:f.inventory.itemId,locationId:f.inventory.second.locationId,minimumQuantity:"1",targetQuantity:"5"},f.checker);
  const zero=await f.service.read("replenishment",viewer,false,{search:marker,limit:2});
  expect(zero.rows.find(row=>row.locationId===f.inventory.second.locationId)?.replenishmentQuantity).toBe("5.000000");
  const firstWarehouse=(await rows(pool,"SELECT warehouse_id FROM sms_warehouse.wh_storage_locations WHERE id=?",[f.inventory.first.locationId]))[0].warehouse_id;
  const largeRacks:number[]=[];
  for(let index=0;index<2;index++){const [rack]=await pool.execute("INSERT INTO sms_warehouse.wh_storage_locations(location_type,label,warehouse_id,is_active) VALUES ('GUDANG',?,?,1)",[`Synthetic large stock rack ${randomUUID()}`,firstWarehouse]);largeRacks.push((rack as {insertId:number}).insertId);}
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:largeRacks.map(locationId=>({itemId:f.inventory.itemId,quantity:"600000000000",destination:{...f.inventory.first,locationId}}))});
  const large=await f.service.read("replenishment",viewer,false,{search:marker,limit:2});
  expect(large.rows.find(row=>row.locationId===f.inventory.first.locationId)?.availableQuantity).toBe("1200000000008.000000");
 });
});

actual("TC-07: loan custody changes once and partial return retains the outstanding obligation",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("6","LOAN");await f.approve(request.id);
  const firstParty=randomUUID(),secondParty=randomUUID();
  for(const [id,employee] of [[firstParty,f.maker.employeeId],[secondParty,f.checker.employeeId]])await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic loan custody',1)",[id,employee]);
  const loan=await f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,quantity:"6",sourceBalanceId:f.inventory.firstBalanceId,destination:{...f.inventory.second,custodianPartyId:firstParty}},f.checker);
  const first=String((await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND custodian_party_id=?",[f.inventory.itemId,firstParty]))[0].id);
  await f.service.execute({...keys(),action:"TRANSFER_LOAN_CUSTODY",loanId:loan.id,sourceBalanceId:first,quantity:"6",destination:{...f.inventory.second,custodianPartyId:secondParty},newBorrowerId:f.checker.employeeId},f.checker);
  const second=String((await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_balances WHERE item_id=? AND custodian_party_id=?",[f.inventory.itemId,secondParty]))[0].id);
  expect((await rows(pool,"SELECT borrower_id FROM sms_warehouse.wh_loans WHERE id=?",[loan.id]))[0].borrower_id).toBe(f.checker.employeeId);
  await f.service.execute({...keys(),action:"RETURN_LOAN",loanId:loan.id,sourceBalanceId:second,quantity:"2",destination:f.inventory.first},f.checker);
  const obligation=(await rows(pool,"SELECT issued_qty,returned_qty,status FROM sms_warehouse.wh_loans WHERE id=?",[loan.id]))[0];expect(String(obligation.issued_qty)).toBe("6.000000");expect(String(obligation.returned_qty)).toBe("2.000000");expect(obligation.status).toBe("PARTIAL");
  await expect(f.service.execute({...keys(),action:"RETURN_LOAN",loanId:loan.id,sourceBalanceId:second,quantity:"5",destination:f.inventory.first},f.checker)).rejects.toThrow("INVENTORY_RETURN_EXCEEDED");
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[first]))[0].qty).toBe("0.000000");
 });
});

actual("TC-15/TC-34: stock opname adjusts the counted variance after live movement and rejects a revoked checker",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_OPNAME_CREATE","INVENTORY_ADJUST","INVENTORY_POST"]),service=new DefaultInventoryService(pool,env);
  const balance=(await fixtureBalances(pool,f.inventory)).find(row=>row.id===f.inventory.firstBalanceId)!;
  const count=await service.execute({...keys(),action:"COUNT",balanceId:balance.id,quantity:"8",presence:false,countedAt:new Date().toISOString(),expectedVersion:balance.row_version},f.actors.OP);
  const counted=(await rows(pool,"SELECT adjustment_id FROM sms_warehouse.wh_stock_opname_items WHERE id=?",[count.id]))[0];
  const adapter=service.approvalAdapters().STOCK_ADJUSTMENT!,policy={version:"synthetic-count-checker",makerChecker:true,stages:[{code:"SYNTHETIC_COUNT_CHECK",permission:"WAREHOUSE_APPROVE",roleIds:[],employeeIds:[f.actors.KD.employeeId],requiredCount:1}]};
  adapter.policy=async()=>({...policy,hash:documentHash(policy)});
  const coordinator=new ApprovalCoordinator({STOCK_ADJUSTMENT:adapter},pool,async()=>redis,env),run=await coordinator.start({subjectType:"STOCK_ADJUSTMENT",subjectId:String(counted.adjustment_id)},f.actors.OP);
  await pool.execute("UPDATE sms_db.sm_employee SET is_active=0 WHERE employee_id=?",[f.actors.KD.employeeId]);
  await expect(coordinator.decide(run.runKey,f.actors.KD,"APPROVED")).rejects.toThrow("APPROVAL_ACTOR_REVOKED");
  await pool.execute("UPDATE sms_db.sm_employee SET is_active=1 WHERE employee_id=?",[f.actors.KD.employeeId]);
  await coordinator.decide(run.runKey,f.actors.KD,"APPROVED");
  await executeInventory(pool,{businessEventKey:`control:${randomUUID()}`,movementType:"CONSUMPTION",items:[{itemId:f.inventory.itemId,sourceBalanceId:balance.id,quantity:"2"}]});
  await service.execute({...keys(),action:"ADJUST_COUNT",countId:count.id,reason:"Synthetic counted variance"},f.actors.KD);
  expect(String((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[balance.id]))[0].qty)).toBe("6.000000");
  await expect(service.execute({...keys(),action:"ADJUST_COUNT",countId:count.id,reason:"Duplicate variance"},f.actors.KD)).rejects.toThrow("INVENTORY_COUNT_NOT_ADJUSTABLE");
 });
});

actual("TC-38: a late event requires a recount instead of applying a stale count",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_OPNAME_CREATE","INVENTORY_ADJUST"]),service=new DefaultInventoryService(pool,env),balance=(await fixtureBalances(pool,f.inventory)).find(row=>row.id===f.inventory.firstBalanceId)!;
  const countedAt=new Date().toISOString(),count=await service.execute({...keys(),action:"COUNT",balanceId:balance.id,quantity:"8",presence:false,countedAt,expectedVersion:balance.row_version},f.actors.OP);
  await executeInventory(pool,{businessEventKey:`late:${randomUUID()}`,movementType:"CONSUMPTION",occurredAt:countedAt,items:[{itemId:f.inventory.itemId,sourceBalanceId:balance.id,quantity:"1"}]});
  expect((await rows(pool,"SELECT verification_status FROM sms_warehouse.wh_stock_opname_items WHERE id=?",[count.id]))[0].verification_status).toBe("RECOUNT_REQUIRED");
  await expect(service.execute({...keys(),action:"ADJUST_COUNT",countId:count.id,reason:"Stale count"},f.actors.KD)).rejects.toThrow("INVENTORY_COUNT_NOT_ADJUSTABLE");
 });
});

actual("TC-39: expired reservation cannot issue and concurrent expiry release cannot double allocate",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("10");await f.approve(request.id);
  const reservation=await f.service.execute({...keys(),action:"RESERVE",balanceId:f.inventory.firstBalanceId,requestItemId:request.itemId,quantity:"10",expiresAt:new Date(Date.now()+60000).toISOString()},f.checker);
  await pool.execute("UPDATE sms_warehouse.wh_reservations SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?",[reservation.id]);
  const attempts=await Promise.allSettled([
   f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:f.inventory.firstBalanceId,destination:f.inventory.second,quantity:"10",reservationId:reservation.id},f.checker),
   f.service.execute({...keys(),action:"RELEASE_RESERVATION",reservationId:reservation.id},f.checker),
  ]);
  expect(attempts[0].status).toBe("rejected");expect(attempts[1].status).toBe("fulfilled");
  expect(String((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]))[0].qty)).toBe("10.000000");
  await f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:f.inventory.firstBalanceId,destination:f.inventory.second,quantity:"10"},f.checker);
  expect(String((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]))[0].qty)).toBe("0.000000");
 });
});

actual("TC-31: global Warehouse permission does not consume another customer's stock for an unrelated unit",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("1");await f.approve(request.id);
  const account=randomUUID(),party=randomUUID();
  await pool.execute("INSERT INTO sms_client.sm_portal_accounts(id,owner_slug,owner_name,access_code_hash,is_active) VALUES (?,?,'Synthetic unrelated customer','NO-LOGIN',1)",[account,`QA-${account}`]);
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,customer_account_id,name,is_active) VALUES (?,'CUSTOMER',?,'Synthetic unrelated customer',1)",[party,account]);
  const posting=await executeInventory(pool,{businessEventKey:`owner:${randomUUID()}`,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",destination:{...f.inventory.first,ownerPartyId:party}}]});
  await expect(f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:posting.items[0].destinationBalanceId!,destination:{...f.inventory.second,ownerPartyId:party},quantity:"1"},f.checker)).rejects.toThrow("INVENTORY_CUSTOMER_OWNER_MISMATCH");
 });
});

actual("TC-18: physical unit transfer preserves origin and changes scoped current-unit projection",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE","WAREHOUSE_VIEW","INVENTORY_POST","INVENTORY_ADJUST"]),service=new DefaultInventoryService(pool,env),target=randomUUID();
  await pool.execute("INSERT INTO sms_db.cars(id,unit_name,status,unit_type) VALUES (?,'Synthetic target','PLAN','VIRTUAL')",[target]);
  const card=await service.execute({...keys(),action:"STOCK_CARD",carId:f.carId,label:"Synthetic physical origin",items:[{itemId:f.inventory.itemId,physicalItemType:"INDIVIDUAL"}]},f.actors.KD);
  const physical=(await rows(pool,"SELECT p.id,p.stock_card_item_id FROM sms_warehouse.wh_inventory_items p JOIN sms_warehouse.wh_stock_card_items c ON c.id=p.stock_card_item_id WHERE c.stock_card_id=?",[card.id]))[0];
  const position={...f.inventory.first,inventoryItemId:String(physical.id),stockCardItemId:String(physical.stock_card_item_id)};
  const opening=await executeInventory(pool,{businessEventKey:`unit:${randomUUID()}`,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,destination:position}]});
  const destination={...position,locationId:f.inventory.second.locationId};
   const invalid={...keys(),action:"POST",movementType:"UNIT_TRANSFER",carId:f.carId,destinationCarId:f.carId,transferType:"TEMPORARY",replacementRequired:true,reason:"Synthetic invalid same-unit transfer",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,sourceBalanceId:opening.items[0].destinationBalanceId!,destination}]};
   await expect(service.execute(invalid,f.actors.KD)).rejects.toThrow("INVENTORY_TRANSFER_CONTEXT_REQUIRED");
   expect((await rows(pool,"SELECT id FROM sms_warehouse.wh_inventory_movements WHERE business_event_key=?",[invalid.businessEventKey])).length).toBe(0);
   expect((await rows(pool,"SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=? OR business_event_key=?",[invalid.operationKey,invalid.businessEventKey])).length).toBe(0);
   expect((await rows(pool,"SELECT current_car_id FROM sms_warehouse.wh_inventory_items WHERE id=?",[physical.id]))[0].current_car_id).toBe(f.carId);
  const moved=await service.execute({...keys(),action:"POST",movementType:"UNIT_TRANSFER",carId:f.carId,destinationCarId:target,transferType:"TEMPORARY",replacementRequired:true,reason:"Synthetic cross-unit transfer",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,sourceBalanceId:opening.items[0].destinationBalanceId!,destination}]},f.actors.KD);
  const identity=(await rows(pool,"SELECT current_car_id,stock_card_item_id FROM sms_warehouse.wh_inventory_items WHERE id=?",[physical.id]))[0];expect(identity.current_car_id).toBe(target);expect(identity.stock_card_item_id).toBe(physical.stock_card_item_id);
  const scoped={...f.actors.KD,scope:{...f.actors.KD.scope,canViewAllUnits:false,divisionIds:[],managedDivisionIds:[],unitIds:[target]}};
  const visible=await service.read("physical-items",scoped);expect(visible.rows.some(row=>row.id===physical.id&&row.originCarId===f.carId&&row.currentCarId===target)).toBe(true);
  await service.execute({...keys(),action:"REVERSE",movementId:moved.id,reason:"Synthetic transfer reversal"},f.actors.KD);
  expect((await rows(pool,"SELECT current_car_id FROM sms_warehouse.wh_inventory_items WHERE id=?",[physical.id]))[0].current_car_id).toBe(f.carId);
 });
});

actual("application-first opening loan: obligation can return without replaying history or fictitious approval",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("6","LOAN"),party=randomUUID(),loan=randomUUID();
  await pool.execute("INSERT INTO sms_warehouse.wh_inventory_parties(id,party_type,employee_id,name,is_active) VALUES (?,'EMPLOYEE',?,'Synthetic opening custodian',1)",[party,f.maker.employeeId]);
  const opening=await executeInventory(pool,{businessEventKey:`baseline:${randomUUID()}`,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"6",destination:{...f.inventory.second,custodianPartyId:party}}]});
  const balance=opening.items[0].destinationBalanceId!;
  await pool.execute("UPDATE sms_warehouse.wh_transaction_items SET baseline_fulfilled_qty=6 WHERE id=?",[request.itemId]);
  await pool.execute("INSERT INTO sms_warehouse.wh_loans(id,transaction_item_id,borrower_id,issued_qty,returned_qty,baseline_qty,baseline_balance_id,return_deadline_at,status) VALUES (?,?,?,0,0,6,?,UTC_TIMESTAMP(3)+INTERVAL 1 DAY,'OPEN')",[loan,request.itemId,f.maker.employeeId,balance]);
  const connection=await pool.getConnection();try{expect((await getAvailability(connection,[balance]))[0].free_qty).toBe("0.000000");}finally{connection.release();}
  await f.service.execute({...keys(),action:"RETURN_LOAN",loanId:loan,sourceBalanceId:balance,quantity:"2",destination:f.inventory.first},f.checker);
  const after=await pool.getConnection();try{expect((await getAvailability(after,[balance]))[0].free_qty).toBe("0.000000");}finally{after.release();}
  expect(String((await rows(pool,"SELECT returned_qty FROM sms_warehouse.wh_loans WHERE id=?",[loan]))[0].returned_qty)).toBe("2.000000");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_approval_results WHERE request_id=?",[request.id]))[0].n)).toBe(0);
 });
});
