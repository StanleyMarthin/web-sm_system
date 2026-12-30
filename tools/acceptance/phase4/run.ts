import {mkdir,readFile,readdir,rename,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {gzipSync,gunzipSync} from "node:zlib";
import {openPhase4Target,phase4ContainerMetrics,assertNoColdProbe} from "./environment";
import {prepareDataset,readPreparedDataset,assertPreparedDataset} from "./prepare";
import {assertMatrixResume,performanceAssessment,phase4Profiles,profileKey,phase4Timing,phase4ArmOptions,phase4ReadVariant,phase4ReadVariants,type ArmOptions,type Dataset,type Profile} from "./profile";
import {phase4Catalog} from "./catalog";
import {measuredPool,queryPlans,reconcileLedger,serverMetrics,phaseMetricDeltas,summary} from "./measurement";
import {startPhase4Http} from "./http";
import {compareCandidates,configureReadArm,assertReadArm,indexInventory,readIndexFingerprint} from "./indexes";
import {captureAcceptanceIdentity} from "../evidence";
import {measureLoad} from "../load";
import {deliverOutboxBatch} from "../../../apps/api/src/services/transactions/outbox.service";
import {expireReservationBatch} from "../../../apps/api/src/services/inventory/reservation-expiry.service";

const evidenceFolder=resolve(import.meta.dir,"../evidence");
const sleep=(ms:number)=>new Promise<void>(fulfill=>setTimeout(fulfill,ms));
const errorCode=(error:unknown)=>error instanceof Error?/^[A-Z][A-Z0-9_:-]{1,150}/u.exec(error.message)?.[0]??error.name:"UNEXPECTED_ERROR";
export async function writeEvidence(path:string,data:unknown){await mkdir(evidenceFolder,{recursive:true});const json=JSON.stringify(data,null,2)+"\n";await writeFile(path,path.endsWith(".gz")?gzipSync(json):json);}
export async function readEvidence(path:string):Promise<Record<string,unknown>>{const bytes=await readFile(path);return JSON.parse((path.endsWith(".gz")?gunzipSync(bytes):bytes).toString("utf8"));}
async function harnessHashes(){return Object.fromEntries(await Promise.all((await readdir(import.meta.dir)).filter(name=>name.endsWith(".ts")).map(async name=>[name,createHash("sha256").update(await readFile(resolve(import.meta.dir,name))).digest("hex")])));}
async function matrixFingerprint(pool:Parameters<typeof captureAcceptanceIdentity>[0],uuid:string,options:ArmOptions){
 const identity=await captureAcceptanceIdentity(pool,uuid);
 const indexes=await indexInventory(pool);
 return createHash("sha256").update(JSON.stringify({source:identity.sourceHashes,migrations:identity.migrations,schema:identity.schemaContractHash,harness:await harnessHashes(),...options,indexFingerprint:readIndexFingerprint(indexes.indexes)})).digest("hex");
}
export async function runPhase4Profile(profile:Profile,smoke=false,options:ArmOptions=phase4ArmOptions()){
 if(process.env.SMS_LOCAL_ACCEPTANCE!=="1")throw new Error("PHASE4_OPT_IN_REQUIRED");
 options=phase4ArmOptions(options.arm,options.selectedCandidateIds);
 const s=await openPhase4Target(),began=new Date().toISOString(),key=profileKey(profile),path=resolve(evidenceFolder,`phase4-profile-${options.arm}-${key}-${began.replace(/[:.]/gu,"-")}.json.gz`);
 const measured=measuredPool(s.pool),prepared=await readPreparedDataset(s.target.folder,profile.dataset);
 const currentHashes=await harnessHashes();
 let http:Awaited<ReturnType<typeof startPhase4Http>>|undefined,stopBackground=false;
 try{
  await assertNoColdProbe(s.target);
  const indexArm=await assertReadArm(s.pool,options);
  const before=await captureAcceptanceIdentity(s.pool,s.identity.serverUuid);
  assertPreparedDataset(prepared,profile.dataset,before);
  const catalog=phase4Catalog(prepared.seed.actorId,prepared.seed.divisionId,prepared.seed.locationIds[0],prepared.scenarios);
  const plans=await queryPlans(s.pool,catalog),reconciliationBefore=await reconcileLedger(s.pool);
  http=await startPhase4Http(s,measured.pool,profile.dataset,profile.users);
  for(const endpoint of http.endpoints)await http.request(endpoint.path(0));
  const backgroundResults:{delivered:number;failed:number;expired:number;expiryReads:number;replayReads:number;errors:Record<string,number>}={delivered:0,failed:0,expired:0,expiryReads:0,replayReads:0,errors:{}};
  const background=async()=>{while(!stopBackground){try{
   const expired=await expireReservationBatch(measured.pool,http!.env);backgroundResults.expired+=expired.expired;
   const delivered=await deliverOutboxBatch(measured.pool,http!.env,s.redis as never,25);backgroundResults.delivered+=delivered.delivered;backgroundResults.failed+=delivered.failed;
   for(const id of ["Q10.expiry","Q12.replay","Q12.replayMissing"]){const query=catalog.find(row=>row.id===id)!;await measured.pool.query(query.sql,query.values);if(id==="Q10.expiry")backgroundResults.expiryReads++;else backgroundResults.replayReads++;}
  }catch(error){const code=errorCode(error);backgroundResults.errors[code]=(backgroundResults.errors[code]??0)+1;}await sleep(1000);}};
  const backgroundPromise=background();
  const timings=smoke?{warmupMs:1000,steadyMs:5000,cooldownMs:1000}:phase4Timing;
  const phases:Record<string,unknown>={},perEndpoint=new Map<string,number[]>(),perVariant=new Map<string,number[]>(),failuresByEndpoint:Record<string,number>={};
  const execute=async(worker:number,iteration:number)=>{
   const read=(worker*17+iteration*37)%100<profile.readPercent,endpoint=http!.endpoints[(worker+iteration)%http!.endpoints.length]!,group=read?endpoint.group:"WRITE",variant=read?phase4ReadVariant(group,iteration):"WRITE",began=performance.now();
   try{if(read)await http!.request(endpoint.path(iteration),undefined,worker);else await http!.write(worker,iteration,profile.readPercent===60);}
   catch(error){failuresByEndpoint[group]=(failuresByEndpoint[group]??0)+1;throw error;}
   finally{const elapsed=performance.now()-began,samples=perEndpoint.get(group)??[],variantSamples=perVariant.get(variant)??[];samples.push(elapsed);perEndpoint.set(group,samples);variantSamples.push(elapsed);perVariant.set(variant,variantSamples);}
  };
  const snapshots:Array<Awaited<ReturnType<typeof serverMetrics>>&{containers:Record<string,string>[]}>=[];
  const sampler=async()=>{while(!stopBackground){snapshots.push({...await serverMetrics(s.pool,s.redis),containers:await phase4ContainerMetrics(s.target)});await sleep(30_000);}};
  const sampling=sampler();
  await writeEvidence(path,{status:"RUNNING",profile,...options,indexArm,smoke,startedAt:began,targetUuid:s.identity.serverUuid,fixture:prepared.seed,before,harnessHashes:currentHashes,timings,plans,reconciliationBefore});
  for(const[phase,duration]of [["warmup",timings.warmupMs],["steady",timings.steadyMs],["cooldown",timings.cooldownMs]] as const){
   const metricsBefore=await serverMetrics(s.pool,s.redis);
   const backgroundBefore=structuredClone(backgroundResults);
   measured.clear();perEndpoint.clear();perVariant.clear();for(const k of Object.keys(failuresByEndpoint))delete failuresByEndpoint[k];
   const sample=await measureLoad(profile.users,duration,execute,async(worker,iteration)=>sleep(1000+(worker*17+iteration*37)%2001));
   const sql=measured.snapshot(),metricsAfter=await serverMetrics(s.pool,s.redis);
   phases[phase]={...sample,endpointLatency:Object.fromEntries([...perEndpoint].map(([group,latencies])=>[group,summary(latencies)])),variantLatency:Object.fromEntries([...perVariant].map(([variant,latencies])=>[variant,summary(latencies)])),failuresByEndpoint:{...failuresByEndpoint},backgroundCounters:{before:backgroundBefore,after:structuredClone(backgroundResults),scope:"Cumulative counter boundaries per phase; warmup expiry/delivery must not be counted as steady-state throughput"},sql,metricDeltas:{from:metricsBefore.at,to:metricsAfter.at,...phaseMetricDeltas(metricsBefore,metricsAfter)}};
   await writeEvidence(path,{status:"RUNNING",profile,...options,indexArm,smoke,startedAt:began,targetUuid:s.identity.serverUuid,fixture:prepared.seed,before,harnessHashes:currentHashes,timings,plans,reconciliationBefore,phases,background:backgroundResults,snapshots});
   console.log(JSON.stringify({event:"phase4.phase.complete",profile:key,phase,evidence:path,requests:sample.requests,failures:sample.failures}));
  }
  stopBackground=true;await backgroundPromise;await sampling;
  const reconciliation=await reconcileLedger(s.pool),after=await captureAcceptanceIdentity(s.pool,s.identity.serverUuid),afterHashes=await harnessHashes(),metricsAfter=await serverMetrics(s.pool,s.redis);
  const indexArmAfter=await assertReadArm(s.pool,options);
  const stable=JSON.stringify(before.sourceHashes)===JSON.stringify(after.sourceHashes)&&before.schemaHash===after.schemaHash&&JSON.stringify(currentHashes)===JSON.stringify(afterHashes)&&indexArm.indexFingerprint===indexArmAfter.indexFingerprint;
  const failures=Object.values(phases).reduce((sum:number,phase:any)=>sum+phase.failures,0);
  const coverage=new Set(Object.keys((phases.steady as {endpointLatency:Record<string,unknown>}).endpointLatency));
  const queryGroupsCovered=Array.from({length:9},(_,i)=>`Q${String(i+1).padStart(2,"0")}`).every(group=>coverage.has(group));
  const steady=phases.steady as {endpointLatency:Record<string,{p95Ms:number|null}>;variantLatency:Record<string,{p95Ms:number|null}>};
  const queryVariantsCovered=Object.values(phase4ReadVariants).flat().every(variant=>variant in steady.variantLatency);
  const performanceTargets=performanceAssessment({...steady.endpointLatency,...steady.variantLatency});
  const backgroundHealthy=backgroundResults.failed===0&&Object.keys(backgroundResults.errors).length===0;
  const result={status:stable&&failures===0&&queryGroupsCovered&&(smoke||queryVariantsCovered)&&backgroundHealthy?"PASS":"FAIL",performanceTargets,profile,...options,indexArm,smoke,fullDuration:!smoke,startedAt:began,completedAt:new Date().toISOString(),targetUuid:s.identity.serverUuid,fixture:prepared.seed,before,after,harnessHashes:currentHashes,sourceAndSchemaStable:stable,timings,plans,phases,snapshots,metricsAfter,background:backgroundResults,reconciliationBefore,reconciliation,failures,queryGroupsCovered,queryVariantsCovered,limits:["PASS status means valid execution and reconciliation; performanceTargets is a separate provisional SLO verdict. Smoke is never full acceptance.","Native/browser rendering and ownerUAT excluded; actual production HTTP route handlers, signed device-bound session, SQL and Redis are exercised.","One shared8connectionpool; concurrentusers are clients not connections.","60:40 writes are actual partial Goods Receipts; other mixes use canonical2-leg transfers. Both include5percentbusinessretry. QC/handover/returns/rework are actual syntheticpreconditions, not equivalentmutationload.",indexArm.physicalIndexMode==="OPTIMIZER_ONLY"?"Optimizer-only arm retains physical invisible indexes; physical write/storage overhead still needs matched constraint-only and selected-index baselines.":"Physical index set verified; matching dataset provenance and measured write/storage deltas remain required for A/B cost acceptance.","SQL client latency includes driver queue; server digest timers are totals in picoseconds, never invented server p95.","Warm/cold cache/index A/B documented separately; no production capacity/SLAclaim."]};
  await writeEvidence(path,result);console.log(JSON.stringify({event:"phase4.profile.complete",profile:key,status:result.status,evidence:path,stable,failures,queryGroupsCovered}));
  if(result.status!=="PASS")throw new Error("PHASE4_PROFILE_GATE_FAILED");return result;
 }catch(error){let previous={};try{previous=await readEvidence(path);}catch{}await writeEvidence(path,{...previous,status:"FAIL",profile,...options,smoke,completedAt:new Date().toISOString(),error:errorCode(error)});console.error(JSON.stringify({event:"phase4.profile.failed",profile:key,evidence:path,error:errorCode(error)}));throw error;}
 finally{stopBackground=true;await http?.close();await s.redis.quit();await s.pool.end();}
}
export async function runPhase4Matrix(newRun=false,options:ArmOptions=phase4ArmOptions()){
 if(process.env.SMS_LOCAL_ACCEPTANCE!=="1")throw new Error("PHASE4_OPT_IN_REQUIRED");
 options=phase4ArmOptions(options.arm,options.selectedCandidateIds);
 const services=await openPhase4Target(),statePath=resolve(services.target.folder,`matrix-${options.arm}.json`),uuid=services.identity.serverUuid;
 const guard=await services.pool.getConnection();
 const [lock]=await guard.query<any[]>("SELECT GET_LOCK('sms_phase4_matrix',0) locked");
 if(Number(lock[0]?.locked)!==1){guard.release();await services.redis.quit();await services.pool.end();throw new Error("PHASE4_MATRIX_ALREADY_RUNNING");}
 try{
 await assertNoColdProbe(services.target);
 let completed:string[]=[];
 let priorState:{targetUuid:string;fingerprint?:string;arm?:ArmOptions["arm"];completed:string[]}|undefined;
 try{priorState=JSON.parse(await readFile(statePath,"utf8"));}catch(error){
  if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;
  if(!newRun){try{await readFile(resolve(services.target.folder,"matrix.json"),"utf8");throw new Error("PHASE4_LEGACY_MATRIX_REQUIRES_EXPLICIT_NEW_RUN");}catch(legacyError){if((legacyError as NodeJS.ErrnoException).code!=="ENOENT")throw legacyError;}}
 }
 if(priorState?.targetUuid!==undefined&&priorState.targetUuid!==uuid)throw new Error("PHASE4_RESUME_TARGET_MISMATCH");
 if(priorState&&!newRun){
  await assertReadArm(services.pool,options);
  assertMatrixResume(priorState,uuid,await matrixFingerprint(services.pool,uuid,options),options.arm);
  completed=priorState.completed;
 }else await configureReadArm(services.pool,options);
 const fingerprint=await matrixFingerprint(services.pool,uuid,options);
 if(priorState&&newRun)await rename(statePath,resolve(services.target.folder,`matrix-${options.arm}-retained-${Date.now()}.json`));
 await writeFile(statePath,JSON.stringify({status:"RUNNING",targetUuid:uuid,fingerprint,...options,completed,total:108,startedAt:new Date().toISOString(),minimumMatrixHours:45},null,2)+"\n",{mode:0o600});
 for(const dataset of ["low","medium","high"] as Dataset[]){
  const profiles=phase4Profiles([dataset]);
  if(profiles.every(profile=>completed.includes(profileKey(profile))))continue;
  await prepareDataset(dataset);
  const s=await openPhase4Target();
  try{
   const indexArm=await configureReadArm(s.pool,options);
   await writeEvidence(resolve(evidenceFolder,`phase4-${options.arm}-${dataset}-${new Date().toISOString().replace(/[:.]/gu,"-")}.json`),{dataset,targetUuid:uuid,...options,...indexArm});
  }finally{await s.redis.quit();await s.pool.end();}
  for(const profile of profiles){
   const key=profileKey(profile);if(completed.includes(key))continue;
   await guard.query("SELECT 1");
   const current=await openPhase4Target();
   try{await assertReadArm(current.pool,options);assertMatrixResume({targetUuid:uuid,fingerprint,arm:options.arm},current.identity.serverUuid,await matrixFingerprint(current.pool,uuid,options),options.arm);}
   finally{await current.redis.quit();await current.pool.end();}
   await new Promise<void>((fulfill,reject)=>{const child=spawn(process.execPath,["--no-env-file",resolve(import.meta.dir,"run.ts"),"--profile",JSON.stringify(profile),"--arm",options.arm,...(options.selectedCandidateIds.length?["--candidates",options.selectedCandidateIds.join(",")]:[])],{env:process.env,stdio:"inherit"});child.once("error",reject);child.once("close",code=>code===0?fulfill():reject(new Error(`PHASE4_CHILD_FAILED:${key}:${code}`)));});
   completed.push(key);await writeFile(statePath,JSON.stringify({status:completed.length===108?"EXECUTED_PENDING_PERFORMANCE_REVIEW":"RUNNING",targetUuid:uuid,fingerprint,...options,completed,total:108,completedAt:new Date().toISOString(),minimumMatrixHours:45},null,2)+"\n",{mode:0o600});
  }
 }
 }finally{await guard.query("SELECT RELEASE_LOCK('sms_phase4_matrix')");guard.release();await services.redis.quit();await services.pool.end();}
}
if((import.meta as ImportMeta&{main?:boolean}).main){
 const armAt=process.argv.indexOf("--arm"),candidatesAt=process.argv.indexOf("--candidates");
 const options=phase4ArmOptions(armAt<0?"baseline":process.argv[armAt+1]??"",candidatesAt<0?[]:(process.argv[candidatesAt+1]??"").split(","));
 if(process.argv[2]==="--full")await runPhase4Matrix(process.argv.includes("--new-run"),options);
 else if(process.argv[2]==="--smoke")await runPhase4Profile({dataset:"low",users:25,readPercent:80,repeat:1},true,options);
 else if(process.argv[2]==="--profile")await runPhase4Profile(JSON.parse(process.argv[3]!) as Profile,process.argv.includes("--smoke"),options);
 else if(process.argv[2]==="--indexes"){
  const s=await openPhase4Target();try{await assertNoColdProbe(s.target);const prepared=await readPreparedDataset(s.target.folder,"low"),catalog=phase4Catalog(prepared.seed.actorId,prepared.seed.divisionId,prepared.seed.locationIds[0],prepared.scenarios),beforeIdentity=await captureAcceptanceIdentity(s.pool,s.identity.serverUuid);assertPreparedDataset(prepared,"low",beforeIdentity);const result=await compareCandidates(s.pool,catalog),afterIdentity=await captureAcceptanceIdentity(s.pool,s.identity.serverUuid);const sourceAndContractStable=JSON.stringify(beforeIdentity.sourceHashes)===JSON.stringify(afterIdentity.sourceHashes)&&beforeIdentity.schemaContractHash===afterIdentity.schemaContractHash&&JSON.stringify(beforeIdentity.migrations)===JSON.stringify(afterIdentity.migrations);if(!sourceAndContractStable)throw new Error("PHASE4_INDEX_SOURCE_OR_SCHEMA_CHANGED");const path=resolve(evidenceFolder,`phase4-index-ab-${new Date().toISOString().replace(/[:.]/gu,"-")}.json`);await writeEvidence(path,{createdAt:new Date().toISOString(),targetUuid:s.identity.serverUuid,sourceAndContractStable,beforeIdentity,afterIdentity,...result});console.log(JSON.stringify({evidence:path}));}finally{await s.redis.quit();await s.pool.end();}
 }else throw new Error("Use --full [--new-run] [--arm baseline|selected --candidates IX-003,...], --smoke, --profile <JSON>, or --indexes.");
}
