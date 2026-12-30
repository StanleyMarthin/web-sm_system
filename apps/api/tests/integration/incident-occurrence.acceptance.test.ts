import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {expect,test} from "bun:test";
import type {RowDataPacket} from "mysql2/promise";
import {inventoryCommandSchema} from "@smsystem/contracts/inventory";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createWarehouseFixture,commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
actual("incident occurrence remains distinct from reporting, retries once, accepts legacy omission and rejects future dates without stock writes",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createWarehouseFixture(pool,redis),notes=`Synthetic incident occurrence ${randomUUID()}`;
  const [before]=await pool.query<RowDataPacket[]>("SELECT CAST(qty AS CHAR) qty,row_version FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]);
  const raw={...keys(),action:"INCIDENT",balanceId:f.inventory.firstBalanceId,incidentType:"DAMAGE",quantity:"1",notes,occurredAt:"2026-12-01T02:45:00.000Z"};
  const command=inventoryCommandSchema.parse(raw);await assert.rejects(f.service.execute(command,{...f.checker,permissions:[]}),/FORBIDDEN/);const saved=await f.service.execute(command,f.checker);expect(await f.service.execute(command,f.checker)).toEqual(saved);
  const [rows]=await pool.query<RowDataPacket[]>("SELECT DATE_FORMAT(occurred_at,'%Y-%m-%d %H:%i:%s') occurred,created_at>occurred_at later,reported_by FROM sms_warehouse.wh_inventory_incidents WHERE id=?",[saved.id]);expect(rows[0]).toMatchObject({occurred:"2026-12-01 02:45:00",reported_by:f.checker.employeeId});expect(Number(rows[0].later)).toBe(1);
  const view=await f.service.read("incidents",{...f.checker,permissions:[...f.checker.permissions,"WAREHOUSE_VIEW"]},false,{search:saved.id,sortBy:"occurredAt",sortDirection:"asc"});expect(view.rows).toHaveLength(1);expect(new Date(view.rows[0].occurredAt as string).toISOString()).toBe(raw.occurredAt);
  const legacy=inventoryCommandSchema.parse({...keys(),action:"INCIDENT",balanceId:raw.balanceId,incidentType:"DAMAGE",quantity:"1",notes:notes+" legacy"});const fallback=await f.service.execute(legacy,f.checker);
  const [defaults]=await pool.query<RowDataPacket[]>("SELECT occurred_at=created_at matches FROM sms_warehouse.wh_inventory_incidents WHERE id=?",[fallback.id]);expect(Number(defaults[0].matches)).toBe(1);
  await assert.rejects(f.service.execute(inventoryCommandSchema.parse({...raw,...keys(),occurredAt:"2999-01-01T00:00:00.000Z"}),f.checker),/INVENTORY_FUTURE_POSTING/);
  expect(Number((await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_incidents WHERE notes IN (?,?)",[notes,notes+" legacy"]))[0][0].n)).toBe(2);
  const [after]=await pool.query<RowDataPacket[]>("SELECT CAST(qty AS CHAR) qty,row_version FROM sms_warehouse.wh_inventory_balances WHERE id=?",[f.inventory.firstBalanceId]);expect(after).toEqual(before);
 });
});
