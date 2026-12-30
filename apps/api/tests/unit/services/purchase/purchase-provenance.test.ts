import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import {readFile} from "node:fs/promises";
import type {AuthUser} from "@smsystem/contracts/auth";
import {purchaseCommandSchema,type PurchaseCommand} from "@smsystem/contracts/purchase";
import type {ApiEnv} from "@/config/env";
import {PurchaseService} from "@/services/purchase/purchase.service";
import {lockPurchaseApprovalDocument} from "@/services/purchase/purchase-approval";
import {documentHash} from "@/services/transactions/business-transaction";
import {parseMigration} from "../../../../../../tools/schema/runner";

const env={CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log"} as ApiEnv;
const actor={employeeId:"synthetic-purchaser",permissions:["PURCHASE_VIEW","PURCHASE_SOURCE","PURCHASE_ASSIGN","PURCHASE_ORDER"],scope:{canViewAllUnits:true}} as AuthUser;
const keys={operationKey:"synthetic-provenance-operation",businessEventKey:"synthetic-provenance-event"};
async function fixture(input:unknown){
 const command=purchaseCommandSchema.parse(input),{operationKey,...request}=command;
 const operation={id:"123",operation_key:operationKey,business_event_key:command.businessEventKey,operation_type:`purchase.${command.type}`,request_hash:documentHash(request),actor_employee_id:actor.employeeId,result_json:null as string|null,completed_at:null as string|null};
 const writes:Array<{sql:string;values:unknown[]}>=[],queries:Array<{sql:string;values:unknown[]}>=[];
 const header={id:"pr",car_id:"car",requested_by:actor.employeeId,submitted_by:actor.employeeId,request_division_id:1,document_version:1,purchase_received_by:"purchase-head",purchase_received_version:1,status:"HUNTING"};
 const item={id:"pr-line",pr_id:"pr",item_id:"sku",qty:"10",uom:"pcs",status:"HUNTING",completed_at:null};
 let approvalHash="";
 const connection={
  async beginTransaction(){},async commit(){},async rollback(){},release(){},
  async query(sql:string,values:unknown[]=[]):Promise<[unknown[],unknown[]]>{
   queries.push({sql,values});
   if(sql.startsWith("SET TRANSACTION"))return [[],[]];
   if(sql.includes("sm_transaction_operations")&&sql.startsWith("SELECT"))return [[operation],[]];
   if(sql.includes("SELECT e.employee_id,e.role_id"))return [actor.permissions.map(permission_code=>({employee_id:actor.employeeId,role_id:1,division_id:1,division_code:"PRC",role_name:"kepala_divisi",permission_code})),[]];
   if(sql.includes("sm_employee")&&sql.includes("FOR SHARE"))return [[{employee_id:actor.employeeId}],[]];
   if(sql.includes("sm_approval_results"))return [[{id:"approval",subject_type:"PR",final_decision:"APPROVED",document_version:1,document_hash:approvalHash}],[]];
   if(sql.includes("FROM `sms_purchase`.`pur_pr_items`"))return [[{...item,header_status:"HUNTING"}],[]];
   if(sql.includes("pur_pr_header"))return [[header],[]];
   if(sql.includes("pur_pr_assignments"))return [[],[]];
   if(sql.includes("pur_po_revision_items"))return [[{id:"frozen-approved-revision-line",item_id:"sku",po_id:"po",qty:"10",uom:"pcs",document_status:"PURCHASED"}],[]];
   if(sql.includes("pur_shipment_items"))return [[{qty:"0"}],[]];
   throw new Error(`Unexpected offline query: ${sql}`);
  },
  async execute(sql:string,values:unknown[]=[]){
   writes.push({sql,values});
   if(sql.startsWith("UPDATE")&&sql.includes("sm_transaction_operations")){operation.result_json=String(values[0]);operation.completed_at="2026-12-03T00:00:00Z";}
   return [{affectedRows:1},[]];
  },
 };
 const locked=await lockPurchaseApprovalDocument(connection as never,env,{subjectType:"PR",subjectId:"pr"});approvalHash=documentHash(locked.document);
 const service=new PurchaseService({getConnection:async()=>connection} as never,env);
 return {command,service,writes,queries};
}

test("unavailable sourcing binds actual null facts and replay does not create another offer",async()=>{
 const f=await fixture({...keys,type:"sourcing.record",prItemId:"pr-line",availability:"UNAVAILABLE",notes:"Pencarian belum menemukan vendor atau harga."});
 const result=await f.service.execute(actor,f.command),saved=f.writes.find(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_pr_sourcing`"))!;
 expect(saved.values.slice(3,9)).toEqual([null,"sku",null,null,null,"Pencarian belum menemukan vendor atau harga."]);
 expect(f.queries.some(query=>query.sql.includes("pur_vendors"))).toBe(false);
 const before=f.writes.filter(write=>write.sql.includes("pur_pr_sourcing")).length;
 expect(await f.service.execute(actor,f.command)).toEqual(result);
 expect(f.writes.filter(write=>write.sql.includes("pur_pr_sourcing")).length).toBe(before);
 await rejects(f.service.execute({...actor,permissions:[]},f.command),/FORBIDDEN/u);
});

test("shipment freezes locked approved revision and optional geography without trusting caller revision",async()=>{
 const f=await fixture({...keys,type:"shipment.create",carrierName:"Synthetic carrier",trackingNumber:"SYN-TRACK",origin:"Jakarta",destination:"Workshop",items:[{poItemId:"po-line",qty:"2.000001"}]});
 await f.service.execute(actor,f.command);
 const header=f.writes.find(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipments`"))!;
 expect(header.values.slice(3,6)).toEqual(["SYN-TRACK","Jakarta","Workshop"]);
 expect(header.values.slice(6,8)).toEqual([null,null]);
 const line=f.writes.find(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipment_items`"))!;
 expect(line.values.slice(2)).toEqual(["po-line","frozen-approved-revision-line","2.000001"]);
 expect(f.queries.some(query=>query.sql.includes("r.revision_id=h.active_revision_id")&&query.sql.endsWith("FOR UPDATE"))).toBe(true);
 await rejects(f.service.execute({...actor,permissions:[]},f.command),/FORBIDDEN/u);
});

test("shipment stores calendar estimates separately from its actual initial event and replay cannot duplicate either",async()=>{
 const f=await fixture({...keys,type:"shipment.create",carrierName:"Synthetic carrier",trackingNumber:"SYN-ETD",estimatedDeparture:"2099-12-10",estimatedArrival:"2099-12-15",items:[{poItemId:"po-line",qty:"2"}]});
 const result=await f.service.execute(actor,f.command);
 const header=f.writes.find(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipments`"))!;
 expect(header.values.slice(6,9)).toEqual(["2099-12-10","2099-12-15",actor.employeeId]);
 const event=f.writes.find(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipment_events`"))!;
 expect(event.sql).toContain("'IN_TRANSIT',UTC_TIMESTAMP(3)");
 expect(typeof event.values[0]).toBe("string");expect(event.values.slice(1)).toEqual([result.id,actor.employeeId]);
 expect(await f.service.execute(actor,f.command)).toEqual(result);
 expect(f.writes.filter(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipments`")).length).toBe(1);
 expect(f.writes.filter(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipment_events`")).length).toBe(1);
 await rejects(f.service.execute(actor,{...f.command,estimatedDeparture:"2099-12-11"} as PurchaseCommand),/OPERATION_CONFLICT/u);
});

test("shipment binds absent tracking to SQL null and stable retry retains one canonical shipment",async()=>{
 for(const tracking of [{},{trackingNumber:null},{trackingNumber:"T".repeat(150)}]){
  const f=await fixture({...keys,type:"shipment.create",carrierName:"Synthetic carrier",...tracking,items:[{poItemId:"po-line",qty:"1"}]});
  const result=await f.service.execute(actor,f.command);
  const header=f.writes.find(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipments`"))!;
  expect(header.values[3]).toBe(tracking.trackingNumber??null);
  expect(await f.service.execute(actor,f.command)).toEqual(result);
  expect(f.writes.filter(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipments`")).length).toBe(1);
  expect(f.writes.filter(write=>write.sql.includes("INSERT INTO `sms_purchase`.`pur_shipment_events`")).length).toBe(1);
 }
});

test("reassignment preserves the new reason and the outgoing period result separately",async()=>{
 const f=await fixture({...keys,type:"assignment.set",prItemId:"pr-line",employeeId:actor.employeeId,role:"HUNTER",assignmentReason:"Menggantikan PIC yang bertugas di lokasi lain.",completionResult:"Dua sumber sudah diperiksa."});
 await f.service.execute(actor,f.command);
 const ended=f.writes.find(write=>write.sql.startsWith("UPDATE")&&write.sql.includes("pur_pr_assignments"))!;
 expect(ended.values).toEqual(["Dua sumber sudah diperiksa.","pr-line","HUNTER"]);
 expect(ended.sql).toContain("ended_at IS NULL");
 const created=f.writes.find(write=>write.sql.startsWith("INSERT")&&write.sql.includes("pur_pr_assignments"))!;
 expect(created.values.at(-1)).toBe("Menggantikan PIC yang bertugas di lokasi lain.");
 expect(created.values.includes("Dua sumber sudah diperiksa.")).toBe(false);
});

test("purchase provenance migration is guarded, compatible and does not fabricate historical revision links",async()=>{
 const source=await readFile(new URL("../../../../db/migrations/20261127_041_purchase_provenance.sql",import.meta.url),"utf8");
 const migration=parseMigration("20261127_041_purchase_provenance.sql",source);
 expect(migration.steps.length).toBe(7);
 expect(source).toContain("FOREIGN KEY(po_revision_item_id,po_item_id)");
 expect(source).toContain("ADD COLUMN po_revision_item_id VARCHAR(36) NULL");
 expect(/\b(?:UPDATE|INSERT INTO|DELETE FROM)\s+sms_/iu.test(source)).toBe(false);
});

test("shipment ETD migration adds only a nullable date with runner pre/postconditions",async()=>{
 const source=await readFile(new URL("../../../../db/migrations/20261127_045_shipment_estimated_departure.sql",import.meta.url),"utf8");
 const migration=parseMigration("20261127_045_shipment_estimated_departure.sql",source);
 expect(migration.steps.length).toBe(1);
 expect(migration.steps[0]!.sql).toBe("ALTER TABLE sms_purchase.pur_shipments ADD COLUMN estimated_departure DATE NULL");
 expect(migration.steps[0]!.precondition).toContain("COUNT(*)=0");
 expect(migration.steps[0]!.postcondition).toContain("data_type='date' AND is_nullable='YES'");
});

test("shipment optional tracking migration widens existing data without removing the unique reference guard",async()=>{
 const source=await readFile(new URL("../../../../db/migrations/20261127_046_shipment_optional_tracking.sql",import.meta.url),"utf8");
 const migration=parseMigration("20261127_046_shipment_optional_tracking.sql",source);
 expect(migration.steps.length).toBe(1);
 expect(migration.steps[0]!.sql).toBe("ALTER TABLE sms_purchase.pur_shipments MODIFY COLUMN tracking_number VARCHAR(150) NULL");
 expect(migration.steps[0]!.precondition).toContain("character_maximum_length=100 AND is_nullable='NO'");
 expect(migration.steps[0]!.postcondition).toContain("character_maximum_length=150 AND is_nullable='YES'");
 expect(migration.steps[0]!.postcondition).toContain("non_unique=0");
 expect(/\b(?:UPDATE|INSERT INTO|DELETE FROM|DROP)\s+/iu.test(source)).toBe(false);
});
