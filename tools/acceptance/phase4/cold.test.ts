import {expect,test} from "bun:test";
import {doesNotThrow,rejects} from "node:assert/strict";
import {mkdtemp,readFile,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {PoolConnection} from "mysql2/promise";
import {assertColdSettings,claimColdProbe,coldQueries} from "./cold";
import {assertNoColdProbe} from "./environment";
import {phase4Catalog} from "./catalog";

test("cold probe refuses buffer-pool reload and unknown or duplicate query bindings",()=>{
 doesNotThrow(()=>assertColdSettings({bufferPoolLoadAtStartup:0,bufferPoolDumpAtShutdown:0}));
 for(const settings of [{bufferPoolLoadAtStartup:1,bufferPoolDumpAtShutdown:0},{bufferPoolLoadAtStartup:0,bufferPoolDumpAtShutdown:1},{}])expect(()=>assertColdSettings(settings)).toThrow("PHASE4_COLD_BUFFER_POOL_RELOAD_ENABLED");
 const catalog=phase4Catalog("actor",1,1);
 expect(coldQueries(catalog,["Q01.exact"])[0]!.values).toEqual(catalog.find(q=>q.id==="Q01.exact")!.values);
 expect(coldQueries(catalog,[]).length).toBe(catalog.length);
 for(const ids of [["Q99"],["Q01.exact","Q01.exact"]])expect(()=>coldQueries(catalog,ids)).toThrow("PHASE4_COLD_QUERY_INVALID");
});
test("cold probe cannot claim an active matrix or overwrite a live restart lease",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"sms-phase4-cold-")),path=join(folder,"cold-probe.lock");
 const connection=(locked:number)=>({query:async()=>[[{locked}],[]]}) as unknown as PoolConnection;
 try{
  await rejects(claimColdProbe(connection(0),path,"blocked"),/PHASE4_MATRIX_ALREADY_RUNNING/u);
  await assertNoColdProbe({folder});
  await claimColdProbe(connection(1),path,"owned");
  expect((await stat(path)).mode&0o077).toBe(0);
  await rejects(assertNoColdProbe({folder}),/PHASE4_COLD_PROBE_ACTIVE/u);
  await rejects(claimColdProbe(connection(1),path,"overwrite"));
  expect(await readFile(path,"utf8")).toBe("owned");
 }finally{await rm(folder,{recursive:true,force:true});}
});
