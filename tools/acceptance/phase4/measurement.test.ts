import {expect,test} from "bun:test";
import {ok,rejects} from "node:assert/strict";
import type {Pool,RowDataPacket} from "mysql2/promise";
import {counterDeltas,measuredPool,phaseMetricDeltas,queryPlans} from "./measurement";

test("query plan timing separates the SELECT round-trip from EXPLAIN collection",async()=>{
 const calls:string[]=[];
 const pool={async query(sql:string){calls.push(sql);if(sql.startsWith("EXPLAIN"))await new Promise(resolve=>setTimeout(resolve,40));return [[{id:"one"}],[]];}} as unknown as Pool;
 const [plan]=await queryPlans(pool,[{id:"Q01.exact",group:"Q01",sql:"SELECT id FROM fixture WHERE id=?",values:["one"],purpose:"timing regression"}]);
 expect(plan.rowsReturned).toBe(1);ok(plan.planCollectionElapsedMs>70);ok(plan.elapsedMs<plan.planCollectionElapsedMs);
 expect(calls).toEqual(["SELECT id FROM fixture WHERE id=?","EXPLAIN FORMAT=JSON SELECT id FROM fixture WHERE id=?","EXPLAIN ANALYZE SELECT id FROM fixture WHERE id=?"]);
});

test("measured client latency records success and failure without claiming server execution percentiles",async()=>{
 const connection={async query(sql:string){if(sql==="SELECT broken")throw Error("fixture failure");return [[{id:1},{id:2}],[]];},release(){}};
 const pool={async getConnection(){return connection;}} as unknown as Pool;
 const measured=measuredPool(pool);
 await measured.pool.query("SELECT fixture");await measured.pool.query("SELECT fixture");
 await rejects(measured.pool.query("SELECT broken"),/fixture failure/u);
 const result=measured.snapshot();expect(result.queryTimingScope).toContain("same-connection queue");expect(result.poolWait.samples).toBe(3);
 const success=result.queries.find(row=>row.sql==="SELECT fixture")!,failed=result.queries.find(row=>row.sql==="SELECT broken")!;
 expect(success.calls).toBe(2);expect(success.rowsReturned).toBe(4);expect(success.clientLatency.samples).toBe(2);expect(failed.failures).toBe(1);expect(failed.clientLatency.samples).toBe(1);
 measured.clear();expect(measured.snapshot().queries).toEqual([]);expect(measured.snapshot().poolWait.samples).toBe(0);
});

test("counter deltas preserve BIGINT precision and keep reset or missing measurements unavailable",()=>{
 const result=counterDeltas({large:"9007199254740993",reset:"99"},{large:"9007199254741017",reset:"2",missing:"9"},["large","reset","missing"]);
 expect(result.values).toEqual({large:"24",reset:null,missing:null});expect(result.unavailable).toEqual(["reset","missing"]);
 expect(result.status).toBe("PARTIAL_COUNTER_RESET_OR_MISSING");
});
test("a background query crossing phase reset cannot add old latency to the new phase",async()=>{
 let finish:(()=>void)|undefined;
 const pending=new Promise<void>(resolve=>{finish=resolve;});let calls=0;
 const connection={async query(){calls++;if(calls===1)await pending;return [[{id:1}],[]];},release(){}};
 const measured=measuredPool({async getConnection(){return connection;}} as unknown as Pool);
 const old=measured.pool.query("SELECT fixture");await new Promise(resolve=>setTimeout(resolve,0));
 measured.clear();await measured.pool.query("SELECT fixture");finish!();await old;
 const [observation]=measured.snapshot().queries;expect(observation.calls).toBe(1);expect(observation.rowsReturned).toBe(1);expect(observation.clientLatency.samples).toBe(1);
});

test("phase server digest counters remain totals with explicit unavailable deadlock counters",()=>{
 const digest=(count:string,timer:string)=>({SCHEMA_NAME:"sms_db",DIGEST:"one",DIGEST_TEXT:"SELECT fixture",COUNT_STAR:count,SUM_TIMER_WAIT:timer,SUM_LOCK_TIME:"0",SUM_ERRORS:"0",SUM_ROWS_AFFECTED:"0",SUM_ROWS_SENT:count,SUM_ROWS_EXAMINED:count,SUM_CREATED_TMP_DISK_TABLES:"0",SUM_SORT_ROWS:"0",SUM_NO_INDEX_USED:"0"}) as RowDataPacket;
 const before={server:{Questions:"10"},digest:[digest("5","9007199254740993")],redis:{total_commands_processed:"8"},process:{cpu:{user:10,system:5}},innodbCounters:{lock_deadlocks:{value:"7",status:"disabled"}}};
 const after={...before,server:{Questions:"12"},digest:[digest("7","9007199254741021")],redis:{total_commands_processed:"11"},process:{cpu:{user:14,system:7}}};
 const result=phaseMetricDeltas(before,after);expect(result.server.values.Questions).toBe("2");expect(result.serverDigest[0].values.SUM_TIMER_WAIT).toBe("28");expect(result.serverDigest[0].values.COUNT_STAR).toBe("2");expect(result.serverDigestTimingScope).toContain("not p50/p95/p99");
 expect(result.innodb.values.lock_deadlocks).toBe(null);expect(result.innodb.values.lock_timeouts).toBe(null);expect(result.processCpuMicroseconds).toEqual({user:4,system:2});
});
