import { randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import type { ApiEnv } from "@/config/env";
import { DefaultInventoryReportsService } from "@/services/inventory/inventory-reports.service";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import {MySqlWarehouseRepository} from "@/repositories/warehouse/warehouse.repo";
import {sanitizeWarehouseGenericGridQuery} from "@/services/warehouse/query";
import { reverseInventory } from "@/services/inventory/inventory-engine";
import { runBusinessTransaction } from "@/services/transactions/business-transaction";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { acceptanceActorId, acceptanceTransactionEnv, createInventoryFixture, executeInventory } from "../../../../tools/acceptance/inventory-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
const actor = { employeeId: acceptanceActorId, fullName: "Synthetic report reader", divisionId: null, divisionName: "Synthetic report", permissions: ["WAREHOUSE_VIEW", "WAREHOUSE_STOCK_CARD_MANAGE"], scope: { canViewAllUnits: true, canViewAssignedUnits: false, unitIds: [], divisionIds: [], managedDivisionIds: [] } } as unknown as AuthUser;
const keys = () => ({ operationKey: `report:${randomUUID()}`, businessEventKey: `report:${randomUUID()}` });

actual("inventory report paging: literal search, exact numeric sort and totals cover all rows before paging",async()=>{
 await withVerifiedServices(async({pool})=>{
  const marker=`Search %_=${randomUUID()}`,service=new DefaultInventoryReportsService(pool,env);
  const quantities=["2","10","100"],items=[];
  for(const quantity of quantities){const f=await createInventoryFixture(pool,quantity);items.push(f);await pool.execute("UPDATE sms_warehouse.wh_item_master SET item_name=? WHERE id=?",[`${marker} ${quantity}`,f.itemId]);}
  const query={report:"turnover",from:new Date(Date.now()-60_000).toISOString(),to:new Date(Date.now()+1000).toISOString(),search:marker,sortBy:"closingQuantity",sortDirection:"desc",limit:1};
  const first=await service.read(query,actor);
  expect(first.pagination).toEqual({offset:0,limit:1,total:3,hasMore:true});expect(first.rows[0].closingQuantity).toBe("200.000000");
  const second=await service.read({...query,offset:1},actor);expect(second.rows[0].closingQuantity).toBe("20.000000");
  const ascending=await service.read({...query,sortDirection:"asc"},actor);expect(ascending.rows[0].closingQuantity).toBe("4.000000");
  for(const report of ["positions","deadstock"]){const page=await service.read({...query,report,sortBy:report==="deadstock"?"quantity":"closingQuantity"},actor);expect(page.pagination.total).toBe(6);expect(page.rows[0][report==="deadstock"?"quantity":"closingQuantity"]).toBe("100.000000");}
  const none=await service.read({...query,search:`${marker} absent`},actor);expect(none.rows).toEqual([]);expect(none.pagination.total).toBe(0);
 });
});

actual("QTY reports: unfiltered company reports and empty later pages work under the application's query timeout",async()=>{
 await withVerifiedServices(async({pool})=>{
  const connection=await pool.getConnection();
  try{
   await connection.query("SET SESSION MAX_EXECUTION_TIME=5000");
   const service=new DefaultInventoryReportsService({async getConnection(){return {query:connection.query.bind(connection),release(){}};}} as never,env);
   for(const report of ["deadstock","turnover"]){
    const query={report,from:"2026-11-01T00:00:00Z",to:"2026-12-01T00:00:00Z"};
    const result=await service.read(query,actor);
    expect(result.rows.length<=25).toBe(true);expect(result.pagination.limit).toBe(25);
    const beyond=await service.read({...query,offset:result.pagination.total+25},actor);
    expect(beyond.rows).toEqual([]);expect(beyond.pagination.total).toBe(result.pagination.total);
   }
  }finally{await connection.query("SET SESSION MAX_EXECUTION_TIME=0");connection.release();}
 });
});

actual("turnover: per-SKU exact time-weighted quantity excludes transfers and reflects consumption corrections",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createInventoryFixture(pool,"10"),service=new DefaultInventoryReportsService(pool,env);
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",occurredAt:"2024-12-31T00:00:00Z",items:[{itemId:f.itemId,quantity:"10",destination:f.first}]});
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",occurredAt:"2025-01-02T00:00:00Z",items:[{itemId:f.itemId,quantity:"4",sourceBalanceId:f.firstBalanceId}]});
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"TRANSFER",occurredAt:"2025-01-02T00:00:00Z",items:[{itemId:f.itemId,quantity:"1",sourceBalanceId:f.firstBalanceId,destination:f.second}]});
  const query={report:"turnover",from:"2025-01-01T00:00:00Z",to:"2025-01-03T00:00:00Z",itemId:f.itemId};
  const result=await service.read(query,actor);
  expect(result.rows.length).toBe(1);expect(result.rows[0]).toMatchObject({openingQuantity:"10.000000",closingQuantity:"6.000000",averageQuantity:"8.000000000000000000000000",usedQuantity:"4.000000",turnoverRatio:"0.500000",calculationStatus:"CALCULATED"});
  const correction=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",items:[{itemId:f.itemId,sourceBalanceId:f.firstBalanceId,quantity:"1"}]});
  await runBusinessTransaction(pool,acceptanceTransactionEnv,{...keys(),operationType:"acceptance.turnover.reversal",actorId:acceptanceActorId,request:{id:correction.movementId}},connection=>reverseInventory(connection,correction.movementId,keys().businessEventKey,acceptanceActorId));
  const now=await service.read({report:"turnover",from:new Date(Date.now()-60_000).toISOString(),to:new Date(Date.now()+1000).toISOString(),itemId:f.itemId},actor);
  expect(now.rows[0].usedQuantity).toBe("0.000000");expect(now.rows[0].turnoverRatio).toBe("0.000000");
  expect(Object.keys(now.rows[0]).some(key=>/price|cost|amount|value/iu.test(key))).toBe(false);
  const empty=await service.read({...query,offset:99},actor);expect(empty.rows).toEqual([]);expect(empty.pagination.total).toBe(1);
  const zero=await createInventoryFixture(pool,"1");
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",occurredAt:"2024-12-31T00:00:00Z",items:[{itemId:zero.itemId,quantity:"1",destination:zero.first}]});
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",occurredAt:query.from,items:[{itemId:zero.itemId,quantity:"1",sourceBalanceId:zero.firstBalanceId}]});
  expect((await service.read({...query,itemId:zero.itemId},actor)).rows[0]).toMatchObject({averageQuantity:"0.000000000000000000000000",usedQuantity:"1.000000",turnoverRatio:null,calculationStatus:"NO_AVERAGE_STOCK"});
  const tiny=await createInventoryFixture(pool,"0.000001");
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",occurredAt:"2025-01-02T23:59:59.999Z",items:[{itemId:tiny.itemId,quantity:"0.000001",destination:tiny.first}]});
  const tinyResult=(await service.read({...query,itemId:tiny.itemId},actor)).rows[0];
  expect(tinyResult.averageQuantity).not.toBe("0.000000000000000000000000");expect(tinyResult.turnoverRatio).toBe("0.000000");expect(tinyResult.calculationStatus).toBe("CALCULATED");
 });
});

actual("deadstock: twelve calendar months use actual usage and reversals, not receipts or location changes",async()=>{
 await withVerifiedServices(async({pool})=>{
  const service=new DefaultInventoryReportsService(pool,env);
  const idle=await createInventoryFixture(pool,"10"),used=await createInventoryFixture(pool,"10"),recent=await createInventoryFixture(pool,"10"),corrected=await createInventoryFixture(pool,"10");
  for(const f of [idle,used,corrected])await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",occurredAt:"2024-01-01T00:00:00Z",items:[{itemId:f.itemId,quantity:"1",destination:f.first}]});
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"TRANSFER",items:[{itemId:idle.itemId,quantity:"0.123456",sourceBalanceId:idle.firstBalanceId,destination:idle.second}]});
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",occurredAt:"2026-01-01T00:00:00Z",items:[{itemId:used.itemId,quantity:"1",sourceBalanceId:used.firstBalanceId}]});
  const consumed=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"CONSUMPTION",items:[{itemId:corrected.itemId,quantity:"1",sourceBalanceId:corrected.firstBalanceId}]});
  await runBusinessTransaction(pool,acceptanceTransactionEnv,{...keys(),operationType:"acceptance.deadstock.reversal",actorId:acceptanceActorId,request:{id:consumed.movementId}},connection=>reverseInventory(connection,consumed.movementId,keys().businessEventKey,acceptanceActorId));
  const query={report:"deadstock",from:"2026-12-01T00:00:00Z",to:"2027-01-01T00:00:00Z"};
  const unused=await service.read({...query,itemId:idle.itemId,locationId:idle.first.locationId},actor);
  expect(unused.from).toBe("2026-01-01T00:00:00.000Z");expect(unused.rows.length).toBe(1);
  expect(unused.rows[0]).toMatchObject({status:"DEADSTOCK",quantity:"10.876544",lastUsageAt:null});
  const third=(await pool.execute<ResultSetHeader>("INSERT INTO sms_warehouse.wh_storage_locations(location_type,label,is_active) VALUES ('GUDANG','Synthetic new deadstock location',1)"))[0].insertId;
  await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"TRANSFER",items:[{itemId:idle.itemId,quantity:"1",sourceBalanceId:idle.firstBalanceId,destination:{...idle.first,locationId:third}}]});
  expect((await service.read({...query,itemId:idle.itemId,locationId:third},actor)).rows[0]).toMatchObject({status:"DEADSTOCK",lastUsageAt:null});
  expect((await service.read({...query,itemId:used.itemId,locationId:used.first.locationId},actor)).rows).toEqual([]);
  expect((await service.read({...query,itemId:used.itemId,locationId:used.second.locationId},actor)).rows).toEqual([]);
  expect((await service.read({...query,itemId:recent.itemId},actor)).rows.every(row=>row.status==="RECENT_STOCK")).toBe(true);
  expect((await service.read({...query,itemId:corrected.itemId,locationId:corrected.first.locationId},actor)).rows[0].status).toBe("DEADSTOCK");
  const beyond=await service.read({...query,itemId:idle.itemId,offset:99},actor);expect(beyond.rows).toEqual([]);expect(beyond.pagination.total).toBe(3);
  await expect(service.read(query,{...actor,permissions:["WAREHOUSE_REQUEST_VIEW_OWN"]})).rejects.toThrow("INVENTORY_FORBIDDEN");
 });
});

actual("inventory report: exact opening/IN/OUT/closing, both transfer legs and half-open period", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createInventoryFixture(pool, "10.000000");
    await Bun.sleep(5);
    const from = new Date().toISOString();
    await executeInventory(pool, { businessEventKey: `report:${randomUUID()}`, movementType: "TRANSFER", occurredAt: from, items: [{ itemId: f.itemId, sourceBalanceId: f.firstBalanceId, destination: f.second, quantity: "0.100001" }] });
    await Bun.sleep(5);
    const to = new Date().toISOString();
    await executeInventory(pool, { businessEventKey: `report:${randomUUID()}`, movementType: "CONSUMPTION", occurredAt: to, items: [{ itemId: f.itemId, sourceBalanceId: f.firstBalanceId, quantity: "0.000001" }] });
    const service = new DefaultInventoryReportsService(pool, env);
    const result = await service.read({ report: "positions", from, to, itemId: f.itemId }, actor);
    expect(result.pagination.total).toBe(2);
    const first = result.rows.find(row => row.id === f.firstBalanceId)!;
    const second = result.rows.find(row => row.id === f.secondBalanceId)!;
    expect([first.openingQuantity, first.inQuantity, first.outQuantity, first.closingQuantity]).toEqual(["10.000000", "0.000000", "0.100001", "9.899999"]);
    expect([second.openingQuantity, second.inQuantity, second.outQuantity, second.closingQuantity]).toEqual(["10.000000", "0.100001", "0.000000", "10.100001"]);
    const page = await service.read({ report: "positions", from, to, itemId: f.itemId, limit: 1 }, actor);
    expect(page.pagination).toEqual({ offset: 0, limit: 1, total: 2, hasMore: true });
    const next = await service.read({ report: "positions", from, to, itemId: f.itemId, limit: 1, offset: 1 }, actor);
    expect(next.rows[0].id === page.rows[0].id).toBe(false);
    expect(next.pagination.hasMore).toBe(false);
    const beyond = await service.read({ report: "positions", from, to, itemId: f.itemId, offset: 99 }, actor);
    expect(beyond.rows).toEqual([]);
    expect(beyond.pagination.total).toBe(2);
    const location = await service.read({ report: "positions", from, to, itemId: f.itemId, locationId: f.first.locationId }, actor);
    expect(location.rows.length).toBe(1);
    expect(location.rows[0].outQuantity).toBe("0.100001");
  });
});

actual("material report: consumption/reversal retain job attribution and custody transfer is not consumption", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const from = new Date(Date.now() - 1000).toISOString();
    const f = await createInventoryFixture(pool, "10.000000"), carId = randomUUID(), countdownId = randomUUID(), usageId = randomUUID();
    const [division] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('Synthetic report division',?)", [`R${randomUUID().slice(0, 8)}`]);
    await pool.execute("INSERT INTO sms_db.cars(id,unit_name,unit_type,status) VALUES (?,'Synthetic report unit','VIRTUAL','PLAN')", [carId]);
    await pool.execute("INSERT INTO sms_db.sm_jobdesc_countdown(id,car_id,division_id,work_description) VALUES (?,?,?,'Synthetic material job')", [countdownId, carId, division.insertId]);
    await pool.execute(`INSERT INTO sms_warehouse.wh_material_usage(id,ledger_id,countdown_id,car_id,car_name,division_id,division_name,employee_id,item_id,item_name,item_category,qty,uom,usage_date,occurred_at)
      VALUES (?,NULL,?,?,'Synthetic report unit',?,'Synthetic report division',?,?,'Synthetic material','BAHAN',7.000001,'pcs',UTC_DATE(),UTC_TIMESTAMP(3))`, [usageId, countdownId, carId, division.insertId, acceptanceActorId, f.itemId]);
    const consumption = await executeInventory(pool, { businessEventKey: `report:${randomUUID()}`, movementType: "CONSUMPTION", items: [{ itemId: f.itemId, sourceBalanceId: f.firstBalanceId, quantity: "7.000001", materialUsageId: usageId }] });
    await pool.execute("UPDATE sms_warehouse.wh_material_usage SET movement_item_id=? WHERE id=?", [consumption.items[0].movementItemId, usageId]);
    await pool.execute("UPDATE sms_warehouse.wh_material_usage SET price_per_unit=99,total_price=693.000099,item_name=? WHERE id=?",[usageId,usageId]);
    const repository=new MySqlWarehouseRepository(pool,env);
    const legacy=await repository.listMaterialUsage({employeeId:actor.employeeId,scope:actor.scope,query:sanitizeWarehouseGenericGridQuery(new URLSearchParams({search:usageId}),"usageDate")});
    expect(legacy.rows.find(row=>row.usageId===usageId)).toMatchObject({pricePerUnit:null,totalPrice:null});
    const service = new DefaultInventoryReportsService(pool, env);
    const before = await service.read({ report: "material", from, to: new Date(Date.now() + 1000).toISOString(), itemId: f.itemId, countdownId }, actor);
    expect(before.rows.length).toBe(1);
    expect(before.rows[0].netQuantity).toBe("7.000001");
    await Bun.sleep(5);
    const reversalFrom = new Date().toISOString();
    await runBusinessTransaction(pool, acceptanceTransactionEnv, { ...keys(), operationType: "acceptance.report.reversal", actorId: acceptanceActorId, request: { movementId: consumption.movementId } }, connection => reverseInventory(connection, consumption.movementId, `report:${randomUUID()}`, acceptanceActorId));
    await executeInventory(pool, { businessEventKey: `report:${randomUUID()}`, movementType: "CUSTODY_TRANSFER", items: [{ itemId: f.itemId, sourceBalanceId: f.firstBalanceId, destination: f.second, quantity: "1.000001" }] });
    const to = new Date(Date.now() + 1000).toISOString();
    const after = await service.read({ report: "material", from, to, itemId: f.itemId, carId, divisionId: division.insertId }, actor);
    expect(after.rows.length).toBe(1);
    expect([after.rows[0].consumedQuantity, after.rows[0].reversedQuantity, after.rows[0].netQuantity]).toEqual(["7.000001", "7.000001", "0.000000"]);
    expect(after.rows[0].countdownId).toBe(countdownId);
    expect(after.rows[0].job).toBe("Synthetic material job");
    expect(Number(after.rows[0].usageCount)).toBe(1);
    const reversalPeriod = await service.read({ report: "material", from: reversalFrom, to, itemId: f.itemId }, actor);
    expect(reversalPeriod.rows[0].netQuantity).toBe("-7.000001");
    const outside = { ...actor, scope: { ...actor.scope, canViewAllUnits: false, unitIds: [randomUUID()] } };
    const denied = await service.read({ report: "material", from, to, itemId: f.itemId }, outside);
    expect(denied.rows).toEqual([]);
    expect(denied.pagination.total).toBe(0);
  });
});

actual("inventory report: current physical unit scope excludes another unit before aggregation", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createInventoryFixture(pool, "10.000000"), carId = randomUUID();
    await pool.execute("INSERT INTO sms_db.cars(id,unit_name,unit_type,status) VALUES (?,'Synthetic scoped report unit','VIRTUAL','PLAN')", [carId]);
    const service = new DefaultInventoryService(pool, env);
    const card = await service.execute({ ...keys(), action: "STOCK_CARD", carId, label: "Synthetic report physical", items: [{ itemId: f.itemId, physicalItemType: "INDIVIDUAL" }] }, actor);
    const [physical] = await pool.query<RowDataPacket[]>("SELECT p.id,p.stock_card_item_id FROM sms_warehouse.wh_inventory_items p JOIN sms_warehouse.wh_stock_card_items ci ON ci.id=p.stock_card_item_id WHERE ci.stock_card_id=?", [card.id]);
    await executeInventory(pool, { businessEventKey: `report:${randomUUID()}`, movementType: "OPENING_BALANCE", items: [{ itemId: f.itemId, quantity: "1", presenceMove: true, destination: { ...f.first, inventoryItemId: String(physical[0].id), stockCardItemId: String(physical[0].stock_card_item_id) } }] });
    const reports = new DefaultInventoryReportsService(pool, env);
    const query = { report: "positions", from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 1000).toISOString(), itemId: f.itemId };
    const outside = { ...actor, scope: { ...actor.scope, canViewAllUnits: false, unitIds: [randomUUID()] } };
    const visible = await reports.read(query, outside);
    expect(visible.pagination.total).toBe(2);
    expect(visible.rows.some(row => row.carId === carId)).toBe(false);
    const inside = await reports.read({ ...query, carId }, { ...outside, scope: { ...outside.scope, unitIds: [carId] } });
    expect(inside.pagination.total).toBe(1);
    expect(inside.rows[0].closingQuantity).toBe("1.000000");
    expect(Number(inside.rows[0].presenceInCount)).toBe(1);
  });
});
