import { randomUUID } from "node:crypto";
import type { Pool, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import type { ApiEnv } from "../../apps/api/src/config/env";
import type { AuthUser } from "../../packages/contracts/src/auth/auth";
import { MySqlPrRepository } from "../../apps/api/src/repositories/pr/pr.repo";
import { createPrRequestSchema } from "../../packages/contracts/src/pr/pr";
import { createInventoryFixture } from "./inventory-fixture";
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log",CLIENT_DB_NAME:"sms_client"} as ApiEnv;
const keys=()=>({operationKey:`policy:${randomUUID()}`,businessEventKey:`policy:${randomUUID()}`});
export async function createOperationalFixture(pool:Pool, extraPermissions: string[] = []){
  const [division]=await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('Synthetic operational policy',?)",[`P${randomUUID().slice(0,8)}`]);
  let [purchaseDivisions]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_divisi WHERE code='PRC'");
  if(!purchaseDivisions.length){await pool.execute("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('PURCHASING','PRC')");[purchaseDivisions]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_divisi WHERE code='PRC'");}
  if(purchaseDivisions.length!==1)throw new Error("SYNTHETIC_PURCHASE_DIVISION_AMBIGUOUS");
  const carId=randomUUID();await pool.execute("INSERT INTO sms_db.cars(id,unit_name,unit_type,status) VALUES (?,'Synthetic policy unit','VIRTUAL','PLAN')",[carId]);
  const actors:Record<string,AuthUser>={};
  for(const name of ["OP","KD","KP","QA","PM","KEPALA_GUDANG","STAFF_GUDANG","KD_PURCHASE"]){
    const roleName=name==="KD_PURCHASE"?"KD":name;
    const actorDivision=name==="KD_PURCHASE"?Number(purchaseDivisions[0].id):division.insertId;
    let [roles]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_role WHERE role_name=?",[roleName]);
    if(!roles.length){await pool.execute("INSERT INTO sms_db.sm_role(role_name,description) VALUES (?,'Synthetic isolated policy role')",[roleName]);[roles]=await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_role WHERE role_name=?",[roleName]);}
    if(roles.length!==1)throw new Error("SYNTHETIC_ROLE_AMBIGUOUS");
    const permissions=[...extraPermissions,"PR_CREATE","PR_VIEW","VENDOR_CREATE","VENDOR_VIEW","WAREHOUSE_REQUEST","view_all_units",
      ...(["OP","STAFF_GUDANG"].includes(name)?[]:["PR_APPROVE","VENDOR_APPROVE","WAREHOUSE_APPROVE"]),
      ...(name==="STAFF_GUDANG"?["WAREHOUSE_ISSUE","WAREHOUSE_RETURN","INVENTORY_POST"]:[]),
      ...(["KD","KD_PURCHASE","KEPALA_GUDANG"].includes(name)?["PURCHASE_ACCEPT","PURCHASE_VIEW","PURCHASE_ASSIGN","WAREHOUSE_ISSUE","INVENTORY_POST","WAREHOUSE_POLICY_MANAGE"]:[])];
    for(const code of permissions){await pool.execute("INSERT IGNORE INTO sms_db.sys_permissions(permission_code,description,module_name) VALUES (?,?,'synthetic')",[code,code]);await pool.execute("INSERT IGNORE INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code=?",[roles[0].id,code]);}
    const id=`QA-P-${name}-${randomUUID().slice(0,14)}`;
    await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) VALUES (?,?,'SYNTHETIC-NO-LOGIN',?,?,1)",[id,`Synthetic ${name}`,roles[0].id,actorDivision]);
    actors[name]={employeeId:id,fullName:`Synthetic ${name}`,email:null,roleId:Number(roles[0].id),roleName:roleName,divisionId:actorDivision,divisionName:"Synthetic operational policy",grade:null,permissions,scope:{canViewAllUnits:true,canViewAssignedUnits:false,divisionIds:[division.insertId],managedDivisionIds:[division.insertId],unitIds:[carId]}};
  }
  const inventory=await createInventoryFixture(pool,"10.000000");
  const repo=new MySqlPrRepository(()=>pool,env);
  const create=async(actor=actors.OP)=>repo.create({actorId:actor.employeeId,actorName:actor.fullName,divisionName:actor.divisionName!,scope:actor.scope},createPrRequestSchema.parse({...keys(),carId,targetDivisionId:division.insertId,items:[{masterItemId:inventory.itemId,itemName:"Synthetic demand",qty:1,uom:"pcs",originType:"LOKAL"}]}));
  return{actors,carId,divisionId:division.insertId,inventory,create};
}
