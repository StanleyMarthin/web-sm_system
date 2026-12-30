import {expect,test} from "bun:test";
import {assertMatrixResume,fixtureId,performanceAssessment,phase4ArmOptions,phase4Datasets,phase4Profiles,phase4Timing,profileKey,phase4ReadVariant,phase4ReadVariants} from "./profile";
import {doesNotThrow} from "node:assert/strict";
import {phase4Catalog} from "./catalog";
test("full Phase4 preserves all108profiles and45hours rather than shrinking warmup/steady/cooldown",()=>{
 const profiles=phase4Profiles();expect(profiles.length).toBe(108);expect(new Set(profiles.map(profileKey)).size).toBe(108);
 expect(profiles.length*Object.values(phase4Timing).reduce((a,b)=>a+b,0)).toBe(45*3600_000);
 expect(phase4Datasets.high.movementItems).toBe(1_500_000);expect(phase4Datasets.high.balances).toBe(250_000);
});
test("deterministic fixture identity is validUUID36 distinct across kinds and index",()=>{
 expect(/^[a-f0-9]{8}-0000-4000-8000-\d{12}$/u.test(fixtureId(255,999999999999))).toBe(true);
 expect(fixtureId(4,1)).not.toBe(fixtureId(5,1));expect(()=>fixtureId(256,0)).toThrow();expect(()=>fixtureId(1,-1)).toThrow();
});
test("query catalog includes all9prioritygroups and3backgroundgroups with bound parameters",()=>{
 const queries=phase4Catalog("SM-03.004",1,910001);expect(new Set(queries.map(q=>q.group))).toEqual(new Set(Array.from({length:12},(_,i)=>`Q${String(i+1).padStart(2,"0")}`)));
 for(const query of queries){expect(query.sql.match(/\?/gu)?.length??0).toBe(query.values.length);expect(query.sql.includes("SM-03.004")).toBe(false);expect(/^(SELECT|WITH) /u.test(query.sql)).toBe(true);}
});
test("matrix resume refuses a different source/schema and provisional SLO failure remains explicit",()=>{
 doesNotThrow(()=>assertMatrixResume({targetUuid:"local",fingerprint:"same",arm:"baseline"},"local","same","baseline"));
 expect(()=>assertMatrixResume({targetUuid:"other",fingerprint:"same",arm:"baseline"},"local","same","baseline")).toThrow("PHASE4_RESUME_TARGET_MISMATCH");
 expect(()=>assertMatrixResume({targetUuid:"local",fingerprint:"old",arm:"baseline"},"local","new","baseline")).toThrow("PHASE4_RESUME_SOURCE_OR_SCHEMA_MISMATCH");
 expect(()=>assertMatrixResume({targetUuid:"local",fingerprint:"same",arm:"baseline"},"local","same","selected")).toThrow("PHASE4_RESUME_ARM_MISMATCH");
 expect(()=>assertMatrixResume({targetUuid:"local",fingerprint:"same"},"local","same","baseline")).toThrow("PHASE4_RESUME_ARM_MISMATCH");
 expect(performanceAssessment({Q03:{p95Ms:501},WRITE:{p95Ms:2}}).status).toBe("FAIL");
 expect(performanceAssessment({Q03:{p95Ms:null}}).status).toBe("FAIL");
 expect(performanceAssessment({Q03:{p95Ms:500},Q08:{p95Ms:3000}}).status).toBe("PASS");
});
test("selected arm requires explicit unique candidates and deterministic identity",()=>{
 expect(phase4ArmOptions()).toEqual({arm:"baseline",selectedCandidateIds:[]});
 expect(phase4ArmOptions("selected",["IX-030","IX-003"])).toEqual({arm:"selected",selectedCandidateIds:["IX-003","IX-030"]});
 for(const [arm,ids] of [["other",[]],["selected",[]],["baseline",["IX-003"]],["selected",["IX-003","IX-003"]],["selected",["item_name"]]] as const)expect(()=>phase4ArmOptions(arm,ids)).toThrow();
});
test("combined Q01 latency cannot hide a failing exact or availability variant",()=>{
 expect(performanceAssessment({Q01:{p95Ms:250},"Q01.exact":{p95Ms:201}}).status).toBe("FAIL");
 expect(performanceAssessment({"Q01.availability":{p95Ms:201}}).status).toBe("FAIL");
 expect(performanceAssessment({"Q01.exact":{p95Ms:200},"Q01.prefix":{p95Ms:300},"Q01.alias":{p95Ms:300}}).status).toBe("PASS");
 expect(new Set(Array.from({length:18},(_,n)=>phase4ReadVariant("Q01",n)))).toEqual(new Set(phase4ReadVariants.Q01));
 expect(new Set(Array.from({length:9},(_,n)=>phase4ReadVariant("Q09",n)))).toEqual(new Set(phase4ReadVariants.Q09));
 expect(phase4ReadVariant("Q03",5)).toBe("Q03");
});
test("part-number A/B query and positive prefix bindings match actual fixture formatting",()=>{
 const queries=phase4Catalog("SM-03.004",1,910001),part=queries.find(q=>q.id==="Q01.partNumber")!;
 expect(part.sql).toContain("WHERE part_number=?");expect(part.values).toEqual(["PH4-PN-00000002"]);
 const prefix=String(queries.find(q=>q.id==="Q01.prefix")!.values[0]).slice(0,-1),alias=String(queries.find(q=>q.id==="Q01.alias")!.values[0]).slice(0,-1);
 expect(`Phase4 part ${String(1).padStart(8,"0")}`.startsWith(prefix)).toBe(true);
 expect(`PH4 alias ${String(1).padStart(8,"0")}`.startsWith(alias)).toBe(true);
});
test("load profiles and index A/B share actual receipt, rework and material fixture bindings",()=>{
 const queries=phase4Catalog("SM-03.004",1,910001,{carId:"actual-wov-unit",vendorId:"actual-receiving-vendor",materialCarId:"actual-usage-unit",countOpnameId:"actual-count",replayOperationKey:"actual-operation",missingCountId:"missing-count",missingOperationKey:"missing-operation"});
 expect(queries.find(row=>row.id==="Q06.receipts")!.values[0]).toBe("actual-receiving-vendor");
 expect(queries.find(row=>row.id==="Q07.execution")!.values[0]).toBe("actual-wov-unit");
 expect(queries.find(row=>row.id==="Q08.usage")!.values[0]).toBe("actual-usage-unit");
 expect(queries.find(row=>row.id==="Q02.origin")!.values[0]).toBe(fixtureId(1,1));
 expect(queries.find(row=>row.id==="Q09.count")!.values[0]).toBe("actual-count");
 expect(queries.find(row=>row.id==="Q09.countMissing")!.values[0]).toBe("missing-count");
 expect(queries.find(row=>row.id==="Q12.replay")!.values[0]).toBe("actual-operation");
 expect(queries.find(row=>row.id==="Q12.replayMissing")!.values[0]).toBe("missing-operation");
 expect(()=>phase4Catalog("SM-03.004",1,910001,{} as Parameters<typeof phase4Catalog>[3])).toThrow("PHASE4_POSITIVE_CONTROL_REFERENCES_REQUIRED");
});
