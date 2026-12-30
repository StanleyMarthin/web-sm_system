import {test,expect} from "bun:test";
import {rejects} from "node:assert/strict";
import {cancelPrRequestSchema} from "@smsystem/contracts/pr";
import {cancelVendorRequestSchema} from "@smsystem/contracts/vendor";
import type {AuthUser} from "@smsystem/contracts/auth";
import type {ApiEnv} from "@/config/env";
import type {AuthService} from "@/services/auth/auth.service";
import type {WebSession} from "@/services/auth/session.service";
import type {PrService} from "@/services/pr/pr.service";
import type {VendorService} from "@/services/vendor/vendor.service";
import {cancelProcurementRequest} from "@/services/purchase/request-cancellation";
import {PurchaseError} from "@/services/purchase/purchase-policy";
import {handlePrCancelRoute} from "@/routes/pr/pr.routes";
import {handleVendorCancelRoute} from "@/routes/vendor/vendor.routes";

const actor={employeeId:"SYN-CANCEL-ACTOR",permissions:["PR_ORDER","VENDOR_UPDATE_STATUS"]} as AuthUser;
const session:WebSession={user:actor,sessionId:"synthetic",sessionKey:"synthetic",employeeId:actor.employeeId,refreshToken:"synthetic",mobileSessionKey:"synthetic",deviceId:"synthetic",createdAt:"2026-12-01T00:00:00.000Z"};
const auth=(current:WebSession|null):AuthService=>({getCurrentSession:async()=>current,getCurrentUser:async()=>current?.user??null,getCurrentPermissions:async()=>current?.user.permissions??null,logout:async()=>[],login:async()=>{throw Error("UNUSED_SYNTHETIC_LOGIN");},refresh:async()=>{throw Error("UNUSED_SYNTHETIC_REFRESH");}});
const request=(body:unknown)=>new Request("http://localhost/api/pr/id/cancel",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify(body)});

test("cancel contracts retain legacy reason-only input and validate stable identity/version without accepting a payload actor",()=>{
 for(const schema of [cancelPrRequestSchema,cancelVendorRequestSchema]){
  expect(schema.parse({reason:"Kebutuhan tidak dilanjutkan"})).toEqual({reason:"Kebutuhan tidak dilanjutkan"});
  expect(schema.parse({reason:"Alasan",operationKey:"stable-request",businessEventKey:"stable-event",expectedVersion:2,userId:"forged"})).toEqual({reason:"Alasan",operationKey:"stable-request",businessEventKey:"stable-event",expectedVersion:2});
  for(const input of [{reason:" "},{reason:"Alasan",expectedVersion:0},{reason:"Alasan",operationKey:""}])expect(schema.safeParse(input).success).toBe(false);
 }
});
test("direct canonical cancellation without an authenticated actor fails before any database access",async()=>{
 let acquired=0;const pool={getConnection:async()=>{acquired++;throw Error("MUST_NOT_QUERY");}};
 await rejects(cancelProcurementRequest(pool as never,{} as ApiEnv,"PR","id","Alasan"),/REQUEST_CANCEL_FORBIDDEN/u);
 expect(acquired).toBe(0);
});
test("PR and WOV cancel routes bind session actor, preserve idempotency fields and expose helpful dependency/auth errors",async()=>{
 for(const type of ["PR","WOV"] as const){
  let called=0,received:unknown;
  const service={async cancel(current:WebSession,id:string,input:unknown){called++;received={actorId:current.user.employeeId,id,input};return type==="PR"?{prId:id,status:"CANCELLED",accTracking:"PENDING_ADV"}:{wovId:id,status:"CANCELLED",accTracking:"PENDING_ADV"};}};
  const invoke=(a:AuthService,s=service)=>type==="PR"?handlePrCancelRoute(request({reason:"Alasan",operationKey:"stable-request",businessEventKey:"stable-event",expectedVersion:2,userId:"forged"}),"id",a,s as PrService):handleVendorCancelRoute(request({reason:"Alasan",operationKey:"stable-request",businessEventKey:"stable-event",expectedVersion:2,userId:"forged"}),"id",a,s as VendorService);
  expect((await invoke(auth(null))).status).toBe(401);
  expect((await invoke(auth({...session,user:{...actor,permissions:[]}}))).status).toBe(403);expect(called).toBe(0);
  expect((await invoke(auth(session))).status).toBe(200);expect(received).toEqual({actorId:actor.employeeId,id:"id",input:{reason:"Alasan",operationKey:"stable-request",businessEventKey:"stable-event",expectedVersion:2}});
  const denied=await invoke(auth(session),{async cancel(){throw new PurchaseError("REQUEST_CANCEL_DEPENDENCY");}});
  expect(denied.status).toBe(409);const payload=await denied.json();expect(payload.errorCode).toBe("REQUEST_CANCEL_DEPENDENCY");expect(payload.message.includes("petugas yang berwenang")).toBe(true);
 }
});
