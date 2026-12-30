export const phase4Datasets={
 low:{items:10_000,balances:20_000,physicalItems:10_000,movementItems:135_000,movementLines:3,requestHeaders:12_000,requestLines:3,prItems:12_000,prLines:4},
 medium:{items:20_000,balances:80_000,physicalItems:50_000,movementItems:360_000,movementLines:4,requestHeaders:30_000,requestLines:5,prItems:45_000,prLines:5},
 high:{items:50_000,balances:250_000,physicalItems:150_000,movementItems:1_500_000,movementLines:5,requestHeaders:60_000,requestLines:8,prItems:240_000,prLines:8},
} as const;
export type Dataset=keyof typeof phase4Datasets;
export type BenchmarkArm="baseline"|"selected";
export interface ArmOptions {arm:BenchmarkArm;selectedCandidateIds:string[]}
export function phase4ArmOptions(arm:string="baseline",selectedCandidateIds:readonly string[]=[]):ArmOptions{
 if(arm!=="baseline"&&arm!=="selected")throw new Error("PHASE4_ARM_INVALID");
 if(selectedCandidateIds.some(id=>!/^IX-\d{3}$/u.test(id))||new Set(selectedCandidateIds).size!==selectedCandidateIds.length)throw new Error("PHASE4_CANDIDATES_INVALID");
 if(arm==="baseline"&&selectedCandidateIds.length||arm==="selected"&&!selectedCandidateIds.length)throw new Error("PHASE4_ARM_CANDIDATES_REQUIRED");
 return {arm,selectedCandidateIds:[...selectedCandidateIds].sort()};
}
export interface Profile {dataset:Dataset;users:25|50|100;readPercent:80|90|60|50;repeat:number}
export const phase4Timing={warmupMs:300_000,steadyMs:900_000,cooldownMs:300_000};
export const phase4ReadVariants={Q01:["Q01.exact","Q01.partNumber","Q01.prefix","Q01.alias","Q01.availability","Q01.missing"],Q09:["Q09.positions","Q09.replenishment","Q09.count"]} as const;
export function phase4ReadVariant(group:string,iteration:number){return group==="Q01"?phase4ReadVariants.Q01[iteration%phase4ReadVariants.Q01.length]!:group==="Q09"?phase4ReadVariants.Q09[iteration%phase4ReadVariants.Q09.length]!:group;}
export function phase4Profiles(datasets:Dataset[]=Object.keys(phase4Datasets) as Dataset[]):Profile[]{
 return datasets.flatMap(dataset=>[1,2,3].flatMap(repeat=>([80,90,60,50] as const).flatMap(readPercent=>([25,50,100] as const).map(users=>({dataset,repeat,readPercent,users})))));
}
export function profileKey(profile:Profile){return `${profile.dataset}-${profile.repeat}-${profile.readPercent}-${profile.users}`;}
export function assertMatrixResume(state:{targetUuid:string;fingerprint?:string;arm?:BenchmarkArm},targetUuid:string,fingerprint:string,arm:BenchmarkArm){
 if(state.targetUuid!==targetUuid)throw new Error("PHASE4_RESUME_TARGET_MISMATCH");
 if(state.arm!==arm)throw new Error("PHASE4_RESUME_ARM_MISMATCH");
 if(state.fingerprint!==fingerprint)throw new Error("PHASE4_RESUME_SOURCE_OR_SCHEMA_MISMATCH");
}
export function performanceAssessment(latencies:Record<string,{p95Ms:number|null}>){
 const results=Object.entries(latencies).map(([group,sample])=>{
  const limitMs=["Q01.exact","Q01.partNumber","Q01.availability","Q01.missing"].includes(group)?200:["Q01","Q01.prefix","Q01.alias","Q02"].includes(group)?300:group==="Q08"?3000:500;
  return {group,limitMs,p95Ms:sample.p95Ms,met:sample.p95Ms!==null&&sample.p95Ms<=limitMs};
 });
 return {status:results.length>0&&results.every(row=>row.met)?"PASS":"FAIL",results,policy:"Provisional Phase4 targets; Q01 exact/part-number/availability/missing200ms, prefix/alias300ms; group and variant samples are reported separately. Not Management SLA acceptance."};
}
export function fixtureId(kind:number,index:number){
 if(!Number.isSafeInteger(kind)||kind<0||kind>255||!Number.isSafeInteger(index)||index<0||index>999999999999)throw new Error("PHASE4_FIXTURE_ID_INVALID");
 return `f4${kind.toString(16).padStart(2,"0")}0000-0000-4000-8000-${String(index).padStart(12,"0")}`;
}
export const fixtureDate=(index:number)=>new Date(Date.UTC(2026,0,1)+(index%300)*86_400_000+(index%86_400)*1000).toISOString().slice(0,23).replace("T"," ");
