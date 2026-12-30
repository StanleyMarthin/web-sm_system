import {readFile,writeFile,mkdir} from "node:fs/promises";
import {resolve} from "node:path";
import {openPhase4Target} from "./environment";
import {seedPhase4,type SeedResult} from "./seed";
import {seedPhase4Scenarios,seedPhase4ControlReferences,verifyPhase4ControlReferences} from "./scenarios";
import {phase4Datasets,type Dataset} from "./profile";
import {localRuntimeEnv} from "../../local/config";
import {readLocalSchemaMigrations,runLocalSchemaMigrations} from "../../schema/runner";
import {captureAcceptanceIdentity} from "../evidence";

export async function prepareDataset(dataset:Dataset,stateOverride?:string){
 if(process.env.SMS_LOCAL_ACCEPTANCE!=="1"||!(dataset in phase4Datasets))throw new Error("PHASE4_OPT_IN_AND_DATASET_REQUIRED");
 const s=await openPhase4Target(stateOverride),path=resolve(s.target.folder,`dataset-${dataset}.json`);
 try{
  const migrations=await readLocalSchemaMigrations();await runLocalSchemaMigrations(s.pool,s.target.config,migrations);
  const seed=await seedPhase4(s.pool,dataset);
  const {loadApiEnv}=await import("../../../apps/api/src/config/env");
  const isolated=localRuntimeEnv(s.target.config);
  const env=loadApiEnv({...isolated,DB_SOCKET_PATH:resolve(s.target.folder,"socket/mysql.sock")},"/tmp/smsystem-phase4-no-env");
  let scenarios:Awaited<ReturnType<typeof seedPhase4Scenarios>>;
  const scenarioPath=resolve(s.target.folder,"scenario.json");
  try{scenarios=JSON.parse(await readFile(scenarioPath,"utf8"));if(!scenarios.receiving){scenarios=await seedPhase4Scenarios(s.pool,s.redis as never,env);await writeFile(scenarioPath,JSON.stringify(scenarios,null,2)+"\n",{mode:0o600});}}
  catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;scenarios=await seedPhase4Scenarios(s.pool,s.redis as never,env);await writeFile(scenarioPath,JSON.stringify(scenarios,null,2)+"\n",{mode:0o600,flag:"wx"});}
  if(!scenarios.countOpnameId||!scenarios.replayOperationKey){scenarios={...scenarios,...await seedPhase4ControlReferences(s.pool,s.redis as never)};await writeFile(scenarioPath,JSON.stringify(scenarios,null,2)+"\n",{mode:0o600});}
  const controls=await verifyPhase4ControlReferences(s.pool,scenarios);
  const identity=await captureAcceptanceIdentity(s.pool,s.identity.serverUuid);
  const evidence={createdAt:new Date().toISOString(),targetUuid:s.identity.serverUuid,seed,scenarios,controls,identity,complete:true};
  await writeFile(path,JSON.stringify(evidence,null,2)+"\n",{mode:0o600});
  await mkdir(resolve(import.meta.dir,"../evidence"),{recursive:true});
  const publicPath=resolve(import.meta.dir,`../evidence/phase4-dataset-${dataset}-${new Date().toISOString().replace(/[:.]/gu,"-")}.json`);
  await writeFile(publicPath,JSON.stringify(evidence,null,2)+"\n",{flag:"wx"});
  console.log(JSON.stringify({event:"phase4.dataset.ready",dataset,evidence:publicPath,counts:seed.counts}));
  return evidence;
 }finally{await s.redis.quit();await s.pool.end();}
}
export async function readPreparedDataset(folder:string,dataset:Dataset):Promise<{targetUuid:string;seed:SeedResult;scenarios:Awaited<ReturnType<typeof seedPhase4Scenarios>>;identity:Awaited<ReturnType<typeof captureAcceptanceIdentity>>;complete:boolean}>{return JSON.parse(await readFile(resolve(folder,`dataset-${dataset}.json`),"utf8"));}
export function assertPreparedDataset(prepared:Awaited<ReturnType<typeof readPreparedDataset>>,dataset:Dataset,current:Pick<Awaited<ReturnType<typeof captureAcceptanceIdentity>>,"serverUuid"|"sourceHashes"|"schemaContractHash"|"migrations">){
 if(!prepared.complete||prepared.seed?.dataset!==dataset||prepared.targetUuid!==current.serverUuid)throw new Error("PHASE4_PREPARED_DATASET_OR_TARGET_MISMATCH");
 if(!prepared.identity||JSON.stringify(prepared.identity.sourceHashes)!==JSON.stringify(current.sourceHashes)||prepared.identity.schemaContractHash!==current.schemaContractHash||JSON.stringify(prepared.identity.migrations)!==JSON.stringify(current.migrations))throw new Error("PHASE4_PREPARED_SOURCE_OR_SCHEMA_CHANGED");
}
if((import.meta as ImportMeta&{main?:boolean}).main)await prepareDataset(process.argv[2] as Dataset);
