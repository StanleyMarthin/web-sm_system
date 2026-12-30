import {expect,test} from "bun:test";
import {rejects} from "node:assert/strict";
import type {Pool,RowDataPacket} from "mysql2/promise";
import {assertReadArm,candidates,compareCandidates,configureReadArm,readArmPlan,readIndexFingerprint} from "./indexes";
import {phase4ArmOptions} from "./profile";

function fixture(){
 const index=(name:string,column:string,unique=false,visible=true)=>({TABLE_SCHEMA:"sms_warehouse",TABLE_NAME:"wh_item_master",INDEX_NAME:name,NON_UNIQUE:unique?0:1,IS_VISIBLE:visible?"YES":"NO",SEQ_IN_INDEX:1,COLUMN_NAME:column,SUB_PART:null,INDEX_TYPE:"BTREE"}) as RowDataPacket;
 return {indexes:[index("PRIMARY","id",true),index("uq_code","item_code",true),index("fk_category","category_id"),index("ph4_item_name","item_name",false,false),index("legacy_part_number","part_number")],foreign:[{CONSTRAINT_SCHEMA:"sms_warehouse",TABLE_NAME:"wh_item_master",CONSTRAINT_NAME:"fk_category",COLUMN_NAME:"category_id",ORDINAL_POSITION:1}] as RowDataPacket[]};
}
test("baseline preserves PK/unique/FK paths and selected arm adds only explicit existing candidates",()=>{
 const inventory=fixture(),baseline=readArmPlan(inventory,phase4ArmOptions());
 expect(baseline.required.length).toBe(3);expect(baseline.changes.map(row=>[row.index,row.visible])).toEqual([["legacy_part_number",false]]);
 const selected=readArmPlan(inventory,phase4ArmOptions("selected",["IX-003"]));
 expect(selected.changes.map(row=>[row.index,row.visible])).toEqual([["ph4_item_name",true],["legacy_part_number",false]]);
 expect(()=>readArmPlan(inventory,phase4ArmOptions("selected",["IX-999"]))).toThrow("PHASE4_CANDIDATE_UNKNOWN");
 expect(()=>readArmPlan(inventory,phase4ArmOptions("selected",["IX-004"]))).toThrow("PHASE4_SELECTED_INDEX_MISSING_OR_CHANGED");
 expect(candidates.find(row=>row.id==="IX-002")!.queries).toEqual(["Q01.partNumber"]);
});
test("index identity is order-independent and detects visibility or indexed-column drift",()=>{
 const inventory=fixture(),fingerprint=readIndexFingerprint(inventory.indexes);
 expect(readIndexFingerprint([...inventory.indexes].reverse())).toBe(fingerprint);
 expect(readIndexFingerprint(inventory.indexes.map(row=>row.INDEX_NAME==="ph4_item_name"?{...row,IS_VISIBLE:"YES"} as RowDataPacket:row))).not.toBe(fingerprint);
 expect(readIndexFingerprint(inventory.indexes.map(row=>row.INDEX_NAME==="ph4_item_name"?{...row,COLUMN_NAME:"part_number"} as RowDataPacket:row))).not.toBe(fingerprint);
});
test("configuring a selected read arm toggles existing indexes without creating or dropping keys",async()=>{
 const inventory=fixture(),writes:string[]=[];
 const pool={async query(sql:string){
  if(sql.includes("information_schema.STATISTICS"))return [inventory.indexes,[]];
  if(sql.includes("information_schema.KEY_COLUMN_USAGE"))return [inventory.foreign,[]];
  writes.push(sql);const match=/ALTER INDEX `([^`]+)` (VISIBLE|INVISIBLE)$/u.exec(sql);if(!match)throw Error("unexpected mutation");
  const row=inventory.indexes.find(row=>row.INDEX_NAME===match[1]);if(!row)throw Error("missing index");row.IS_VISIBLE=match[2]==="VISIBLE"?"YES":"NO";return [[],[]];
 }} as unknown as Pool;
 await rejects(assertReadArm(pool,phase4ArmOptions("selected",["IX-003"])),/PHASE4_READ_ARM_NOT_CONFIGURED/u);
 const result=await configureReadArm(pool,phase4ArmOptions("selected",["IX-003"]));
 expect(result.selected).toEqual(["sms_warehouse.wh_item_master.ph4_item_name"]);expect(result.physicalConstraintOnly).toBe(false);expect(writes.length).toBe(2);
 const verified=await assertReadArm(pool,phase4ArmOptions("selected",["IX-003"]));expect(verified.indexFingerprint).toBe(result.indexFingerprint);expect(writes.some(sql=>/CREATE|DROP/u.test(sql))).toBe(false);
});
test("index comparison refuses to change a running matrix target",async()=>{
 let released=false,reads=0;
 const pool={async getConnection(){return{async query(){return [[{locked:0}],[]];},release(){released=true;}};},async query(){reads++;throw Error("index query must not run");}} as unknown as Pool;
 await rejects(compareCandidates(pool,[]),/PHASE4_MATRIX_ALREADY_RUNNING/u);
 expect(released).toBe(true);expect(reads).toBe(0);
});
