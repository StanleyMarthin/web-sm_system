import {randomUUID} from "node:crypto";
import {expect,test} from "bun:test";
import type {Pool,RowDataPacket} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {UnitsRepository} from "@/repositories/units/units.repo";
import {UnitCatalogRepository} from "@/repositories/units/unit-catalog.repo";
import {createUnitPanelRequestSchema} from "@smsystem/contracts/unit-panel";
import {createAdditionalCatalogItemRequestSchema} from "@smsystem/contracts/unit-catalog";
import {withVerifiedServices} from "../../../../tools/acceptance/local-services";
import {createOperationalFixture} from "../../../../tools/acceptance/operational-fixture";
import {commandIdentity as keys} from "../../../../tools/acceptance/warehouse-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",WAREHOUSE_DB_NAME:"sms_warehouse",PURCHASE_DB_NAME:"sms_purchase",AUDIT_DB_NAME:"sms_log",CLIENT_DB_NAME:"sms_client"} as ApiEnv;
const rows=async(pool:Pool,sql:string,params:unknown[]=[]) => (await pool.query<RowDataPacket[]>(sql,params))[0];

actual("MD08: additional Master Panel part registers one provisional SKU atomically and retries without posting stock",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["unit_panel.manage"]),actor={...f.actors.KD,employeeId:`QA-ADDITIONAL-${randomUUID()}`.padEnd(50,"X")},repo=new UnitsRepository(()=>pool,env);
  await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) VALUES (?,'Synthetic additional actor','SYNTHETIC-NO-LOGIN',?,?,1)",[actor.employeeId,actor.roleId,actor.divisionId]);
  const parent=await repo.createUnitPanel({unitId:f.carId,actorId:actor.employeeId,employeeId:actor.employeeId,scope:actor.scope,input:createUnitPanelRequestSchema.parse({section:"SYN",name:`Synthetic parent ${randomUUID()}`})});
  const input=createUnitPanelRequestSchema.parse({...keys(),parentId:parent.id,section:"SYN",name:`Synthetic extra part ${randomUUID()}`,partNumber:"SYN-ADDITIONAL"});
  const command={unitId:f.carId,actorId:actor.employeeId,employeeId:actor.employeeId,scope:actor.scope,input};
  const results=await Promise.all([repo.createUnitPanel(command),repo.createUnitPanel(command)]);expect(results[0]).toEqual(results[1]);
  const mapped=await rows(pool,"SELECT i.id,i.item_name,i.part_number,i.uom,i.verification_status,i.created_by,p.verification_status mappingStatus FROM sms_warehouse.wh_item_panel_mapping p JOIN sms_warehouse.wh_item_master i ON i.id=p.item_id WHERE p.master_panel_id=?",[results[0].id]);
  expect(mapped.length).toBe(1);expect(mapped[0]).toMatchObject({item_name:input.name,part_number:"SYN-ADDITIONAL",uom:null,verification_status:"PROVISIONAL",created_by:actor.employeeId,mappingStatus:"UNVERIFIED"});
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE item_id=?",[mapped[0].id]))[0].n)).toBe(0);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_log.log_audit_trails WHERE table_name='wh_item_master' AND record_id=? AND change_reason='item.additional.create'",[mapped[0].id]))[0].n)).toBe(1);
 });
});

actual("MD08: catalog additional-part link preserves identity on replay; failed outbox rolls back both schemas",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool,["UNIT_CATALOG_MANAGE"]),actor=f.actors.KD,repo=new UnitCatalogRepository(()=>pool,env);
  if(!(await rows(pool,"SELECT id FROM sms_db.catalog_components WHERE code='BODY'")).length)await pool.execute("INSERT INTO sms_db.catalog_components(id,code,component_name) SELECT COALESCE(MAX(id),0)+1,'BODY','Synthetic BODY' FROM sms_db.catalog_components");
  const input=createAdditionalCatalogItemRequestSchema.parse({...keys(),itemName:`Synthetic catalog extra ${randomUUID()}`,componentName:"BODY",panelName:"SYN",partNumber:"SYN-PART"});
  const item=await repo.createAdditionalItem(f.carId,actor.employeeId,input);expect(await repo.createAdditionalItem(f.carId,actor.employeeId,input)).toEqual(item);
  const linked=await rows(pool,"SELECT a.item_master_id,i.verification_status FROM sms_db.unit_additional_items a JOIN sms_warehouse.wh_item_master i ON i.id=a.item_master_id WHERE a.id=?",[item.id]);expect(linked.length).toBe(1);expect(linked[0].verification_status).toBe("PROVISIONAL");
  const failed={...input,...keys(),itemName:`Synthetic rolled back extra ${randomUUID()}`};
  const failing={getConnection:async()=>{const c=await pool.getConnection();return new Proxy(c,{get(t,k){if(k==="execute")return async(sql:string,p:unknown[])=>{if(sql.includes('sm_transaction_outbox'))throw new Error("SYNTHETIC_ADDITIONAL_OUTBOX_FAILURE");return t.execute(sql,p);};const value=Reflect.get(t,k);return typeof value==="function"?value.bind(t):value;}});}} as Pool;
  await expect(new UnitCatalogRepository(()=>failing,env).createAdditionalItem(f.carId,actor.employeeId,failed)).rejects.toThrow("SYNTHETIC_ADDITIONAL_OUTBOX_FAILURE");
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_db.unit_additional_items WHERE car_id=? AND item_name=?",[f.carId,failed.itemName]))[0].n)).toBe(0);
  expect(Number((await rows(pool,"SELECT COUNT(*) n FROM sms_warehouse.wh_item_master WHERE item_name=?",[failed.itemName]))[0].n)).toBe(0);
  await pool.execute("DELETE rp FROM sms_db.sys_role_permissions rp JOIN sms_db.sys_permissions p ON p.id=rp.permission_id WHERE rp.role_id=? AND p.permission_code='UNIT_CATALOG_MANAGE'",[actor.roleId]);
  await expect(repo.createAdditionalItem(f.carId,actor.employeeId,{...failed,...keys()})).rejects.toThrow("FORBIDDEN");
 });
});
