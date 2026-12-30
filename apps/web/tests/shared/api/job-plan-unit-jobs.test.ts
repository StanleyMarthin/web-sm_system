import {afterEach, expect, test} from "bun:test";
import {fetchJobPlanUnitJobs,saveJobPlanDraft,createJobPlanAdditionalCountdown} from "../../../shared/api/job-plan/job-plan";
const originalFetch=globalThis.fetch;
afterEach(()=>{globalThis.fetch=originalFetch;});
test("unit job search uses each persisted panel and keeps division scope",async()=>{
 const requests:URL[]=[];
 globalThis.fetch=(async(input)=>{const url=new URL(String(input),"http://localhost");requests.push(url);const id=url.searchParams.get("panelId");return Response.json({success:true,message:"ok",data:[{value:`CORE-${id}`,label:`Job ${id}`}]});}) as typeof fetch;
 const result=await fetchJobPlanUnitJobs({unitId:"TEST-UNIT-ALL",divisionId:7},[10,11,10]);
 expect(result.success).toBe(true);expect(result.data).toHaveLength(2);
 expect(requests.map(r=>r.searchParams.get("panelId"))).toEqual(["10","11"]);
 expect(requests.every(r=>r.searchParams.get("divisionId")==="7"&&r.searchParams.get("unitId")==="TEST-UNIT-ALL")).toBe(true);
});
test("unit search reports permission failure instead of presenting partial results as complete",async()=>{
 globalThis.fetch=(async(input)=>new URL(String(input),"http://localhost").searchParams.get("panelId")==="12"?Response.json({success:false,message:"Tidak diizinkan"},{status:403}):Response.json({success:true,message:"ok",data:[]})) as typeof fetch;
 const result=await fetchJobPlanUnitJobs({unitId:"TEST-UNIT-DENIED",divisionId:7},[12,13]);
 expect(result.success).toBe(false);expect(result.data).toEqual([]);
});

test("network failure returns an actionable save error so the form can be retried",async()=>{
 globalThis.fetch=(async()=>{throw new TypeError("Failed to fetch")}) as typeof fetch;
 await expect(saveJobPlanDraft({replaceItems:false,items:[]})).resolves.toMatchObject({success:false});
 await expect(createJobPlanAdditionalCountdown({} as never)).resolves.toMatchObject({success:false});
});
