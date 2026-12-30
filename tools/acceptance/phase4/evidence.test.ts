import {test,expect} from "bun:test";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {readEvidence,writeEvidence} from "./run";

test("Phase4 plain and gzip evidence retain exact counters, plans and interrupted phase data",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"sms-phase4-evidence-"));
 const data={status:"RUNNING",fingerprint:"frozen",schemaVersion:27,snapshots:[{rowsExamined:"9007199254740993",plan:{sql:"SELECT ?",bindings:["%_= artifact"]}}],phases:{steady:{requests:10158,p99Ms:1015.81}},background:{expired:1,failed:0}};
 try{
  const plain=join(folder,"profile.json"),gzip=join(folder,"profile.json.gz");
  await writeEvidence(plain,data);await writeEvidence(gzip,data);
  expect(await readEvidence(plain)).toEqual(data);expect(await readEvidence(gzip)).toEqual(data);
  expect(gunzipSync(await readFile(gzip)).equals(await readFile(plain))).toBe(true);
  await writeEvidence(gzip,{...await readEvidence(gzip),status:"FAIL",error:"SYNTHETIC_FAILURE"});
  expect(await readEvidence(gzip)).toEqual({...data,status:"FAIL",error:"SYNTHETIC_FAILURE"});
 }finally{await rm(folder,{recursive:true,force:true});}
});
