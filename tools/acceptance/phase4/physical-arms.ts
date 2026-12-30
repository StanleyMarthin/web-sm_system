import {createHash,randomUUID} from "node:crypto";
import {readFile,writeFile,mkdir,realpath,statfs} from "node:fs/promises";
import {resolve,relative} from "node:path";
import type {Pool,RowDataPacket} from "mysql2/promise";
import {assertLocalDatabase} from "../../schema/runner";
import {captureAcceptanceIdentity} from "../evidence";
import {assertPhase4TargetIdentity,defaultPhase4StatePath,openPhase4Target,phase4Directory,phase4TargetStatePath,preparePhase4Target,type Target} from "./environment";
import {prepareDataset} from "./prepare";
import {phase4Catalog} from "./catalog";
import {candidates,identifier,indexInventory,readArmPlan,assertReadArm} from "./indexes";
import {phase4ArmOptions,phase4Datasets,type ArmOptions,type Dataset} from "./profile";
import {queryPlans,reconcileLedger} from "./measurement";
import {assertPhase4Storage} from "./seed";

const root=resolve(import.meta.dir,"../../.."),evidenceDirectory=resolve(root,"tools/acceptance/evidence");
const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export interface CloneMarker {purpose:"smsystem-phase4-physical-arm";pairId:string;targetId:string;serverUuid:string;arm:ArmOptions["arm"];dataset:Dataset;createdFresh:true;selectedCandidateIds?:string[]}
interface SelectionEvidence {sourceAndContractStable:boolean;afterIdentity:{sourceHashes:Record<string,string>;schemaContractHash:string;migrations:unknown};selectedCandidateIds:string[];candidates:Array<{candidate:typeof candidates[number];selected:boolean}>}

export function selectedPhysicalCandidates(ids:readonly string[],evidence:SelectionEvidence){
 const options=phase4ArmOptions("selected",ids);
 if(options.selectedCandidateIds.length>8||!evidence.sourceAndContractStable||!evidence.afterIdentity)throw new Error("PHASE4_CURRENT_SELECTION_EVIDENCE_REQUIRED");
 return options.selectedCandidateIds.map(id=>{
  const candidate=candidates.find(row=>row.id===id),measured=evidence.candidates.find(row=>row.candidate.id===id);
  if(!candidate||!evidence.selectedCandidateIds.includes(id)||!measured?.selected||hash(measured.candidate)!==hash(candidate))throw new Error("PHASE4_UNMEASURED_SELECTED_INDEX");
  return candidate;
 });
}
export function assertPhysicalClone(target:Target,statePath:string,marker:CloneMarker,protectedTarget:{id:string;serverUuid?:string},mainUuid?:string){
 assertPhase4TargetIdentity(target,statePath);
 if(statePath===defaultPhase4StatePath||target.id===protectedTarget.id||target.config.serverUuid===protectedTarget.serverUuid||target.config.serverUuid===mainUuid||
  marker.purpose!=="smsystem-phase4-physical-arm"||!marker.createdFresh||marker.targetId!==target.id||marker.serverUuid!==target.config.serverUuid||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(marker.pairId)||!(marker.dataset in phase4Datasets)||!["baseline","selected"].includes(marker.arm))throw new Error("PHASE4_PHYSICAL_EXISTING_TARGET_FORBIDDEN");
}
export function physicalIndexPlan(inventory:Awaited<ReturnType<typeof indexInventory>>,selected:typeof candidates){
 const baseline=readArmPlan(inventory,phase4ArmOptions()),required=new Set(baseline.required),groups=new Map<string,RowDataPacket[]>();
 for(const row of inventory.indexes){const key=`${row.TABLE_SCHEMA}.${row.TABLE_NAME}.${row.INDEX_NAME}`;groups.set(key,[...(groups.get(key)??[]),row]);}
 const drops=[...groups].filter(([key])=>!required.has(key)).map(([key,rows])=>{
  const first=rows[0]!;if(first.INDEX_NAME==="PRIMARY"||Number(first.NON_UNIQUE)!==1||!['sms_db','sms_purchase','sms_warehouse','sms_log'].includes(first.TABLE_SCHEMA))throw new Error("PHASE4_PHYSICAL_CONSTRAINT_INDEX_FORBIDDEN");
  return{key,schema:String(first.TABLE_SCHEMA),table:String(first.TABLE_NAME),name:String(first.INDEX_NAME),sql:`ALTER TABLE ${identifier(first.TABLE_SCHEMA)}.${identifier(first.TABLE_NAME)} DROP INDEX ${identifier(first.INDEX_NAME)}`};
 });
 const creates=selected.filter(candidate=>{
  const key=`${candidate.schema}.${candidate.table}.${candidate.name}`,rows=groups.get(key);
  if(!rows||!required.has(key))return true;
  if(rows.length!==candidate.columns.length||rows.some((row,i)=>row.COLUMN_NAME!==candidate.columns[i]||row.SUB_PART!=null))throw new Error("PHASE4_PHYSICAL_INDEX_NAME_COLLISION");
  return false;
 }).map(candidate=>({id:candidate.id,key:`${candidate.schema}.${candidate.table}.${candidate.name}`,sql:`CREATE INDEX ${identifier(candidate.name)} ON ${identifier(candidate.schema)}.${identifier(candidate.table)} (${candidate.columns.map(identifier).join(",")})`}));
 return{required:[...required].sort(),drops,creates};
}
export async function dataShape(pool:Pool){
 const [tables]=await pool.query<RowDataPacket[]>("SELECT TABLE_SCHEMA,TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA IN ('sms_db','sms_purchase','sms_warehouse','sms_log','sms_client') AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_SCHEMA,TABLE_NAME");
 const counts:Record<string,string>={};
 for(const table of tables){const [rows]=await pool.query<RowDataPacket[]>(`SELECT CAST(COUNT(*) AS CHAR) n FROM ${identifier(table.TABLE_SCHEMA)}.${identifier(table.TABLE_NAME)}`);counts[`${table.TABLE_SCHEMA}.${table.TABLE_NAME}`]=String(rows[0]!.n);}
 return counts;
}
async function indexStorage(pool:Pool){
 const [page]=await pool.query<RowDataPacket[]>("SELECT @@innodb_page_size pageSize");
 const [rows]=await pool.query<RowDataPacket[]>("SELECT database_name,table_name,index_name,CAST(stat_value AS CHAR) pages FROM mysql.innodb_index_stats WHERE database_name IN ('sms_db','sms_purchase','sms_warehouse','sms_log') AND stat_name='size' ORDER BY database_name,table_name,index_name");
 const [tables]=await pool.query<RowDataPacket[]>("SELECT TABLE_SCHEMA,TABLE_NAME,CAST(DATA_LENGTH AS CHAR) DATA_LENGTH,CAST(INDEX_LENGTH AS CHAR) INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA IN ('sms_db','sms_purchase','sms_warehouse','sms_log') ORDER BY TABLE_SCHEMA,TABLE_NAME");
 const pageSize=BigInt(String(page[0]!.pageSize));
 return {pageSize:pageSize.toString(),perIndex:rows.map(row=>({...row,allocatedBytes:(BigInt(String(row.pages))*pageSize).toString()})),tables,scope:"InnoDB index size statistics/allocated pages and table allocation; not filesystem-byte precision or write-cost acceptance"};
}

export async function preparePhysicalArms(dataset:Dataset,selectionPath:string,selectedIds:string[]){
 if(process.env.SMS_LOCAL_ACCEPTANCE!=="1"||!(dataset in phase4Datasets))throw new Error("PHASE4_OPT_IN_AND_DATASET_REQUIRED");
 const normalized=resolve(selectionPath);
 if(normalized!==selectionPath||!/^phase4-index-ab-[a-zA-Z0-9T-]+\.json$/u.test(relative(evidenceDirectory,normalized))||await realpath(normalized)!==normalized)throw new Error("PHASE4_SELECTION_EVIDENCE_PATH_INVALID");
 const selection=JSON.parse(await readFile(normalized,"utf8")) as SelectionEvidence,selected=selectedPhysicalCandidates(selectedIds,selection);
 const protectedTarget=JSON.parse(await readFile(defaultPhase4StatePath,"utf8")) as Target,main=JSON.parse(await readFile(resolve(root,".dev/local/config.json"),"utf8")) as {serverUuid?:string};
 assertPhase4TargetIdentity(protectedTarget,defaultPhase4StatePath);
 const currentTarget=await openPhase4Target(defaultPhase4StatePath);
 try{
  const current=await captureAcceptanceIdentity(currentTarget.pool,currentTarget.identity.serverUuid);
  if(hash(current.sourceHashes)!==hash(selection.afterIdentity.sourceHashes)||current.schemaContractHash!==selection.afterIdentity.schemaContractHash||hash(current.migrations)!==hash(selection.afterIdentity.migrations))throw new Error("PHASE4_SELECTION_SOURCE_OR_SCHEMA_CHANGED");
 }finally{await currentTarget.redis.quit();await currentTarget.pool.end();}
 const storagePreflight=await assertPhase4Storage(dataset,2);
 const pairId=randomUUID(),targets=[] as Array<Record<string,unknown>>,startedAt=new Date().toISOString();
 await mkdir(evidenceDirectory,{recursive:true});
 const pairPath=resolve(evidenceDirectory,`phase4-physical-pair-${pairId}.json`);
 let firstShape:Record<string,string>|undefined,firstSchema:string|undefined;
 try{
  for(const arm of ["baseline","selected"] as const){
   const id=randomUUID(),statePath=phase4TargetStatePath(resolve(phase4Directory,id,"target.json"));
   const bootstrap=await preparePhase4Target(false,statePath);
   if(bootstrap.initialOperationalCounts.some((row:any)=>Number(row.movements)!==0||Number(row.requests)!==0))throw new Error("PHASE4_PHYSICAL_CLONE_NOT_FRESH");
   const prepared=await prepareDataset(dataset,statePath),services=await openPhase4Target(statePath);
   try{
    const marker:CloneMarker={purpose:"smsystem-phase4-physical-arm",pairId,targetId:id,serverUuid:services.identity.serverUuid,arm,dataset,createdFresh:true,selectedCandidateIds:arm==="selected"?selectedIds:[]};
    await writeFile(resolve(services.target.folder,"physical-arm.json"),JSON.stringify(marker,null,2)+"\n",{mode:0o600,flag:"wx"});
    assertPhysicalClone(services.target,statePath,marker,{id:protectedTarget.id,serverUuid:protectedTarget.config.serverUuid},main.serverUuid);
    const guard=await services.pool.getConnection();
    try{
     const [locked]=await guard.query<RowDataPacket[]>("SELECT GET_LOCK('sms_phase4_matrix',0) locked");
     if(Number(locked[0]?.locked)!==1)throw new Error("PHASE4_MATRIX_ALREADY_RUNNING");
     try{
      await assertLocalDatabase(services.pool,services.target.config);
      const before=await captureAcceptanceIdentity(services.pool,services.identity.serverUuid);
      if(hash(before.sourceHashes)!==hash(selection.afterIdentity.sourceHashes)||before.schemaContractHash!==selection.afterIdentity.schemaContractHash||hash(before.migrations)!==hash(selection.afterIdentity.migrations))throw new Error("PHASE4_SELECTION_SOURCE_OR_SCHEMA_CHANGED");
      const shapeBefore=await dataShape(services.pool),reconciliationBefore=await reconcileLedger(services.pool),inventory=await indexInventory(services.pool),plan=physicalIndexPlan(inventory,arm==="selected"?selected:[]),storageBefore=await indexStorage(services.pool);
      if(firstShape&&hash(firstShape)!==hash(shapeBefore)||firstSchema&&firstSchema!==before.schemaContractHash)throw new Error("PHASE4_PHYSICAL_DATASET_SHAPE_MISMATCH");
      firstShape??=shapeBefore;firstSchema??=before.schemaContractHash;
      const planPath=resolve(evidenceDirectory,`phase4-physical-plan-${id}.json`);
      await writeFile(planPath,JSON.stringify({status:"PLANNED",createdAt:new Date().toISOString(),...marker,transport:"private Unix sockets",network:"none",hostPorts:[],sourceSelection:relative(root,normalized),before,shapeBefore,reconciliationBefore,inventory,storageBefore,plan},null,2)+"\n",{flag:"wx"});
      assertPhysicalClone(services.target,statePath,marker,{id:protectedTarget.id,serverUuid:protectedTarget.config.serverUuid},main.serverUuid);
      await assertLocalDatabase(services.pool,services.target.config);
      if(hash(await indexInventory(services.pool))!==hash(inventory))throw new Error("PHASE4_PHYSICAL_INDEX_DRIFT");
      for(const drop of plan.drops)await services.pool.query(drop.sql);
      for(const create of plan.creates)await services.pool.query(create.sql);
      const options=phase4ArmOptions(arm,arm==="selected"?selectedIds:[]),readArm=await assertReadArm(services.pool,options);
      if(arm==="baseline"&&!readArm.physicalConstraintOnly||arm==="selected"&&!readArm.physicalSelectedOnly)throw new Error("PHASE4_PHYSICAL_INDEX_SET_MISMATCH");
      const shapeAfter=await dataShape(services.pool),after=await captureAcceptanceIdentity(services.pool,services.identity.serverUuid),reconciliation=await reconcileLedger(services.pool);
      if(hash(shapeAfter)!==hash(shapeBefore)||before.schemaContractHash!==after.schemaContractHash||hash(before.sourceHashes)!==hash(after.sourceHashes)||hash(before.migrations)!==hash(after.migrations))throw new Error("PHASE4_PHYSICAL_DATA_OR_SOURCE_CHANGED");
      const catalog=phase4Catalog(prepared.seed.actorId,prepared.seed.divisionId,prepared.seed.locationIds[0],prepared.scenarios),plans=await queryPlans(services.pool,catalog),storageAfter=await indexStorage(services.pool);
      const result={status:"PREPARED_PENDING_WORKLOAD_ACCEPTANCE",...marker,statePath:relative(root,statePath),sourceSelection:relative(root,normalized),planPath:relative(root,planPath),network:"none",hostPorts:[],readArm,shapeBefore,shapeAfter,dataShapeHash:hash(shapeAfter),datasetProvenance:{kind:"EQUIVALENT_FRESH_SYNTHETIC_SHAPE",dataset,parameters:phase4Datasets[dataset],sourceAndMigrationIdentity:after,limits:"Same source, schema, synthetic parameter distribution and exact table counts; random fixture IDs/password salts/timestamps differ, so this is not a byte-identical snapshot"},reconciliation,storageBefore,storageAfter,plans};
      const path=resolve(evidenceDirectory,`phase4-physical-arm-${id}.json`);await writeFile(path,JSON.stringify(result,null,2)+"\n",{flag:"wx"});targets.push({arm,targetId:id,serverUuid:services.identity.serverUuid,statePath:relative(root,statePath),evidence:relative(root,path),dataShapeHash:hash(shapeAfter),physicalIndexMode:readArm.physicalIndexMode});
     }finally{await guard.query("SELECT RELEASE_LOCK('sms_phase4_matrix')");}
    }finally{guard.release();}
   }finally{await services.redis.quit();await services.pool.end();}
  }
  const disk=await statfs(phase4Directory);
  const result={status:"PREPARED_PENDING_WORKLOAD_ACCEPTANCE",startedAt,completedAt:new Date().toISOString(),pairId,dataset,selectedCandidateIds:selectedIds,targets,sameShape:targets[0]?.dataShapeHash===targets[1]?.dataShapeHash,protectedDefaultTarget:protectedTarget.id,defaultStatePreserved:JSON.parse(await readFile(defaultPhase4StatePath,"utf8")).id===protectedTarget.id,storagePreflight,repoFilesystemFreeBytes:(BigInt(disk.bavail)*BigInt(disk.bsize)).toString(),limits:["No full benchmark, cold-cache, sustained write/storage acceptance or production capacity claim","Physical DDL was confined to newly created canonical private-state clones; existing dedicated/main tables and indexes untouched","Fresh synthetic shape equivalence does not mean a byte-identical data snapshot; retain actual dataset counts and bindings per run","Repository filesystem free space is not proof of Docker volume filesystem capacity"]};
  await writeFile(pairPath,JSON.stringify(result,null,2)+"\n",{flag:"wx"});console.log(JSON.stringify({evidence:pairPath,status:result.status,pairId,targets}));return result;
 }catch(error){await writeFile(pairPath,JSON.stringify({status:"FAILED_RETAINED_FOR_REVIEW",startedAt,failedAt:new Date().toISOString(),pairId,dataset,targets,error:error instanceof Error?error.message:"UNKNOWN_ERROR",limits:"No automatic target cleanup, default pointer rotation or evidence overwrite; inspect retained fresh clones before retry"},null,2)+"\n",{flag:"wx"});throw error;}
}
if((import.meta as ImportMeta&{main?:boolean}).main){
 if(process.argv[2]!=="--prepare")throw new Error("Use --prepare <low|medium|high> <absolute current index evidence path> <comma-separated measured winner IDs>");
 await preparePhysicalArms(process.argv[3] as Dataset,process.argv[4]??"",(process.argv[5]??"").split(","));
}
