import {randomUUID,createHash} from "node:crypto";
import {mkdir,readFile,writeFile,chmod,rename,realpath,lstat} from "node:fs/promises";
import {resolve,dirname,relative,isAbsolute} from "node:path";
import {spawn} from "node:child_process";
import {createPool,type RowDataPacket} from "mysql2/promise";
import {createClient} from "redis";
import {assertLocalConfig,createLocalConfig,type LocalConfig} from "../../local/config";
import {assertLocalDatabase,assertLocalRedis,localRedisMarker,readLocalSchemaMigrations,runLocalSchemaMigrations} from "../../schema/runner";
import {seedLocalAdmin} from "../../local/seed";
import {seedSyntheticReferences} from "../../local/synthetic";

const root=resolve(import.meta.dir,"../../..");
export const phase4Directory=resolve(root,".dev/phase4"),defaultPhase4StatePath=resolve(phase4Directory,"target.json");
const uuidPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
export interface Target {id:string;folder:string;mysqlName:string;redisName:string;mysqlVolume:string;redisVolume:string;config:LocalConfig}
export function phase4TargetStatePath(override=process.env.SMS_PHASE4_TARGET_STATE){
 if(override===undefined)return defaultPhase4StatePath;
 if(!isAbsolute(override)||resolve(override)!==override)throw new Error("PHASE4_TARGET_STATE_PATH_INVALID");
 const segments=relative(phase4Directory,override).split("/");
 if(override!==defaultPhase4StatePath&&(segments.length!==2||!uuidPattern.test(segments[0]!)||segments[1]!=="target.json"))throw new Error("PHASE4_TARGET_STATE_PATH_INVALID");
 return override;
}
export function assertPhase4TargetIdentity(target:Target,statePath=phase4TargetStatePath()){
 phase4TargetStatePath(statePath);assertLocalConfig(target.config);
 if(!uuidPattern.test(target.id)||target.folder!==resolve(phase4Directory,target.id)||
  statePath!==defaultPhase4StatePath&&statePath!==resolve(target.folder,"target.json")||
  target.mysqlName!==`smsystem-phase4-mysql-${target.id}`||target.redisName!==`smsystem-phase4-redis-${target.id}`||
  target.mysqlVolume!==target.mysqlName||target.redisVolume!==target.redisName)throw new Error("PHASE4_TARGET_IDENTITY_INVALID");
}
async function assertPrivateStatePath(statePath:string){
 if(await realpath(dirname(statePath))!==dirname(statePath))throw new Error("PHASE4_TARGET_SYMLINK_FORBIDDEN");
 const info=await lstat(statePath);
 if(!info.isFile()||info.isSymbolicLink()||info.mode&0o077)throw new Error("PHASE4_TARGET_STATE_NOT_PRIVATE");
}
async function docker(args:string[]){
 return new Promise<string>((fulfill,reject)=>{
  const child=spawn("docker",args,{stdio:["ignore","pipe","pipe"]});let out="",error="";
  child.stdout.on("data",part=>{out+=String(part);});child.stderr.on("data",part=>{error+=String(part);});
  child.once("error",reject);child.once("close",code=>code===0?fulfill(out.trim()):reject(new Error(`PHASE4_DOCKER_FAILED:${error.replace(/password[^\n]*/giu,"[redacted]").slice(0,180)}`)));
 });
}
export async function phase4DockerRoot(){const path=await docker(["info","--format","{{.DockerRootDir}}"]);if(!isAbsolute(path))throw new Error("PHASE4_DOCKER_STORAGE_PATH_INVALID");return path;}
export async function assertNoColdProbe(target:Pick<Target,"folder">){try{await lstat(resolve(target.folder,"cold-probe.lock"));}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return;throw error;}throw new Error("PHASE4_COLD_PROBE_ACTIVE");}
export async function restartPhase4MySql(target:Target){
 const before=JSON.parse(await docker(["inspect",target.mysqlName]))[0];assertSocketIsolation(before,target,"mysql");
 await docker(["restart","--time","30",target.mysqlName]);
 const after=JSON.parse(await docker(["inspect",target.mysqlName]))[0];assertSocketIsolation(after,target,"mysql");
 if(before.Id!==after.Id||before.State.StartedAt===after.State.StartedAt)throw new Error("PHASE4_MYSQL_RESTART_NOT_CONFIRMED");
 return{containerId:after.Id,beforeStartedAt:before.State.StartedAt,afterStartedAt:after.State.StartedAt};
}
export async function phase4ContainerMetrics(target:Pick<Target,"mysqlName"|"redisName">){
 const result=await docker(["stats","--no-stream","--format","{{json .}}",target.mysqlName,target.redisName]);
 return result.split("\n").filter(Boolean).map(line=>JSON.parse(line) as Record<string,string>);
}
export function assertSocketIsolation(inspected:Record<string,any>,target:Pick<Target,"folder"|"mysqlVolume"|"redisVolume">,kind:"mysql"|"redis"){
 const volume=kind==="mysql"?target.mysqlVolume:target.redisVolume;
 if(inspected.HostConfig.NetworkMode!=="none"||Object.keys(inspected.HostConfig.PortBindings??{}).length||inspected.HostConfig.Privileged||
  !inspected.Mounts.some((m:any)=>m.Type==="bind"&&m.Source===resolve(target.folder,"socket")&&m.Destination==="/run/sms")||
  !inspected.Mounts.some((m:any)=>m.Type==="volume"&&m.Name===volume&&m.Destination===(kind==="mysql"?"/var/lib/mysql":"/data")))throw new Error("PHASE4_TARGET_NOT_ISOLATED");
}
export async function openPhase4Target(stateOverride?:string){
 const statePath=phase4TargetStatePath(stateOverride);
 await assertPrivateStatePath(statePath);
 const target=JSON.parse(await readFile(statePath,"utf8")) as Target;
 assertPhase4TargetIdentity(target,statePath);
 for(const kind of ["mysql","redis"] as const)assertSocketIsolation(JSON.parse(await docker(["inspect",kind==="mysql"?target.mysqlName:target.redisName]))[0],target,kind);
 const pool=createPool({socketPath:resolve(target.folder,"socket/mysql.sock"),user:"root",password:target.config.rootPassword,database:"sms_db",connectionLimit:8,supportBigNumbers:true,bigNumberStrings:true,timezone:"Z"});
 const redis=createClient({socket:{path:resolve(target.folder,"socket/redis.sock"),reconnectStrategy:false},disableOfflineQueue:true});redis.on("error",()=>{});
 try{const identity=await assertLocalDatabase(pool,target.config);await redis.connect();await assertLocalRedis(redis,target.config);return {pool,redis,target,identity};}
 catch(error){await pool.end();if(redis.isOpen)await redis.quit();throw error;}
}
export async function preparePhase4Target(recover=false,stateOverride?:string){
 if(process.env.SMS_LOCAL_ACCEPTANCE!=="1")throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
 const statePath=phase4TargetStatePath(stateOverride);
 await mkdir(phase4Directory,{recursive:true,mode:0o700});
 if(await realpath(phase4Directory)!==phase4Directory)throw new Error("PHASE4_TARGET_SYMLINK_FORBIDDEN");
 let existing:Target|undefined;
 try{await assertPrivateStatePath(statePath);existing=JSON.parse(await readFile(statePath,"utf8"));assertPhase4TargetIdentity(existing!,statePath);if(!recover)throw new Error("PHASE4_TARGET_ALREADY_EXISTS");}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
 const id=statePath===defaultPhase4StatePath?randomUUID():relative(phase4Directory,dirname(statePath)),folder=resolve(phase4Directory,id),config=createLocalConfig();
 let target:Target={id,folder,config,mysqlName:`smsystem-phase4-mysql-${id}`,redisName:`smsystem-phase4-redis-${id}`,mysqlVolume:`smsystem-phase4-mysql-${id}`,redisVolume:`smsystem-phase4-redis-${id}`};
 if(!existing){
 assertPhase4TargetIdentity(target,statePath);
 await mkdir(folder,{recursive:true,mode:0o700});if(await realpath(folder)!==folder)throw new Error("PHASE4_TARGET_SYMLINK_FORBIDDEN");
 await mkdir(resolve(folder,"socket"),{mode:0o777});await chmod(resolve(folder,"socket"),0o777);
 await writeFile(resolve(folder,"mysql.env"),`MYSQL_ROOT_PASSWORD=${config.rootPassword}\n`,{mode:0o600,flag:"wx"});
 await writeFile(statePath,JSON.stringify(target),{mode:0o600,flag:"wx"});
 await docker(["volume","create",target.mysqlVolume]);await docker(["volume","create",target.redisVolume]);
 await docker(["run","--detach","--name",target.mysqlName,"--network","none","--env-file",resolve(folder,"mysql.env"),"--mount",`type=volume,src=${target.mysqlVolume},dst=/var/lib/mysql`,"--mount",`type=bind,src=${resolve(folder,"socket")},dst=/run/sms`,"--mount",`type=bind,src=${resolve(root,"tools/local/schema.sql")},dst=/docker-entrypoint-initdb.d/10-schema.sql,readonly`,"--pull=never","mysql:8.0.45","--skip-networking","--socket=/run/sms/mysql.sock","--innodb-buffer-pool-size=128M","--innodb-redo-log-capacity=64M","--innodb-buffer-pool-load-at-startup=OFF","--innodb-buffer-pool-dump-at-shutdown=OFF"]);
 await docker(["run","--detach","--name",target.redisName,"--network","none","--mount",`type=volume,src=${target.redisVolume},dst=/data`,"--mount",`type=bind,src=${resolve(folder,"socket")},dst=/run/sms`,"--pull=never","redis:7-alpine","redis-server","--port","0","--unixsocket","/run/sms/redis.sock","--unixsocketperm","777","--appendonly","yes"]);
 }else target=existing;
 assertPhase4TargetIdentity(target,statePath);
 for(const kind of ["mysql","redis"] as const)assertSocketIsolation(JSON.parse(await docker(["inspect",kind==="mysql"?target.mysqlName:target.redisName]))[0],target,kind);
 const pool=createPool({socketPath:resolve(target.folder,"socket/mysql.sock"),user:"root",password:target.config.rootPassword,database:"sms_db",connectionLimit:8,supportBigNumbers:true,bigNumberStrings:true,timezone:"Z"});
 try{
  let ready=false;
  for(let attempt=0;attempt<180;attempt++){
   try{if(await docker(["exec",target.mysqlName,"cat","/proc/1/comm"])!=="mysqld")throw new Error("MYSQL_INITIALIZATION_IN_PROGRESS");const identity=await assertLocalDatabase(pool,target.config,{allowUnbound:true});target.config.serverUuid=identity.serverUuid;ready=true;break;}catch{await new Promise(fulfill=>setTimeout(fulfill,1000));}
  }
  if(!ready)throw new Error("PHASE4_BOOTSTRAP_TIMEOUT");
  const main=JSON.parse(await readFile(resolve(root,".dev/local/config.json"),"utf8")) as LocalConfig;
  if(main.serverUuid===target.config.serverUuid)throw new Error("PHASE4_MAIN_DATABASE_FORBIDDEN");
  await writeFile(statePath,JSON.stringify(target),{mode:0o600});
  const migrations=await readLocalSchemaMigrations(),applied=await runLocalSchemaMigrations(pool,target.config,migrations,recover),reapplied=await runLocalSchemaMigrations(pool,target.config,migrations);
  if(reapplied.length)throw new Error("PHASE4_BOOTSTRAP_REPLAY_CHANGED");
  const [counts]=await pool.query<RowDataPacket[]>("SELECT (SELECT COUNT(*) FROM sms_warehouse.wh_inventory_movements) movements,(SELECT COUNT(*) FROM sms_purchase.pur_pr_header) requests");
  const [cacheInitialization]=await pool.query<RowDataPacket[]>("SELECT @@innodb_buffer_pool_load_at_startup bufferPoolLoadAtStartup,@@innodb_buffer_pool_dump_at_shutdown bufferPoolDumpAtShutdown");
  await seedLocalAdmin(pool);await seedSyntheticReferences(pool);
  const redis=createClient({socket:{path:resolve(target.folder,"socket/redis.sock"),reconnectStrategy:false}});redis.on("error",()=>{});
  await redis.connect();try{await redis.set(localRedisMarker,JSON.stringify({project:target.config.project,serverUuid:target.config.serverUuid}));await assertLocalRedis(redis,target.config);}finally{await redis.quit();}
  await writeFile(statePath,JSON.stringify(target),{mode:0o600});
  const evidence={purpose:"Fresh synthetic development bootstrap for isolated Phase4",createdAt:new Date().toISOString(),serverUuid:target.config.serverUuid,network:"none",hostPorts:[],transport:"private Unix sockets",recovery:recover,applied,reapplied,initialOperationalCounts:counts,cacheInitialization:cacheInitialization[0],migrations:migrations.map(m=>({id:m.id,checksum:m.checksum})),schemaFileHash:createHash("sha256").update(await readFile(resolve(root,"tools/local/schema.sql"))).digest("hex")};
  const path=resolve(root,`tools/acceptance/evidence/phase4-bootstrap-${target.id}.json`);await writeFile(path,JSON.stringify(evidence,null,2)+"\n",{flag:"wx"});console.log(JSON.stringify({evidence:path,serverUuid:target.config.serverUuid,applied:applied.length,reapplied:reapplied.length,network:"none"}));return evidence;
 }finally{await pool.end();}
}
export async function rotatePhase4Target(){
 if(process.env.SMS_LOCAL_ACCEPTANCE!=="1")throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
 const statePath=phase4TargetStatePath();if(statePath!==defaultPhase4StatePath)throw new Error("PHASE4_CLONE_ROTATION_FORBIDDEN");
 const old=await openPhase4Target();
 try{
  const [journal]=await old.pool.query("SELECT version,checksum,status,next_statement FROM sms_local_setup.schema_migrations ORDER BY version");
  await writeFile(resolve(root,`tools/acceptance/evidence/phase4-retained-${old.target.id}.json`),JSON.stringify({reason:"Draft migration checksum drift caught before benchmark acceptance; preserve failed target instead of changing journal",serverUuid:old.identity.serverUuid,network:"none",journal,retainedVolumes:[old.target.mysqlVolume,old.target.redisVolume],createdAt:new Date().toISOString()},null,2)+"\n",{flag:"wx"});
 }finally{await old.redis.quit();await old.pool.end();}
 await docker(["stop",old.target.mysqlName,old.target.redisName]);
 await rename(statePath,resolve(root,`.dev/phase4/target-${old.target.id}.json`));
 return preparePhase4Target();
}
if((import.meta as ImportMeta&{main?:boolean}).main){if(process.argv.at(-1)==="--rotate-target")await rotatePhase4Target();else if(process.argv.at(-1)==="--prepare"||process.argv.at(-1)==="--recover-bootstrap")await preparePhase4Target(process.argv.at(-1)==="--recover-bootstrap");else{const services=await openPhase4Target();console.log(JSON.stringify({identity:services.identity,network:"none",hostPorts:[]}));await services.redis.quit();await services.pool.end();}}
