import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {ApiEnv} from "@/config/env";
import type {Pool,RowDataPacket} from "mysql2/promise";
import {expireReservationBatch} from "@/services/inventory/reservation-expiry.service";
import {getAvailability} from "@/services/inventory/inventory-engine";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createWarehouseFixture,commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
const rows=async(pool:Pool,sql:string,values:unknown[]=[])=> (await pool.query<RowDataPacket[]>(sql,values))[0];
actual("reservation expiry releases only outstanding quantity, never changes physical stock, and two workers record one expiry",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("10");await f.approve(request.id);
  const reservation=await f.service.execute({...keys(),action:"RESERVE",balanceId:f.inventory.firstBalanceId,requestItemId:request.itemId,quantity:"10",expiresAt:new Date(Date.now()+60_000).toISOString()},f.checker);
  await f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:f.inventory.firstBalanceId,destination:f.inventory.second,quantity:"2",reservationId:reservation.id},f.checker);
  await pool.execute("UPDATE sms_warehouse.wh_reservations SET expires_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE id=?",[reservation.id]);
  const connection=await pool.getConnection();try{const [availability]=await getAvailability(connection,[f.inventory.firstBalanceId]);expect(availability.free_qty).toBe("8.000000");expect(availability.reserved_qty).toBe("0.000000");}finally{connection.release();}
  const before=(await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n;
  await Promise.all([expireReservationBatch(pool,env),expireReservationBatch(pool,env)]);
  expect((await rows(pool,"SELECT status,fulfilled_qty,released_qty FROM sms_warehouse.wh_reservations WHERE id=?",[reservation.id]))[0]).toMatchObject({status:"EXPIRED",fulfilled_qty:"2.000000",released_qty:"8.000000"});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='inventory.reservation.expired' AND aggregate_reference=?",[reservation.id]))[0].n)).toBe(1);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_log.log_audit_trails WHERE table_name='wh_reservations' AND record_id=?",[reservation.id]))[0].n)).toBe(1);
  expect((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movements"))[0].n).toBe(before);
  await rejects(f.service.execute({...keys(),action:"FULFILL",requestItemId:request.itemId,expectedVersion:1,sourceBalanceId:f.inventory.firstBalanceId,destination:f.inventory.second,quantity:"1",reservationId:reservation.id},f.checker),/INVENTORY_RESERVATION_MISMATCH/u);
 });
});
actual("reservation expiry and a concurrent new reservation share the balance lock and cannot lose released stock or oversubscribe",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),request=await f.createRequest("10");await f.approve(request.id);
  const expired=await f.service.execute({...keys(),action:"RESERVE",balanceId:f.inventory.firstBalanceId,requestItemId:request.itemId,quantity:"10"},f.checker);
  await pool.execute("UPDATE sms_warehouse.wh_reservations SET expires_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE id=?",[expired.id]);
  const command={...keys(),action:"RESERVE",balanceId:f.inventory.firstBalanceId,requestItemId:request.itemId,quantity:"10"};
  const [reserved]=await Promise.all([f.service.execute(command,f.checker),expireReservationBatch(pool,env)]);
  expect(await f.service.execute(command,f.checker)).toEqual(reserved);
  expect((await rows(pool,"SELECT status,released_qty FROM sms_warehouse.wh_reservations WHERE id=?",[expired.id]))[0]).toMatchObject({status:"EXPIRED",released_qty:"10.000000"});
  expect((await rows(pool,"SELECT CAST(SUM(reserved_qty-fulfilled_qty-released_qty) AS CHAR) qty FROM sms_warehouse.wh_reservations WHERE balance_id=? AND status IN ('ACTIVE','PARTIAL')",[f.inventory.firstBalanceId]))[0].qty).toBe("10.000000");
  expect((await rows(pool,"SELECT qty FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]))[0].qty).toBe("10.000000");
 });
});
