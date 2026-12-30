import { spawn } from "node:child_process";
import { createReadStream,createWriteStream } from "node:fs";
import { mkdir,mkdtemp,readFile,writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {statfs} from "node:fs/promises";
import { createHash,randomUUID } from "node:crypto";
import { loadVerifiedLocalPool } from "../schema/runner";

export async function rehearseBackupRestore(sourceContainer?:string){
 if(sourceContainer!==undefined&&!/^smsystem-closure042-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(sourceContainer))throw new Error("LOCAL_RESTORE_SOURCE_OVERRIDE_INVALID");
 if(process.env.SMS_LOCAL_ACCEPTANCE!=="1")throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
 const {pool,config,identity}=await loadVerifiedLocalPool();
 const installation=(await pool.query("SELECT schema_version FROM sms_local_setup.installation WHERE id=1"))[0] as Array<{schema_version:number}>;
 if(installation[0]?.schema_version!==1)throw new Error("ISOLATED_INSTALLATION_REQUIRED");
 const backupRoot=resolve(import.meta.dir,"../../.dev/local/restore-dumps");
 await mkdir(backupRoot,{recursive:true,mode:0o700});
 const backupDisk=await statfs(backupRoot);
 if(BigInt(backupDisk.type)===0x01021994n||BigInt(backupDisk.bavail)*BigInt(backupDisk.bsize)<3n*1024n*1024n*1024n){await pool.end();throw new Error("RESTORE_DUMP_DISK_CAPACITY_REQUIRED");}
 const directory=await mkdtemp(resolve(backupRoot,"smsystem-restore-")),dump=resolve(directory,"synthetic.sql"),name=`smsystem-restore-${randomUUID()}`;
 const env={...process.env,MYSQL_PWD:config.rootPassword,MYSQL_ROOT_PASSWORD:config.rootPassword};
 const startedAt=new Date().toISOString();
 let created=false,volumeCreated=false;
 const volume=`${name}-data`;
 async function docker(args:string[],input?:string,output?:string):Promise<string>{
  return new Promise((fulfill,reject)=>{
   const child=spawn("docker",args,{env,stdio:["pipe","pipe","pipe"]});
   let text="",error="",inputError:Error|undefined;
   const file=output?createWriteStream(output,{flags:"wx",mode:0o600}):null;
   const written=file?new Promise<void>((resolve,reject)=>{file.once("finish",resolve);file.once("error",reject);}):Promise.resolve();
   if(file)child.stdout.pipe(file);else child.stdout.on("data",data=>{text+=String(data);});
   child.stderr.on("data",data=>{error+=String(data);});
   child.stdin.on("error",(cause:Error)=>{inputError=cause;});
   if(input){const stream=createReadStream(input);stream.once("error",(cause:Error)=>{inputError=cause;child.kill("SIGTERM");});stream.pipe(child.stdin);}else child.stdin.end();
   child.once("error",reject);
   child.once("close",async code=>{try{await written;if(code!==0)throw new Error(`LOCAL_RESTORE_DOCKER_COMMAND_FAILED:${error.slice(0,120)}`);if(inputError)throw new Error("LOCAL_RESTORE_INPUT_FAILED");fulfill(text.trim());}catch(error){reject(error);}});
  });
 }
 const mysql=(container:string,sql:string)=>docker(["exec","-e","MYSQL_PWD",container,"mysql","-uroot","--batch","--raw","--skip-column-names","-e",sql]);
 const integrity=`SELECT JSON_OBJECT('balances',(SELECT COUNT(*) FROM sms_warehouse.wh_inventory_balances),
 'movements',(SELECT COUNT(*) FROM sms_warehouse.wh_inventory_movements),
 'operations',(SELECT COUNT(*) FROM sms_db.sm_transaction_operations),
 'approvals',(SELECT COUNT(*) FROM sms_db.sm_approval_results),
 'ledgerMismatch',(SELECT COUNT(*) FROM sms_warehouse.wh_inventory_balances b WHERE b.qty<>(SELECT COALESCE(SUM(CASE WHEN i.destination_balance_id=b.id THEN i.base_qty ELSE 0 END-CASE WHEN i.source_balance_id=b.id THEN i.base_qty ELSE 0 END),0) FROM sms_warehouse.wh_inventory_movement_items i WHERE i.source_balance_id=b.id OR i.destination_balance_id=b.id)),
 'orphanMovementItems',(SELECT COUNT(*) FROM sms_warehouse.wh_inventory_movement_items i LEFT JOIN sms_warehouse.wh_inventory_movements h ON h.id=i.movement_id WHERE h.id IS NULL),
 'orphanApprovals',(SELECT COUNT(*) FROM sms_db.sm_approval_results r LEFT JOIN sms_db.sm_transaction_operations o ON o.id=r.operation_id WHERE o.id IS NULL));`;
 try{
  const source=sourceContainer??(await docker(["compose","-p","smsystem-local","-f","tools/local/compose.yml","ps","-q","mysql"])).trim();
  if(!sourceContainer&&!/^[a-f0-9]{12,64}$/u.test(source))throw new Error("LOCAL_SOURCE_CONTAINER_REQUIRED");
  if(sourceContainer){const owner=JSON.parse(await docker(["inspect",sourceContainer]))[0];if(owner.Config.Labels?.["smsystem.acceptance"]!==sourceContainer.slice("smsystem-closure042-".length))throw new Error("LOCAL_RESTORE_SOURCE_OWNER_REQUIRED");}
  if(await mysql(source,"SELECT @@server_uuid")!==identity.serverUuid)throw new Error("LOCAL_SOURCE_IDENTITY_CHANGED");
  const before=JSON.parse(await mysql(source,integrity));
  if(Number(before.ledgerMismatch)!==0)throw new Error("SOURCE_LEDGER_RECONCILIATION_FAILED");
  await docker(["exec","-e","MYSQL_PWD",source,"mysqldump","-uroot","--single-transaction","--skip-lock-tables","--set-gtid-purged=OFF","--column-statistics=0","--routines","--triggers","--events","--databases","sms_db","sms_warehouse","sms_purchase","sms_log","sms_client","sms_local_setup"],undefined,dump);
  const dockerRoot=await docker(["info","--format","{{.DockerRootDir}}"]),disk=await statfs(dockerRoot);
  if(BigInt(disk.bavail)*BigInt(disk.bsize)<3n*1024n*1024n*1024n)throw new Error("RESTORE_DISK_CAPACITY_REQUIRED");
  if((await docker(["volume","ls","--format","{{.Name}}"])).split("\n").includes(volume))throw new Error("RESTORE_VOLUME_ALREADY_EXISTS");
  await docker(["volume","create","--label","smsystem.purpose=synthetic-restore","--label",`smsystem.run=${name}`,volume]);volumeCreated=true;
  await docker(["run","--detach","--name",name,"--network","none","--mount",`type=volume,src=${volume},dst=/var/lib/mysql`,"-e","MYSQL_ROOT_PASSWORD","--pull=never","mysql:8.0.45","--innodb-buffer-pool-size=64M","--performance-schema=OFF"]);created=true;
  const inspected=JSON.parse(await docker(["inspect",name]))[0];
  if(inspected.Name!==`/${name}`||inspected.HostConfig.NetworkMode!=="none"||Object.keys(inspected.HostConfig.PortBindings??{}).length||!inspected.Mounts.some((mount:{Type:string;Name:string;Destination:string})=>mount.Destination==="/var/lib/mysql"&&mount.Type==="volume"&&mount.Name===volume))throw new Error("RESTORE_TARGET_NOT_ISOLATED");
  let ready=false;
  for(let retry=0;retry<90;retry++){
   try{await mysql(name,"SELECT 1");ready=true;break;}catch{await new Promise(resolve=>setTimeout(resolve,1000));}
  }
  if(!ready)throw new Error("RESTORE_TARGET_START_TIMEOUT");
  const targetUuid=await mysql(name,"SELECT @@server_uuid");
  if(!/^[a-f0-9-]{36}$/u.test(targetUuid)||targetUuid===identity.serverUuid)throw new Error("RESTORE_TARGET_IDENTITY_INVALID");
  await docker(["exec","-i","-e","MYSQL_PWD",name,"mysql","-uroot"],dump);
  const after=JSON.parse(await mysql(name,integrity));
  if(JSON.stringify(before)!==JSON.stringify(after))throw new Error("RESTORE_RECONCILIATION_FAILED");
  const journal=await mysql(name,"SELECT COUNT(*) FROM sms_local_setup.schema_migrations WHERE status='APPLIED'");
  const evidence={testId:"TC-40",status:"PASS",startedAt,completedAt:new Date().toISOString(),sourceServerUuid:identity.serverUuid,targetServerUuid:targetUuid,targetNetwork:"none",hostPorts:[],targetStorage:"unique labelled disposable Docker volume; avoids growing InnoDB data in host RAM",data:"isolated synthetic development only",dumpSha256:createHash("sha256").update(await readFile(dump)).digest("hex"),before,after,restoredAppliedMigrations:Number(journal),limitations:["No production backup or disaster-recovery timing/SLA claim","Source services must remain stopped during this rehearsal"]};
  const output=resolve(import.meta.dir,"evidence",`restore-${startedAt.replace(/[:.]/gu,"-")}.json`);
  await mkdir(resolve(import.meta.dir,"evidence"),{recursive:true});await writeFile(output,JSON.stringify(evidence,null,2)+"\n",{flag:"wx"});
  console.log(JSON.stringify({evidence:output,status:"PASS",before,after,restoredAppliedMigrations:Number(journal)}));
  return evidence;
 }finally{
  await pool.end();
  if(created){
   const target=JSON.parse(await docker(["inspect",name]))[0];
   if(target.Name!==`/${name}`||target.HostConfig.NetworkMode!=="none"||!target.Mounts.some((mount:{Name:string;Destination:string})=>mount.Name===volume&&mount.Destination==="/var/lib/mysql"))throw new Error("RESTORE_CLEANUP_TARGET_CHANGED");
   await docker(["stop","--time","10",name]);
   await docker(["rm",name]);
  }
  if(volumeCreated){const inspected=JSON.parse(await docker(["volume","inspect",volume]))[0];if(inspected.Name!==volume||inspected.Labels?.["smsystem.purpose"]!=="synthetic-restore"||inspected.Labels?.["smsystem.run"]!==name)throw new Error("RESTORE_VOLUME_OWNERSHIP_CHANGED");await docker(["volume","rm",volume]);}
 }
}
if(import.meta.main)await rehearseBackupRestore();
