import {createHash} from "node:crypto";
import {cpus,freemem,loadavg,totalmem} from "node:os";
import type {Pool,PoolConnection,RowDataPacket} from "mysql2/promise";
import {percentile} from "../load";
import type {CatalogQuery} from "./catalog";

export const summary=(values:number[])=>({samples:values.length,p50Ms:percentile(values,0.5),p95Ms:percentile(values,0.95),p99Ms:percentile(values,0.99)});
export interface QueryObservation {hash:string;sql:string;calls:number;failures:number;elapsedMs:number;rowsReturned:number}
export function measuredPool(pool:Pool){
 const waits:number[]=[],queries=new Map<string,QueryObservation>(),clientSamples=new Map<string,number[]>();
 let epoch=0;
 const wrap=(connection:PoolConnection)=>new Proxy(connection,{get(target,key){
  if(key==="query"||key==="execute")return async(...args:unknown[])=>{
   const sql=typeof args[0]==="string"?args[0]:String((args[0] as {sql?:unknown})?.sql??""),hash=createHash("sha256").update(sql).digest("hex"),record=queries.get(hash)??{hash,sql,calls:0,failures:0,elapsedMs:0,rowsReturned:0};
   queries.set(hash,record);const start=performance.now(),startedEpoch=epoch;record.calls++;
   try{const result=await (target[key] as Function).apply(target,args);if(Array.isArray(result[0]))record.rowsReturned+=result[0].length;return result;}
   catch(error){record.failures++;throw error;}
   finally{const elapsed=performance.now()-start;record.elapsedMs+=elapsed;if(startedEpoch===epoch){const samples=clientSamples.get(hash)??[];samples.push(elapsed);clientSamples.set(hash,samples);}}
  };
  const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;
 }});
 const proxy=new Proxy(pool,{get(target,key){
  if(key==="getConnection")return async()=>{const began=performance.now(),startedEpoch=epoch;try{return wrap(await target.getConnection());}finally{if(startedEpoch===epoch)waits.push(performance.now()-began);}};
  if(key==="query"||key==="execute")return async(...args:unknown[])=>{const connection=await proxy.getConnection();try{return await (connection[key] as Function)(...args);}finally{connection.release();}};
  const value=Reflect.get(target,key);return typeof value==="function"?value.bind(target):value;
 }}) as Pool;
 return {pool:proxy,waits,queries,clear(){epoch++;waits.length=0;queries.clear();clientSamples.clear();},snapshot(){return {poolWait:summary(waits),queryTimingScope:"mysql2 command completion including same-connection queue; query starts within phase, background included; not server execution time",queries:[...queries.values()].map(record=>({...record,clientLatency:summary(clientSamples.get(record.hash)??[])}))};}};
}
export function counterDeltas(before:Record<string,string>,after:Record<string,string>,names:readonly string[]){
 const values:Record<string,string|null>={},unavailable:string[]=[];
 for(const name of names){
  const a=before[name],b=after[name];
  if(a===undefined||b===undefined||!/^\d+$/u.test(a)||!/^\d+$/u.test(b)||BigInt(b)<BigInt(a)){values[name]=null;unavailable.push(name);}
  else values[name]=(BigInt(b)-BigInt(a)).toString();
 }
 return {values,unavailable,status:unavailable.length?"PARTIAL_COUNTER_RESET_OR_MISSING":"COMPLETE"};
}
export function phaseMetricDeltas(before:{server:Record<string,string>;digest:RowDataPacket[];redis:Record<string,string>;process:{cpu:{user:number;system:number}};innodbCounters:Record<string,{value:string;status:string}>},after:typeof before){
 const digestNames=["COUNT_STAR","SUM_TIMER_WAIT","SUM_LOCK_TIME","SUM_ERRORS","SUM_ROWS_AFFECTED","SUM_ROWS_SENT","SUM_ROWS_EXAMINED","SUM_CREATED_TMP_DISK_TABLES","SUM_SORT_ROWS","SUM_NO_INDEX_USED"];
 const prior=new Map(before.digest.map(row=>[`${row.SCHEMA_NAME}:${row.DIGEST}`,row]));
 const serverDigest=after.digest.map(row=>{
  const old=prior.get(`${row.SCHEMA_NAME}:${row.DIGEST}`);
  const initial=Object.fromEntries(digestNames.map(name=>[name,String(old?.[name]??"0")])),current=Object.fromEntries(digestNames.map(name=>[name,String(row[name])]));
  return {schema:row.SCHEMA_NAME,digest:row.DIGEST,sql:row.DIGEST_TEXT,...counterDeltas(initial,current,digestNames)};
 }).filter(row=>row.values.COUNT_STAR!=="0");
 const enabled=(metrics:typeof before)=>Object.fromEntries(Object.entries(metrics.innodbCounters).filter(([,row])=>row.status.toLowerCase()==="enabled").map(([name,row])=>[name,row.value]));
 return {server:counterDeltas(before.server,after.server,["Questions","Slow_queries","Bytes_received","Bytes_sent","Innodb_row_lock_time","Innodb_row_lock_waits","Innodb_buffer_pool_reads","Innodb_buffer_pool_read_requests","Innodb_data_reads","Innodb_data_writes","Innodb_data_read","Innodb_data_written"]),innodb:counterDeltas(enabled(before),enabled(after),["lock_deadlocks","lock_timeouts"]),redis:counterDeltas(before.redis,after.redis,["total_commands_processed","keyspace_hits","keyspace_misses","evicted_keys","expired_keys"]),serverDigest,serverDigestTimingScope:"Performance Schema digest counter deltas; timer totals are picoseconds, not p50/p95/p99",processCpuMicroseconds:{user:after.process.cpu.user-before.process.cpu.user,system:after.process.cpu.system-before.process.cpu.system}};
}
export async function serverMetrics(pool:Pool,redis:{info(section?:string):Promise<string>}){
 const [status]=await pool.query<RowDataPacket[]>("SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_row_lock_time','Innodb_row_lock_waits','Innodb_deadlocks','Innodb_buffer_pool_reads','Innodb_buffer_pool_read_requests','Innodb_data_reads','Innodb_data_writes','Innodb_data_read','Innodb_data_written','Threads_running','Threads_connected','Questions','Slow_queries','Bytes_received','Bytes_sent')");
 const [sizes]=await pool.query<RowDataPacket[]>("SELECT TABLE_SCHEMA,TABLE_NAME,TABLE_ROWS,DATA_LENGTH,INDEX_LENGTH FROM information_schema.TABLES WHERE TABLE_SCHEMA IN ('sms_db','sms_warehouse','sms_purchase','sms_log') ORDER BY TABLE_SCHEMA,TABLE_NAME");
 const [digest]=await pool.query<RowDataPacket[]>("SELECT SCHEMA_NAME,DIGEST,DIGEST_TEXT,COUNT_STAR,SUM_TIMER_WAIT,SUM_LOCK_TIME,SUM_ERRORS,SUM_ROWS_AFFECTED,SUM_ROWS_SENT,SUM_ROWS_EXAMINED,SUM_CREATED_TMP_DISK_TABLES,SUM_SORT_ROWS,SUM_NO_INDEX_USED FROM performance_schema.events_statements_summary_by_digest WHERE SCHEMA_NAME IN ('sms_db','sms_purchase','sms_warehouse','sms_log')");
 const [innodb]=await pool.query<RowDataPacket[]>("SELECT NAME,`COUNT` value,STATUS FROM information_schema.INNODB_METRICS WHERE NAME IN ('lock_deadlocks','lock_timeouts')");
 const [outbox]=await pool.query<RowDataPacket[]>("SELECT delivery_status,COUNT(*) n,MAX(TIMESTAMPDIFF(MICROSECOND,created_at,UTC_TIMESTAMP(3))) oldestAgeMicroseconds FROM sms_db.sm_transaction_outbox GROUP BY delivery_status");
 const info=await redis.info();
 return {at:new Date().toISOString(),server:Object.fromEntries(status.map(row=>[String(row.Variable_name),String(row.Value)])),tableStorage:sizes,digest,innodbCounters:Object.fromEntries(innodb.map(row=>[String(row.NAME),{value:String(row.value),status:String(row.STATUS)}])),outbox,redis:Object.fromEntries(info.split(/\r?\n/u).filter(line=>/^(used_memory|used_memory_peak|used_memory_rss|keyspace_hits|keyspace_misses|evicted_keys|expired_keys|total_commands_processed|instantaneous_ops_per_sec|aof_enabled|aof_current_size|connected_clients):/u.test(line)).map(line=>{const colon=line.indexOf(":");return[line.slice(0,colon),line.slice(colon+1)];})),host:{cpuCount:cpus().length,totalMemory:totalmem(),freeMemory:freemem(),loadAverage:loadavg()},process:{memory:process.memoryUsage(),cpu:process.cpuUsage()}};
}
export async function queryPlans(pool:Pool,catalog:CatalogQuery[]){
 const plans=[];
 for(const query of catalog){
  const started=performance.now();
  const [rows]=await pool.query<RowDataPacket[]>(query.sql,query.values);
  const elapsedMs=performance.now()-started;
  const [json]=await pool.query<RowDataPacket[]>(`EXPLAIN FORMAT=JSON ${query.sql}`,query.values);
  const [analyze]=await pool.query<RowDataPacket[]>(`EXPLAIN ANALYZE ${query.sql}`,query.values);
  plans.push({id:query.id,group:query.group,purpose:query.purpose,sql:query.sql,bindings:query.values,rowsReturned:rows.length,elapsedMs,timingScope:"One SELECT round-trip; EXPLAIN collection excluded; not a latency percentile",planCollectionElapsedMs:performance.now()-started-elapsedMs,json,analyze});
 }
 return plans;
}
export async function reconcileLedger(pool:Pool){
 const [rows]=await pool.query<RowDataPacket[]>(`WITH legs AS (SELECT destination_balance_id balance_id,base_qty delta FROM sms_warehouse.wh_inventory_movement_items WHERE destination_balance_id IS NOT NULL UNION ALL SELECT source_balance_id,-base_qty FROM sms_warehouse.wh_inventory_movement_items WHERE source_balance_id IS NOT NULL), totals AS (SELECT balance_id,SUM(delta) qty FROM legs GROUP BY balance_id) SELECT COUNT(*) balances,SUM(b.qty<>COALESCE(t.qty,0)) ledgerMismatches,SUM(b.qty<0) negativeBalances FROM sms_warehouse.wh_inventory_balances b LEFT JOIN totals t ON t.balance_id=b.id`);
 const [duplicates]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM (SELECT inventory_item_id FROM sms_warehouse.wh_inventory_balances WHERE presence_active=1 AND inventory_item_id IS NOT NULL GROUP BY inventory_item_id HAVING COUNT(*)>1) duplicates");
 const result:Record<string,unknown>&{duplicatePhysicalPositions:number}={...rows[0],duplicatePhysicalPositions:Number(duplicates[0]?.n??0)};
 if(Number(result.ledgerMismatches)!==0||Number(result.negativeBalances)!==0||result.duplicatePhysicalPositions!==0)throw new Error(`PHASE4_RECONCILIATION_FAILED:${JSON.stringify(result)}`);
 return result;
}
