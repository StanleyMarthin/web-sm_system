import { afterEach, expect, mock, test } from "bun:test";
import { fetchPurchaseWorkspace,executePurchaseCommand,PurchaseRequestError } from "@/shared/api/purchase/purchase";
import { ApprovalRequestError, fetchApprovalRun } from "@/shared/api/approval/approval";

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; mock.restore(); });

test("Purchase asks the server for the requested data page and preserves unavailable as an error", async () => {
  let requested = "";
  global.fetch = mock(async input => { requested = String(input); return Response.json({ success: false, message: "Unavailable" }, { status: 503 }); });
  const result = await fetchPurchaseWorkspace("synthetic-cookie", "orders", { offset: 200, limit: 100 });
  expect(new URL(requested).searchParams.get("offset")).toBe("200");
  expect(new URL(requested).searchParams.get("limit")).toBe("100");
  expect(result.status).toBe(503);
  expect(result.data).toBeNull();
  expect(result.message).toBe("Unavailable");
});

test("approval denial remains distinguishable from runtime unavailability", async () => {
  global.fetch = mock(async () => Response.json({ success: false, message: "Forbidden", errorCode: "APPROVAL_READ_FORBIDDEN" }, { status: 403 }));
  try { await fetchApprovalRun("synthetic-run"); throw new Error("denial missing"); }
  catch (cause) {
    expect(cause instanceof ApprovalRequestError).toBe(true);
    expect((cause as ApprovalRequestError).status).toBe(403);
  }
});


test("Purchase queue is requested from the server, not inferred from a partial data page",async()=>{
 let url="";global.fetch=mock(async input=>{url=String(input);return Response.json({success:true,data:{rows:[]}});});
 await fetchPurchaseWorkspace("synthetic-cookie","requests",{offset:0,limit:100},"mine");
 expect(new URL(url).searchParams.get("queue")).toBe("mine");
});
test("Purchase filters and sorting reach the server with the requested page instead of narrowing loaded rows",async()=>{
 let url="";global.fetch=mock(async input=>{url=String(input);return Response.json({success:true,data:{rows:[]}});});
 await fetchPurchaseWorkspace("synthetic-cookie","orders",{offset:50,limit:25,search:"PO %_ literal",status:"PURCHASED",sortBy:"updatedAt",sortDirection:"asc"});
 const query=new URL(url).searchParams;
 expect(query.get("search")).toBe("PO %_ literal");expect(query.get("status")).toBe("PURCHASED");expect(query.get("sortBy")).toBe("updatedAt");expect(query.get("sortDirection")).toBe("asc");expect(query.get("offset")).toBe("50");
});
for(const [code,message] of [["DOCUMENT_VERSION_CONFLICT","muat ulang"],["VENDOR_CAPABILITY_REQUIRED","menyediakan barang atau menyediakan jasa"],["RETURN_VENDOR_MISMATCH","retur terpisah"],["INVENTORY_UOM_NOT_CONFIGURED","Satuan dasar"],["INVENTORY_UOM_FRACTION_FORBIDDEN","jumlah bulat"],["INVENTORY_FUTURE_POSTING","belum terjadi"],["INVENTORY_LATE_POSTING_REQUIRES_RECONCILIATION","rekonsiliasi"]])test(`Purchase error ${code} preserves status and offers a useful next action`,async()=>{
 global.fetch=mock(async()=>Response.json({success:false,errorCode:code,message:code},{status:409}));
 try{await executePurchaseCommand({type:"vendor.save",operationKey:"synthetic-operation",businessEventKey:"synthetic-business",code:"SYN",name:"Synthetic",active:true});throw new Error("missing error");}
 catch(error){expect(error).toBeInstanceOf(PurchaseRequestError);expect((error as PurchaseRequestError).status).toBe(409);expect((error as Error).message).toContain(message!);expect((error as Error).message).not.toContain(code!);}
});

test("Purchase distinguishes a definitive domain rejection from an uncertain commit response",async()=>{
 const command={type:"vendor.save",operationKey:"synthetic-retry",businessEventKey:"synthetic-business",code:"SYN",name:"Synthetic",active:true} as const;
 for(const status of [503,408,200]){
  const requests:string[]=[];
  global.fetch=mock(async(_url,init)=>{requests.push(String(init?.body));return new Response("unreadable response",{status});});
  for(let attempt=0;attempt<2;attempt++){
   try{await executePurchaseCommand(command);throw new Error("Expected uncertain response");}
   catch(cause){expect(cause).toBeInstanceOf(PurchaseRequestError);expect((cause as PurchaseRequestError).resultUncertain).toBe(true);}
  }
  expect(requests[0]).toBe(requests[1]);expect(JSON.parse(requests[0]!).operationKey).toBe("synthetic-retry");
 }
 for(const status of [400,401,403,409])expect(new PurchaseRequestError("Conflict",status,"SYNTHETIC").resultUncertain).toBe(false);
});

test("information completion errors explain both Hunting and price-check requests",async()=>{
 const command={type:"request.complete-information",operationKey:"synthetic-information",businessEventKey:"synthetic-information-event",prItemId:"synthetic-pr-item",expectedVersion:1,notes:"Synthetic search result"} as const;
 for(const code of ["PR_PRICE_CHECK_RESULT_REQUIRED","PR_PRICE_CHECK_REQUIRED"]){
  global.fetch=mock(async()=>Response.json({success:false,errorCode:code},{status:409}));
  let failure:unknown;
  try{await executePurchaseCommand(command);}catch(error){failure=error;}
  expect(failure).toBeInstanceOf(PurchaseRequestError);
  expect((failure as Error).message).toContain("pencarian barang atau cek harga");
  expect((failure as PurchaseRequestError).resultUncertain).toBe(false);
 }
});
