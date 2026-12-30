import { describe, expect, it } from "bun:test";
import assert from "node:assert/strict";
import { createPrRequestSchema } from "@smsystem/contracts/pr";
import type { ApiEnv } from "@/config/env";
import { MySqlPrRepository } from "../../../../src/repositories/pr/pr.repo";
import {lockPurchaseApprovalDocument} from "@/services/purchase/purchase-approval";
import {assertFinalApproval} from "@/services/approval/approval.service";
import {documentHash} from "@/services/transactions/business-transaction";

function fixture(panelExists: boolean | number[] = true, existingItems: Array<Record<string, unknown>> = [], sources: Array<Record<string,unknown>> = []) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  let commits = 0;
  let rollbacks = 0;
  let operation:Record<string,unknown>|null=null;
  const connection = {
    beginTransaction: async () => undefined,
    commit: async () => { commits++; },
    rollback: async () => { rollbacks++; },
    release: () => undefined,
    query: async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      if(sql.includes("sm_transaction_operations"))return[[operation]];
      if(sql.includes("e.role_id")&&sql.includes("e.employee_id"))return[[{employee_id:"EMP-1",role_id:1,division_id:1,role_name:"OP",permission_code:"PR_CREATE"}]];
      if(sql.includes("sm_divisi"))return[[{id:1}]];
      if(sql.includes("sm_document_sequences"))return[[{next_value:"1"}]];
      if(sql.includes("outstanding_qty")&&sql.includes("wh_transaction_items"))return[sources];
      if(sql.includes("wh_item_master"))return[[{id:params[0],uom:"pcs",is_active:1,canonical_item_id:null}]];
      if(sql.includes("sm_jobdesc_countdown"))return[params[0]==="COUNTDOWN-FOREIGN"?[]:[{id:params[0],panel_id:params[0]==="COUNTDOWN-2"?534:533}]];
      if(sql.includes("SELECT * FROM `sms_purchase`.`pur_pr_header`"))return[[{id:"PR-1",requested_by:"EMP-1",status:"OPEN",document_version:1,division_name:"INTERIOR"}]];
      if(sql.includes("SELECT * FROM `sms_purchase`.`pur_pr_items`"))return[existingItems];
      if(sql.includes("cars"))return[[{id:"220S"}]];
      if (sql.includes("master_panels")) return [(Array.isArray(panelExists) ? panelExists.includes(Number(params[0])) : panelExists) ? [{ id: params[0] }] : []];
      return [[]];
    },
    execute: async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      if(sql.includes("INSERT INTO")&&sql.includes("sm_transaction_operations"))operation={id:"1",operation_key:params[0],business_event_key:params[1],operation_type:params[2],request_hash:params[3],actor_employee_id:params[4],completed_at:null,result_json:null};
      return [{ affectedRows: 1 }];
    },
  };
  const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log" } as ApiEnv;
  return {
    repository: new MySqlPrRepository(() => ({ getConnection: async () => connection }) as never, env),
    statements,
    get commits() { return commits; },
    get rollbacks() { return rollbacks; },
  };
}

const context = { actorId: "EMP-1", actorName: "Requester", divisionName: "INTERIOR",scope:{canViewAllUnits:true,canViewAssignedUnits:false,divisionIds:[],managedDivisionIds:[],unitIds:[]} };
const input = createPrRequestSchema.parse({
  operationKey:"synthetic-pr-create",businessEventKey:"synthetic-pr-intent",
  carId: "220S", panelId: 533,
  items: [{ itemName: "Bracket", qty: 1, uom: "pcs" }],
});

describe("PR master panel relation", () => {
  it("accepts a unit master part without a Countdown and saves the header reference", async () => {
    const f = fixture();
    await f.repository.create(context, input);
    const validation = f.statements.find(({ sql }) => sql.includes("master_panels"));
    expect(/WHERE id\s*=\s*\? AND car_id\s*=\s*\?/u.test(validation?.sql??"")).toBe(true);
    expect(validation?.params).toEqual([533, "220S"]);
    expect(f.statements.some(({ sql }) => sql.includes("sm_jobdesc_countdown"))).toBe(false);
    const insert = f.statements.find(({ sql }) => sql.includes("INSERT INTO `sms_purchase`.`pur_pr_header`"));
    expect(insert?.params[3]).toBe(533);
    expect(f.commits).toBe(1);
    expect(f.rollbacks).toBe(0);
  });

  it("rejects a missing or cross-unit master part before writing a PR", async () => {
    const f = fixture(false);
    await assert.rejects(f.repository.create(context, input), /UNIT_PANEL_NOT_FOUND/);
    expect(f.statements.some(({ sql }) => sql.includes("INSERT INTO `sms_purchase`.`pur_pr_header`"))).toBe(false);
    expect(f.commits).toBe(0);
    expect(f.rollbacks).toBe(1);
  });

  it("keeps multi-item name-only PRs without inventing a master relation", async () => {
    const f = fixture();
    await f.repository.create(context, { ...input, panelId: null, items: [input.items[0]!, { ...input.items[0]!, itemName: "Bolt" }] });
    expect(f.statements.some(({ sql }) => sql.includes("master_panels"))).toBe(false);
    const insert = f.statements.find(({ sql }) => sql.includes("INSERT INTO `sms_purchase`.`pur_pr_header`"));
    expect(insert?.params[3]).toBe(null);
    expect(f.statements.filter(({ sql }) => sql.includes("INSERT INTO") && sql.includes("pur_pr_items")).length).toBe(2);
  });

  it("retains each selected panel when one PR has two different Master Panel parts", async () => {
    const f=fixture([533,534]);
    const request=createPrRequestSchema.parse({...input,panelId:null,items:[{...input.items[0],panelId:533},{...input.items[0],panelId:534}]});
    expect(request.items.map(item=>item.panelId)).toEqual([533,534]);
    await f.repository.create(context,request);
    const inserts=f.statements.filter(({sql})=>sql.includes("INSERT INTO")&&sql.includes("pur_pr_items"));
    expect(inserts.map(({params})=>params.at(-1))).toEqual([533,534]);
    expect(inserts.every(({sql})=>sql.includes("master_panel_id"))).toBe(true);
    expect(f.statements.filter(({sql})=>sql.includes("master_panels")).map(({params})=>params[0])).toEqual([533,534]);
    expect(f.commits).toBe(1);
  });

  it("rejects a forged detail panel before writing the PR header or items", async () => {
    const f=fixture([533]);
    const request=createPrRequestSchema.parse({...input,panelId:null,items:[{...input.items[0],panelId:999}]});
    await assert.rejects(f.repository.create(context,request),/UNIT_PANEL_NOT_FOUND/u);
    expect(f.statements.some(({sql})=>sql.includes("INSERT INTO `sms_purchase`.`pur_pr_"))).toBe(false);
    expect(f.rollbacks).toBe(1);
  });

  it("uses the legacy common panel for new items when detail panel is omitted", async () => {
    const f=fixture([533]);
    await f.repository.create(context,input);
    const item=f.statements.find(({sql})=>sql.includes("INSERT INTO `sms_purchase`.`pur_pr_items`"));
    expect(item?.params.at(-1)).toBe(533);
  });

  it("preserves stored detail panel on a keyless legacy edit and invalidates prior submission", async()=>{
    const f=fixture([533,534],[{id:"ITEM-1",master_panel_id:534,countdown_id:"COUNTDOWN-2",cancelled_qty:"0"}]);
    await f.repository.update("PR-1",{...input,expectedVersion:1,panelId:null,items:[input.items[0]!] },context);
    const item=f.statements.find(({sql})=>sql.includes("INSERT INTO `sms_purchase`.`pur_pr_items`"));
    expect(item?.params.at(-1)).toBe(534);
    expect(item?.params.at(-2)).toBe("COUNTDOWN-2");
    const update=f.statements.find(({sql})=>sql.startsWith("UPDATE `sms_purchase`.`pur_pr_header` SET car_id="));
    expect(update?.sql).toContain("document_version=document_version+1");
    expect(update?.sql).toContain("submitted_by=NULL");
    expect(update?.sql).toContain("purchase_received_version=NULL");
    expect(f.commits).toBe(1);
  });

  it("retains a Countdown reference only when it belongs to the selected unit and panel",async()=>{
    const f=fixture([533]);
    const request=createPrRequestSchema.parse({...input,items:[{...input.items[0],panelId:533,countdownId:"COUNTDOWN-1"}]});
    await f.repository.create(context,request);
    const item=f.statements.find(({sql})=>sql.includes("INSERT INTO `sms_purchase`.`pur_pr_items`"));
    expect(item?.params.at(-2)).toBe("COUNTDOWN-1");
    const validation=f.statements.find(({sql})=>sql.includes("sm_jobdesc_countdown"));
    expect(validation?.params).toEqual(["COUNTDOWN-1","220S"]);
    expect(validation?.sql).toContain("FOR SHARE");
    for(const countdownId of ["COUNTDOWN-2","COUNTDOWN-FOREIGN"]){
      const denied=fixture([533]);
      await assert.rejects(denied.repository.create(context,{...request,items:[{...request.items[0]!,countdownId}]}),/PR_COUNTDOWN_PARENT_MISMATCH/u);
      expect(denied.statements.some(({sql})=>sql.includes("INSERT INTO `sms_purchase`.`pur_pr_"))).toBe(false);
      expect(denied.rollbacks).toBe(1);
    }
  });

  it("returns exact detail lineage and uses the common header panel only for legacy null details",async()=>{
    let sqlRead="";
    const rows=[{itemId:"A",panelId:533,panelName:"Bracket A",countdownId:"COUNTDOWN-1"},{itemId:"B",panelId:534,panelName:"Bracket B",countdownId:null}];
    const repository=new MySqlPrRepository(()=>({query:async(sql:string)=>{
      if(sql.includes("i.id AS itemId")){sqlRead=sql;return[rows];}
      return[[{prId:"PR-1",prNumber:"PR-SYN",requestedBy:"EMP-1",status:"OPEN",accTracking:"PENDING_ADV"}]];
    }}) as never,{PURCHASE_DB_NAME:"sms_purchase",CORE_DB_NAME:"sms_db"} as ApiEnv);
    const detail=await repository.findById({employeeId:"EMP-1",scope:context.scope,prId:"PR-1"});
    expect(detail?.items.map(({panelId,panelName,countdownId})=>({panelId,panelName,countdownId}))).toEqual(rows.map(({panelId,panelName,countdownId})=>({panelId,panelName,countdownId})));
    expect(sqlRead).toContain("COALESCE(i.master_panel_id,h.master_panel_id)");
    expect(sqlRead).toContain("panel.name_part");
  });

  it("binds approval to selected panel/Countdown without changing old all-null document hashes",async()=>{
    const env={PURCHASE_DB_NAME:"sms_purchase",CORE_DB_NAME:"sms_db"} as ApiEnv;
    const item:Record<string,unknown>={id:"A",item_name:"Bracket",qty:"1",uom:"pcs"};
    const connection={query:async(sql:string)=>[sql.includes("pur_pr_header")?[{id:"PR-1",document_version:1,requested_by:"EMP-1"}]:[item]]} as never;
    const reference={subjectType:"PR" as const,subjectId:"PR-1"};
    const legacy=await lockPurchaseApprovalDocument(connection,env,reference);
    item.master_panel_id=null;item.countdown_id=null;
    item.source_transaction_item_id=null;
    const nullable=await lockPurchaseApprovalDocument(connection,env,reference);
    expect(documentHash(nullable.document)).toBe(documentHash(legacy.document));
    item.master_panel_id=533;
    const first=await lockPurchaseApprovalDocument(connection,env,reference);
    item.master_panel_id=534;
    const second=await lockPurchaseApprovalDocument(connection,env,reference);
    expect(documentHash(second.document)).not.toBe(documentHash(first.document));
    item.countdown_id="COUNTDOWN-2";
    const countdown=await lockPurchaseApprovalDocument(connection,env,reference);
    expect(documentHash(countdown.document)).not.toBe(documentHash(second.document));
    item.source_transaction_item_id="WAREHOUSE-DETAIL-1";
    const warehouse=await lockPurchaseApprovalDocument(connection,env,reference);
    expect(documentHash(warehouse.document)).not.toBe(documentHash(countdown.document));
    const approved={query:async()=>[[{id:"FINAL-1",subject_type:"PR",final_decision:"APPROVED",document_version:1,document_hash:documentHash(first.document)}]]} as never;
    await assert.rejects(assertFinalApproval(approved,{...reference,documentVersion:second.version,documentHash:documentHash(second.document)},env),/FINAL_APPROVAL_REQUIRED/u);
  });

  it("retains an authorized Warehouse source and derives its canonical SKU/panel/Countdown",async()=>{
    const source={id:"WH-LINE-1",request_id:"WH-1",car_id:"220S",division_id:1,requester_id:"EMP-1",employee_id:"EMP-1",
      document_status:"SUBMITTED",purpose:"INSTALL",item_id:"SKU-1",master_panel_id:533,countdown_id:"COUNTDOWN-1",outstanding_qty:"2.000000"};
    const f=fixture(true,[],[source]);
    const request=createPrRequestSchema.parse({...input,panelId:null,items:[{...input.items[0],sourceTransactionItemId:source.id}]});
    await f.repository.create(context,request);
    const insert=f.statements.find(({sql})=>sql.includes("INSERT INTO `sms_purchase`.`pur_pr_items`"));
    expect(insert?.params[2]).toBe("SKU-1");
    expect(insert?.params.at(-3)).toBe(source.id);
    expect(insert?.params.at(-2)).toBe("COUNTDOWN-1");
    expect(insert?.params.at(-1)).toBe(533);
    expect(f.commits).toBe(1);
  });

  it("rejects foreign, closed, fulfilled or mismatched Warehouse provenance atomically",async()=>{
    const source={id:"WH-LINE-1",request_id:"WH-1",car_id:"220S",division_id:1,requester_id:"EMP-1",employee_id:"EMP-1",
      document_status:"SUBMITTED",purpose:"INSTALL",item_id:"SKU-1",master_panel_id:533,countdown_id:"COUNTDOWN-1",outstanding_qty:"2.000000"};
    const request=createPrRequestSchema.parse({...input,items:[{...input.items[0],sourceTransactionItemId:source.id}]});
    for(const change of [{car_id:"OTHER"},{division_id:2},{document_status:"CANCELLED"},{purpose:"STORE"},
      {outstanding_qty:"0.000000"},{item_id:"OTHER-SKU",masterItemId:"SKU-1"},{master_panel_id:999},{countdown_id:"OTHER-JOB",countdownId:"COUNTDOWN-1"}]){
      const f=fixture(true,[],[{...source,...change}]);
      await assert.rejects(f.repository.create(context,{...request,items:[{...request.items[0]!,
        ...("masterItemId" in change?{masterItemId:change.masterItemId}:{}),...("countdownId" in change?{countdownId:change.countdownId}:{})}]}),/PR_WAREHOUSE_SOURCE_/u);
      expect(f.commits).toBe(0);expect(f.rollbacks).toBe(1);
      expect(f.statements.some(({sql})=>sql.includes("INSERT INTO `sms_purchase`.`pur_pr_"))).toBe(false);
    }
  });

  it("preserves stored Warehouse provenance on legacy edits that omit the optional field",async()=>{
    const source={id:"WH-LINE-1",request_id:"WH-1",car_id:"220S",division_id:1,requester_id:"EMP-1",employee_id:"EMP-1",
      document_status:"SUBMITTED",purpose:"INSTALL",item_id:"SKU-1",master_panel_id:533,countdown_id:"COUNTDOWN-1",outstanding_qty:"2.000000"};
    const f=fixture(true,[{id:"PR-LINE-1",source_transaction_item_id:source.id,master_panel_id:533,countdown_id:"COUNTDOWN-1",cancelled_qty:"0"}],[source]);
    await f.repository.update("PR-1",{...input,expectedVersion:1,items:[input.items[0]!] },context);
    const insert=f.statements.find(({sql})=>sql.includes("INSERT INTO `sms_purchase`.`pur_pr_items`"));
    expect(insert?.params.at(-3)).toBe(source.id);
    expect(insert?.sql).toContain("source_transaction_item_id=VALUES(source_transaction_item_id)");
    expect(f.commits).toBe(1);
  });
});
