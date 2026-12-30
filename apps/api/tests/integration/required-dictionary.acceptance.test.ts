import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect,test } from "bun:test";
import type { RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import type { WebSession } from "@/services/auth/session.service";
import { UnitCatalogService } from "@/services/units/unit-catalog.service";
import { UnitCatalogRepository } from "@/repositories/units/unit-catalog.repo";
import { UnitsRepository } from "@/repositories/units/units.repo";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { getAvailability } from "@/services/inventory/inventory-engine";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { executeInventory } from "../../../../tools/acceptance/inventory-fixture";
import { commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log",CLIENT_DB_NAME:"sms_client"} as ApiEnv;
const checkViolation=(error:unknown)=>Boolean(error&&typeof error==="object"&&"code"in error&&error.code==="ER_CHECK_CONSTRAINT_VIOLATED");

actual("Required dictionary: positive capacity, original PR quantity, PO revision and hash have actual database guards",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["WAREHOUSE_STOCK_CARD_MANAGE","PURCHASE_ORDER","PURCHASE_VENDOR_MANAGE"]),pr=await f.create();
  const [items]=await pool.query<RowDataPacket[]>("SELECT id,qty FROM sms_purchase.pur_pr_items WHERE pr_id=?",[pr.prId]);
  await rejects(pool.execute("UPDATE sms_purchase.pur_pr_items SET qty=0 WHERE id=?",[items[0].id]),checkViolation);
  expect((await pool.query<RowDataPacket[]>("SELECT qty FROM sms_purchase.pur_pr_items WHERE id=?",[items[0].id]))[0][0].qty).toBe(items[0].qty);
  const service=new DefaultInventoryService(pool,env);
  const card=await service.execute({...keys(),action:"STOCK_CARD",carId:f.carId,label:"Synthetic registration guard",items:[{itemId:f.inventory.itemId,physicalItemType:"INDIVIDUAL",serialNumber:randomUUID()}]},f.actors.KD);
  const [physical]=await pool.query<RowDataPacket[]>("SELECT p.id,p.created_by,p.created_at,p.updated_at,p.is_active,p.stock_card_item_id FROM sms_warehouse.wh_inventory_items p JOIN sms_warehouse.wh_stock_card_items c ON c.id=p.stock_card_item_id WHERE c.stock_card_id=?",[card.id]);
  expect(physical[0].created_by).toBe(f.actors.KD.employeeId);expect(physical[0].created_at).not.toBeNull();expect(physical[0].updated_at).not.toBeNull();expect(physical[0].is_active).toBe(1);
  for(const capacity of ["0","-1"])await rejects(pool.execute("UPDATE sms_warehouse.wh_inventory_items SET capacity_qty=? WHERE id=?",[capacity,physical[0].id]),checkViolation);
  await pool.execute("UPDATE sms_warehouse.wh_inventory_items SET capacity_qty=1 WHERE id=?",[physical[0].id]);
  await rejects(pool.execute("UPDATE sms_warehouse.wh_inventory_items SET is_active=2 WHERE id=?",[physical[0].id]),checkViolation);
  await pool.execute("UPDATE sms_warehouse.wh_item_master SET tracking_policy='INDIVIDUAL' WHERE id=?",[f.inventory.itemId]);
  const position={...f.inventory.first,inventoryItemId:String(physical[0].id),stockCardItemId:String(physical[0].stock_card_item_id)};
  const receipt=await executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"OPENING_BALANCE",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,destination:position}]});
  const balanceId=receipt.items[0].destinationBalanceId!;
  const free=async()=>{const c=await pool.getConnection();try{return(await getAvailability(c,[balanceId]))[0].free_qty;}finally{c.release();}};
  expect(await free()).toBe("1.000000");
  await pool.execute("UPDATE sms_warehouse.wh_inventory_items SET is_active=0 WHERE id=?",[physical[0].id]);expect(await free()).toBe("0.000000");
  await rejects(executeInventory(pool,{businessEventKey:keys().businessEventKey,movementType:"TRANSFER",items:[{itemId:f.inventory.itemId,quantity:"1",presenceMove:true,sourceBalanceId:balanceId,destination:{...position,locationId:f.inventory.second.locationId}}]}),/INVENTORY_NOT_AVAILABLE/u);
  expect((await pool.query<RowDataPacket[]>("SELECT qty,presence_active FROM sms_warehouse.wh_inventory_balances WHERE id=?",[balanceId]))[0][0]).toMatchObject({qty:"1.000000",presence_active:1});
  await pool.execute("UPDATE sms_warehouse.wh_inventory_items SET is_active=1 WHERE id=?",[physical[0].id]);
  const purchase=new PurchaseService(pool,env),vendor=await purchase.execute(f.actors.KD,{...keys(),type:"vendor.save",code:`SYN-GUARD-${randomUUID()}`,name:"Synthetic revision guard",active:true});
  const order=await purchase.execute(f.actors.KD,{...keys(),type:"order.create",vendorId:vendor.id,currency:"IDR",method:"NORMAL",items:[{itemId:f.inventory.itemId,qty:"1",unitPrice:"1",uom:"pcs",allocations:[]}]});
  const [revision]=await pool.query<RowDataPacket[]>("SELECT id,version_number,document_hash FROM sms_purchase.pur_po_revisions WHERE po_id=?",[order.id]);
  await rejects(pool.execute("UPDATE sms_purchase.pur_po_revisions SET version_number=0 WHERE id=?",[revision[0].id]),checkViolation);
  for(const hash of ["","a".repeat(63),"z".repeat(64)])await rejects(pool.execute("UPDATE sms_purchase.pur_po_revisions SET document_hash=? WHERE id=?",[hash,revision[0].id]),checkViolation);
  expect((await pool.query<RowDataPacket[]>("SELECT version_number,document_hash FROM sms_purchase.pur_po_revisions WHERE id=?",[revision[0].id]))[0][0]).toMatchObject({version_number:revision[0].version_number,document_hash:revision[0].document_hash});
 });
});

actual("Catalog vehicle boundary rejects virtual unit reads and additional-item writes, preserves physical access",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool),service=new UnitCatalogService(new UnitCatalogRepository(()=>pool,env),new UnitsRepository(()=>pool,env));
  const session={user:f.actors.KD} as WebSession;
  await rejects(service.getOverview(session,f.carId),/UNIT_NOT_FOUND/u);
  await rejects(service.createAdditionalItem(session,f.carId,{itemName:"Synthetic forbidden virtual panel"} as never),/UNIT_NOT_FOUND/u);
  const [additional]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_db.unit_additional_items WHERE car_id=?",[f.carId]);expect(Number(additional[0].n)).toBe(0);
  await pool.execute("UPDATE sms_db.cars SET unit_type='PHYSICAL' WHERE id=?",[f.carId]);
  expect(await service.getOverview(session,f.carId)).toHaveProperty("panels");
 });
});
