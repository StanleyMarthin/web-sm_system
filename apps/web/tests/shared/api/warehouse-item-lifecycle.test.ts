import { afterEach,expect,mock,test } from "bun:test";
import { searchWarehouseCanonicalItems,updateWarehouseItemLifecycle } from "@/shared/api/warehouse/warehouse";
const original=global.fetch;
afterEach(()=>{global.fetch=original;mock.restore();});
test("canonical item picker asks server for active verified items and preserves unavailable error",async()=>{
  let requested="";
  global.fetch=mock(async input=>{requested=String(input);return Response.json({success:false,message:"Data sementara tidak tersedia"},{status:503});});
  const result=await searchWarehouseCanonicalItems("old alias");
  const url=new URL(requested);expect(url.searchParams.get("search")).toBe("old alias");expect(url.searchParams.getAll("filter")).toEqual(["verificationStatus:eq:VERIFIED","isActive:eq:1"]);
  expect(result.success).toBe(false);if(!result.success)expect(result.message).toBe("Data sementara tidak tersedia");
});
test("item lifecycle retries preserve version and operation identity in the existing item API",async()=>{
  const command={action:"REDIRECT" as const,itemId:"source",canonicalItemId:"target",expectedVersion:3,operationKey:"stable-key",businessEventKey:"stable-event"};
  let sent:unknown;
  global.fetch=mock(async(_,init)=>{sent=JSON.parse(String(init?.body));return Response.json({success:true,message:"Saved",data:{itemId:"source",status:"REDIRECTED",version:4,canonicalItemId:"target"}});});
  const result=await updateWarehouseItemLifecycle(command);expect(sent).toEqual(command);expect(result.success).toBe(true);
  if(result.success)expect(result.result).toEqual({itemId:"source",status:"REDIRECTED",version:4,canonicalItemId:"target"});
});
