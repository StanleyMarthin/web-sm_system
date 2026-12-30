import { describe,it,expect } from "bun:test";
import type { AuthService } from "@/services/auth/auth.service";
import type { PurchaseService } from "@/services/purchase/purchase.service";
import type { WebSession } from "@/services/auth/session.service";
import { handlePurchaseRoute } from "@/routes/purchase/purchase.routes";
import { PurchaseError } from "@/services/purchase/purchase-policy";
const session={user:{employeeId:"SESSION-ACTOR",permissions:["PURCHASE_VIEW"]}} as unknown as WebSession;
const auth=(value:WebSession|null)=>({getCurrentSession:async()=>value}) as unknown as AuthService;

describe("Purchase route contract",()=>{
  it("requires authenticated session before invoking command owner",async()=>{
    let called=false;const service={execute:async()=>{called=true;}} as unknown as PurchaseService;
    const response=await handlePurchaseRoute(new Request("http://localhost/api/purchase/commands",{method:"POST"}),auth(null),service);
    expect(response.status).toBe(401);expect(called).toBe(false);
  });
  it("binds actor to session and preserves both retry identities",async()=>{
    let actorId="",businessKey="";
    const service={execute:async(actor:{employeeId:string},command:{businessEventKey:string})=>{actorId=actor.employeeId;businessKey=command.businessEventKey;return{id:"vendor-id",status:"ACTIVE"};}} as unknown as PurchaseService;
    const response=await handlePurchaseRoute(new Request("http://localhost/api/purchase/commands",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({type:"vendor.save",operationKey:"request-key",businessEventKey:"stable-event",code:"V1",name:"Vendor",active:true})}),auth(session),service);
    expect(response.status).toBe(200);expect(actorId).toBe("SESSION-ACTOR");expect(businessKey).toBe("stable-event");
    expect((await response.json()).data.id).toBe("vendor-id");
  });
  it("preserves forbidden and unavailable responses rather than empty success",async()=>{
    for(const [error,status,code] of [[new PurchaseError("FORBIDDEN",403),403,"FORBIDDEN"],[new Error("connection unavailable"),503,"PURCHASE_UNAVAILABLE"]] as const){
      const service={workspace:async()=>{throw error;}} as unknown as PurchaseService;
      const response=await handlePurchaseRoute(new Request("http://localhost/api/purchase?section=orders"),auth(session),service);
      expect(response.status).toBe(status);expect((await response.json()).errorCode).toBe(code);
    }
  });
});
