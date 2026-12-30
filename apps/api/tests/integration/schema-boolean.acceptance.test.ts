import {test,expect} from "bun:test";
import {rejects} from "node:assert/strict";
import type {RowDataPacket} from "mysql2/promise";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {randomUUID} from "node:crypto";
import {acceptanceActorId,createInventoryFixture} from "../../../../tools/acceptance/inventory-fixture";

const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const tables=[
 ["sms_warehouse.wh_item_master","id",["is_active","qc_required","return_required"]],
 ["sms_warehouse.wh_item_groups","id",["is_active"]],
 ["sms_warehouse.wh_item_categories","id",["is_active"]],
 ["sms_warehouse.wh_item_conditions","code",["is_active","is_usable"]],
 ["sms_warehouse.wh_uom","id",["is_active","decimal_allowed"]],
 ["sms_warehouse.wh_warehouses","id",["is_active"]],
 ["sms_warehouse.wh_inventory_balances","id",["presence_active"]],
 ["sms_purchase.pur_responsibility_scopes","code",["is_active"]],
] as const;

actual("Physical boolean flags reject invalid values at MySQL and preserve the original row",async()=>{
 await withVerifiedServices(async({pool})=>{
  const fixture=await createInventoryFixture(pool,"1");
  const connection=await pool.getConnection();
  try{
   for(const [table,key,columns] of tables)for(const column of columns){
    await connection.beginTransaction();
    try{
     if(table==="sms_warehouse.wh_item_groups")await connection.execute("INSERT INTO sms_warehouse.wh_item_groups(id,code,name,is_active) VALUES (?,?,?,1)",[randomUUID(),`SYN-B43-${randomUUID()}`,"Synthetic boolean group"]);
     if(table==="sms_warehouse.wh_item_categories")await connection.execute("INSERT IGNORE INTO sms_warehouse.wh_item_categories(id,code,name,is_active) VALUES (?,'SPARE_PART','Synthetic sparepart category',1)",[randomUUID()]);
     if(table==="sms_warehouse.wh_uom")await connection.execute("INSERT INTO sms_warehouse.wh_uom(id,code,name,dimension,created_by) VALUES (?,?,?,'SYNTHETIC_COUNT',?)",[randomUUID(),`B43-${randomUUID().slice(0,8)}`,"Synthetic boolean unit",acceptanceActorId]);
     const recordId=table==="sms_warehouse.wh_item_master"?fixture.itemId:table==="sms_warehouse.wh_inventory_balances"?fixture.firstBalanceId:null;
     const [rows]=await connection.query<RowDataPacket[]>(`SELECT ${key} recordId,${column} originalValue FROM ${table} ${recordId?`WHERE ${key}=?`:""} ORDER BY ${key} LIMIT 1 FOR UPDATE`,recordId?[recordId]:[]);
     expect(rows.length).toBe(1);
     await rejects(connection.execute(`UPDATE ${table} SET ${column}=? WHERE ${key}=?`,[2,rows[0].recordId]),(error:unknown)=>(error as {errno?:number}).errno===3819,`${table}.${column} must have an enforced boolean CHECK`);
     const [after]=await connection.query<RowDataPacket[]>(`SELECT ${column} originalValue FROM ${table} WHERE ${key}=?`,[rows[0].recordId]);
     expect(after[0].originalValue).toBe(rows[0].originalValue);
    }finally{await connection.rollback();}
   }
  }finally{connection.release();}
 });
});

actual("A quantity-only balance cannot claim independent physical presence",async()=>{
 await withVerifiedServices(async({pool})=>{
  const fixture=await createInventoryFixture(pool,"1");
  const connection=await pool.getConnection();await connection.beginTransaction();
  try{
   const [rows]=await connection.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_inventory_balances WHERE id=? AND inventory_item_id IS NULL AND presence_active=0 FOR UPDATE",[fixture.firstBalanceId]);
   expect(rows.length).toBe(1);
   await rejects(connection.execute("UPDATE sms_warehouse.wh_inventory_balances SET presence_active=1 WHERE id=?",[rows[0].id]),(error:unknown)=>(error as {errno?:number}).errno===3819);
   const [after]=await connection.query<RowDataPacket[]>("SELECT presence_active FROM sms_warehouse.wh_inventory_balances WHERE id=?",[rows[0].id]);expect(after[0].presence_active).toBe(0);
  }finally{await connection.rollback();connection.release();}
 });
});
