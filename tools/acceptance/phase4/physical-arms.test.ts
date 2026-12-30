import {expect,test} from "bun:test";
import {doesNotThrow} from "node:assert/strict";
import type {RowDataPacket} from "mysql2/promise";
import {physicalIndexPlan,assertPhysicalClone,selectedPhysicalCandidates} from "./physical-arms";
import {candidates} from "./indexes";
import {phase4Directory,defaultPhase4StatePath} from "./environment";
import {createLocalConfig} from "../../local/config";
test("physical baseline retains every integrity key and removes only optional indexes on a newly guarded clone",()=>{
 const index=(name:string,column:string,unique=false)=>({TABLE_SCHEMA:"sms_warehouse",TABLE_NAME:"wh_item_master",INDEX_NAME:name,NON_UNIQUE:unique?0:1,IS_VISIBLE:"YES",SEQ_IN_INDEX:1,COLUMN_NAME:column,SUB_PART:null,INDEX_TYPE:"BTREE"}) as RowDataPacket;
 const inventory={indexes:[index("PRIMARY","id",true),index("uq_code","item_code",true),index("fk_category","category_id"),index("legacy_name","item_name")],foreign:[{CONSTRAINT_SCHEMA:"sms_warehouse",TABLE_NAME:"wh_item_master",CONSTRAINT_NAME:"fk_category",COLUMN_NAME:"category_id",ORDINAL_POSITION:1}] as RowDataPacket[]};
 const baseline=physicalIndexPlan(inventory,[]);expect(baseline.required.length).toBe(3);expect(baseline.drops.map(row=>row.name)).toEqual(["legacy_name"]);expect(baseline.creates).toEqual([]);
 const selected=physicalIndexPlan(inventory,[candidates.find(row=>row.id==="IX-003")!]);expect(selected.creates.length).toBe(1);expect(selected.creates[0].sql).toContain("ph4_item_name");
 const id="11111111-1111-4111-8111-111111111111",uuid="22222222-2222-4222-8222-222222222222";
 const target={id,folder:`${phase4Directory}/${id}`,mysqlName:`smsystem-phase4-mysql-${id}`,redisName:`smsystem-phase4-redis-${id}`,mysqlVolume:`smsystem-phase4-mysql-${id}`,redisVolume:`smsystem-phase4-redis-${id}`,config:{...createLocalConfig(),serverUuid:uuid}};
 const marker={purpose:"smsystem-phase4-physical-arm",pairId:"33333333-3333-4333-8333-333333333333",targetId:id,serverUuid:uuid,arm:"baseline",dataset:"low",createdFresh:true} as const;
 doesNotThrow(()=>assertPhysicalClone(target,`${target.folder}/target.json`,marker,{id:"different",serverUuid:"different"},"main"));
 expect(()=>assertPhysicalClone(target,defaultPhase4StatePath,marker,{id:"different"},"main")).toThrow();
 expect(()=>assertPhysicalClone(target,`${target.folder}/target.json`,marker,{id},"main")).toThrow();
 expect(()=>assertPhysicalClone(target,`${target.folder}/target.json`,marker,{id:"different"},uuid)).toThrow();
 expect(()=>assertPhysicalClone(target,`${target.folder}/target.json`,{...marker,createdFresh:false} as never,{id:"different"},"main")).toThrow();
});
test("selected physical arm refuses an unmeasured winner or stale index definition",()=>{
 const candidate=candidates.find(row=>row.id==="IX-003")!;
 const evidence={sourceAndContractStable:true,afterIdentity:{sourceHashes:{},schemaContractHash:"schema",migrations:[]},selectedCandidateIds:[candidate.id],candidates:[{candidate,selected:true}]};
 expect(selectedPhysicalCandidates([candidate.id],evidence)).toEqual([candidate]);
 expect(()=>selectedPhysicalCandidates(["IX-004"],evidence)).toThrow("PHASE4_UNMEASURED_SELECTED_INDEX");
 expect(()=>selectedPhysicalCandidates([candidate.id],{...evidence,sourceAndContractStable:false})).toThrow();
 expect(()=>selectedPhysicalCandidates([candidate.id],{...evidence,candidates:[{candidate:{...candidate,columns:["part_number"]},selected:true}]})).toThrow();
});
