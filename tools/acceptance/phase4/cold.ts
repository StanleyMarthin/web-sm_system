import {createHash} from "node:crypto";
import {readFile,writeFile,rm} from "node:fs/promises";
import {resolve} from "node:path";
import type {Pool,PoolConnection,RowDataPacket} from "mysql2/promise";
import {captureAcceptanceIdentity} from "../evidence";
import {openPhase4Target,phase4TargetStatePath,defaultPhase4StatePath,assertNoColdProbe,restartPhase4MySql,type Target} from "./environment";
import {assertPhysicalClone,dataShape,type CloneMarker} from "./physical-arms";
import {phase4ArmOptions,phase4Datasets,type Dataset} from "./profile";
import {assertReadArm} from "./indexes";
import {phase4Catalog,type CatalogQuery} from "./catalog";
import {readPreparedDataset,assertPreparedDataset} from "./prepare";
import {queryPlans,reconcileLedger} from "./measurement";
import {writeEvidence} from "./run";

const root=resolve(import.meta.dir,"../../.."),hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function coldQueries(catalog:CatalogQuery[],ids:string[]){
 if(new Set(ids).size!==ids.length||ids.some(id=>!catalog.some(query=>query.id===id)))throw new Error("PHASE4_COLD_QUERY_INVALID");
 return ids.length?ids.map(id=>catalog.find(query=>query.id===id)!):catalog;
}
export function assertColdSettings(settings:Record<string,unknown>){if(Number(settings.bufferPoolLoadAtStartup)!==0||Number(settings.bufferPoolDumpAtShutdown)!==0)throw new Error("PHASE4_COLD_BUFFER_POOL_RELOAD_ENABLED");}
export async function claimColdProbe(connection:PoolConnection,path:string,contents:string){
 const [rows]=await connection.query<RowDataPacket[]>("SELECT GET_LOCK('sms_phase4_matrix',0) locked");
 if(Number(rows[0]?.locked)!==1)throw new Error("PHASE4_MATRIX_ALREADY_RUNNING");
 try{await writeFile(path,contents,{mode:0o600,flag:"wx"});}
 catch(error){await connection.query("SELECT RELEASE_LOCK('sms_phase4_matrix')");throw error;}
}
async function cacheState(pool:Pool){
 const [settings]=await pool.query<RowDataPacket[]>("SELECT @@innodb_buffer_pool_load_at_startup bufferPoolLoadAtStartup,@@innodb_buffer_pool_dump_at_shutdown bufferPoolDumpAtShutdown,@@innodb_buffer_pool_size bufferPoolBytes");
 const [rows]=await pool.query<RowDataPacket[]>("SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Innodb_buffer_pool_pages_data','Innodb_buffer_pool_reads','Innodb_buffer_pool_read_requests')");
 return{settings:settings[0]!,counters:Object.fromEntries(rows.map(row=>[String(row.Variable_name),String(row.Value)]))};
}
export async function runColdProbe(dataset:Dataset,queryIds:string[]=[]){
 if(process.env.SMS_LOCAL_ACCEPTANCE!=="1"||!(dataset in phase4Datasets))throw new Error("PHASE4_OPT_IN_AND_DATASET_REQUIRED");
 const statePath=phase4TargetStatePath();if(statePath===defaultPhase4StatePath)throw new Error("PHASE4_PHYSICAL_EXISTING_TARGET_FORBIDDEN");
 const protectedTarget=JSON.parse(await readFile(defaultPhase4StatePath,"utf8")) as Target,main=JSON.parse(await readFile(resolve(root,".dev/local/config.json"),"utf8")) as {serverUuid:string};
 const s=await openPhase4Target(statePath),marker=JSON.parse(await readFile(resolve(s.target.folder,"physical-arm.json"),"utf8")) as CloneMarker;
 const startedAt=new Date().toISOString(),evidencePath=resolve(root,`tools/acceptance/evidence/phase4-cold-${marker.arm}-${dataset}-${startedAt.replace(/[:.]/gu,"-")}.json.gz`);
 const leasePath=resolve(s.target.folder,"cold-probe.lock"),lease=JSON.stringify({purpose:"smsystem-phase4-cold-probe",targetUuid:s.identity.serverUuid,pid:process.pid,startedAt});
 let leaseCreated=false,initialClosed=false;
 const probes:Array<Record<string,unknown>>=[];
 let before:Awaited<ReturnType<typeof captureAcceptanceIdentity>>|undefined;
 try{
  assertPhysicalClone(s.target,statePath,marker,{id:protectedTarget.id,serverUuid:protectedTarget.config.serverUuid},main.serverUuid);
  await assertNoColdProbe(s.target);
  const options=phase4ArmOptions(marker.arm,marker.selectedCandidateIds??[]),readArm=await assertReadArm(s.pool,options);
  if(marker.arm==="baseline"&&!readArm.physicalConstraintOnly||marker.arm==="selected"&&!readArm.physicalSelectedOnly)throw new Error("PHASE4_PHYSICAL_INDEX_SET_MISMATCH");
  before=await captureAcceptanceIdentity(s.pool,s.identity.serverUuid);
  const prepared=await readPreparedDataset(s.target.folder,dataset);assertPreparedDataset(prepared,dataset,before);
  const queries=coldQueries(phase4Catalog(prepared.seed.actorId,prepared.seed.divisionId,prepared.seed.locationIds[0],prepared.scenarios),queryIds);
  const initialCache=await cacheState(s.pool);assertColdSettings(initialCache.settings);
  const shapeBefore=await dataShape(s.pool),reconciliationBefore=await reconcileLedger(s.pool),guard=await s.pool.getConnection();
  try{await claimColdProbe(guard,leasePath,lease);leaseCreated=true;}finally{guard.release();}
  await s.redis.quit();await s.pool.end();initialClosed=true;
  for(const query of queries){
   const restart=await restartPhase4MySql(s.target);
   let current:Awaited<ReturnType<typeof openPhase4Target>>|undefined;
   for(let n=0;n<90;n++){try{current=await openPhase4Target(statePath);break;}catch(error){if(n===89)throw error;await new Promise(done=>setTimeout(done,1000));}}
   if(!current)throw new Error("PHASE4_COLD_RESTART_TIMEOUT");
   try{
    if(current.identity.serverUuid!==before.serverUuid)throw new Error("PHASE4_COLD_TARGET_CHANGED");
    const coldBefore=await cacheState(current.pool);assertColdSettings(coldBefore.settings);
    const cold=await queryPlans(current.pool,[query]),coldAfter=await cacheState(current.pool);
    const warm=await queryPlans(current.pool,[query]),warmAfter=await cacheState(current.pool);
    probes.push({query:query.id,restart,coldBefore,cold,coldAfter,warm,warmAfter});
    await writeEvidence(evidencePath,{status:"RUNNING",startedAt,dataset,targetUuid:before.serverUuid,...options,probes});
    console.log(JSON.stringify({event:"phase4.cold.query.complete",query:query.id,evidence:evidencePath}));
   }finally{await current.redis.quit();await current.pool.end();}
  }
  const afterServices=await openPhase4Target(statePath);
  try{
   const after=await captureAcceptanceIdentity(afterServices.pool,afterServices.identity.serverUuid),indexArmAfter=await assertReadArm(afterServices.pool,options),shapeAfter=await dataShape(afterServices.pool),reconciliation=await reconcileLedger(afterServices.pool);
   const stable=hash(before.sourceHashes)===hash(after.sourceHashes)&&before.schemaHash===after.schemaHash&&hash(before.migrations)===hash(after.migrations)&&readArm.indexFingerprint===indexArmAfter.indexFingerprint&&hash(shapeBefore)===hash(shapeAfter);
   if(!stable)throw new Error("PHASE4_COLD_SOURCE_SCHEMA_OR_DATA_CHANGED");
   const result={status:"PASS",startedAt,completedAt:new Date().toISOString(),dataset,targetUuid:before.serverUuid,...options,before,after,indexArm:readArm,indexArmAfter,shapeBefore,shapeAfter,reconciliationBefore,reconciliation,initialCache,probes,sourceSchemaIndexesAndDataStable:stable,limits:["InnoDB buffer pool cold after verified target-container restart; system metadata/bootstrap pages may already be resident","OS page cache was not flushed; this is not disk-cold evidence","First SELECT and same-binding warm SELECT are single samples with plans, not latency percentiles or a full workload benchmark","Only the guarded fresh physical clone was restarted; no default/main/Redis/browser/profile change","No full108-profile performance acceptance or ownerUAT claim"]};
   await writeEvidence(evidencePath,result);console.log(JSON.stringify({evidence:evidencePath,status:result.status,queries:probes.length}));return result;
  }finally{await afterServices.redis.quit();await afterServices.pool.end();}
 }catch(error){await writeEvidence(evidencePath,{status:"FAIL",startedAt,completedAt:new Date().toISOString(),dataset,targetUuid:s.identity.serverUuid,before,probes,error:error instanceof Error?error.message:"UNKNOWN_ERROR"});throw error;}
 finally{
  if(!initialClosed){await s.redis.quit();await s.pool.end();}
  if(leaseCreated&&await readFile(leasePath,"utf8")===lease)await rm(leasePath);
 }
}
if((import.meta as ImportMeta&{main?:boolean}).main){
 if(process.argv[2]!=="--probe")throw new Error("Use SMS_PHASE4_TARGET_STATE=<fresh-clone-state> cold.ts --probe <low|medium|high> [query IDs separated by comma]");
 await runColdProbe(process.argv[3] as Dataset,process.argv[4]?process.argv[4].split(","):[]);
}
