import { expect,test } from "bun:test";
import type { AuthService } from "@/services/auth/auth.service";
import type { WebSession } from "@/services/auth/session.service";
import type { WarehouseService } from "@/services/warehouse/warehouse.service";
import { handleWarehouseItemUpdateRoute } from "@/routes/warehouse/warehouse.routes";
import { ItemLifecycleError } from "@/services/inventory/inventory-item-lifecycle.service";

const command={action:"VERIFY",itemId:"source",expectedVersion:1,operationKey:"verify-test",businessEventKey:"verify-test"};
const session={user:{employeeId:"authenticated-actor",permissions:["WAREHOUSE_STOCK_CARD_MANAGE"]}} as unknown as WebSession;
const auth=(active:WebSession|null)=>({getCurrentSession:async()=>active}) as unknown as AuthService;
const request=(payload:unknown=command)=>new Request("http://localhost/api/warehouse/items",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
const legacy={} as WarehouseService;
test("item lifecycle HTTP binds actor and preserves result contract",async()=>{
  let actorId="";
  const response=await handleWarehouseItemUpdateRoute(request(),auth(session),legacy,{execute:async(_,actor)=>{actorId=actor.employeeId;return{itemId:"source",status:"VERIFIED",version:2,canonicalItemId:null};}});
  expect(response.status).toBe(200);expect(actorId).toBe("authenticated-actor");expect((await response.json()).data.status).toBe("VERIFIED");
});
test("item lifecycle HTTP refuses missing session and master permission before mutation",async()=>{
  let called=false;const lifecycle={execute:async()=>{called=true;throw new Error("must not execute");}};
  expect((await handleWarehouseItemUpdateRoute(request(),auth(null),legacy,lifecycle)).status).toBe(401);
  expect((await handleWarehouseItemUpdateRoute(request(),auth({...session,user:{...session.user,permissions:[]}}),legacy,lifecycle)).status).toBe(403);
  expect(called).toBe(false);
});
test("item lifecycle HTTP rejects payload actor and provides actionable stale-version error",async()=>{
  let called=false;
  const invalid=await handleWarehouseItemUpdateRoute(request({...command,actorId:"forged"}),auth(session),legacy,{execute:async()=>{called=true;throw new Error("must not execute");}});
  expect(invalid.status).toBe(400);expect(called).toBe(false);
  const stale=await handleWarehouseItemUpdateRoute(request(),auth(session),legacy,{execute:async()=>{throw new ItemLifecycleError("ITEM_DOCUMENT_CHANGED");}});
  expect(stale.status).toBe(409);const body=await stale.json();expect(body.errorCode).toBe("ITEM_DOCUMENT_CHANGED");expect(body.message).toContain("Muat ulang");
});

test("item lifecycle HTTP identifies an inactive or missing base unit with a corrective catalog action",async()=>{
 const response=await handleWarehouseItemUpdateRoute(request(),auth(session),legacy,{execute:async()=>{throw new Error("INVENTORY_UOM_NOT_CONFIGURED");}});
 const body=await response.json();expect(response.status).toBe(409);expect(body.errorCode).toBe("INVENTORY_UOM_NOT_CONFIGURED");expect(body.message).toContain("Katalog Gudang");expect(body.message.includes("memerlukan detail dan workflow")).toBe(false);
});
