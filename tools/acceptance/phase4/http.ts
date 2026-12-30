import {resolve} from "node:path";
import type {Pool} from "mysql2/promise";
import type {RedisClientType} from "redis";
import type {openPhase4Target} from "./environment";
import type {Dataset} from "./profile";
import {fixtureId,phase4ReadVariant} from "./profile";
import {readPreparedDataset} from "./prepare";
import {localRuntimeEnv} from "../../local/config";
import {createInventoryFixture} from "../inventory-fixture";
import {randomUUID} from "node:crypto";

export async function startPhase4Http(services:Awaited<ReturnType<typeof openPhase4Target>>,pool:Pool,dataset:Dataset,users=25){
 if(![25,50,100].includes(users))throw new Error("PHASE4_USER_COUNT_INVALID");
 const isolated=localRuntimeEnv(services.target.config);
 Object.assign(process.env,isolated,{DB_SOCKET_PATH:resolve(services.target.folder,"socket/mysql.sock"),REDIS_SOCKET_PATH:resolve(services.target.folder,"socket/redis.sock"),LOG_LEVEL:"error",JOB_PLAN_RUNTIME_BASE_URL:""});
 const {loadApiEnv,resetApiEnvForTests}=await import("../../../apps/api/src/config/env");resetApiEnvForTests();
 const env=loadApiEnv(process.env,"/tmp/smsystem-phase4-no-env");
 const {getRedisClient,resetRedisClientForTests}=await import("../../../apps/api/src/redis/client");
 const {assertLocalRedis}=await import("../../schema/runner");
 await assertLocalRedis(await getRedisClient(env),services.target.config);
 const {RedisSessionStore}=await import("../../../apps/api/src/services/auth/session.service");
 const {DefaultAuthService}=await import("../../../apps/api/src/services/auth/auth.service");
 const {MySqlAuthContextRepository}=await import("../../../apps/api/src/repositories/auth-context/auth-context.repo");
 const {MySqlAuditRepository}=await import("../../../apps/api/src/repositories/audit/audit.repo");
 const {DefaultAuditService}=await import("../../../apps/api/src/services/audit/audit.service");
 const {HttpSmLoginAdapter}=await import("../../../apps/api/src/services/auth/sm-login.adapter");
 const {DefaultInventoryService}=await import("../../../apps/api/src/services/inventory/inventory.service");
 const {PurchaseService}=await import("../../../apps/api/src/services/purchase/purchase.service");
 const {ApprovalCoordinator}=await import("../../../apps/api/src/services/approval/approval.service");
 const {createPurchaseApprovalAdapters}=await import("../../../apps/api/src/services/purchase/purchase-approval");
 const {createApiFetchHandler}=await import("../../../apps/api/src/app");
 const prepared=await readPreparedDataset(services.target.folder,dataset);
 const context=new MySqlAuthContextRepository(()=>pool),actor=await context.findByEmployeeId(prepared.seed.actorId);
 if(!actor)throw new Error("PHASE4_HTTP_ACTOR_REQUIRED");
 const store=new RedisSessionStore(async()=>services.redis as unknown as RedisClientType,env);
 const auth=new DefaultAuthService(new HttpSmLoginAdapter(),context,store,new DefaultAuditService(new MySqlAuditRepository(()=>pool,env)));
 const inventory=new DefaultInventoryService(pool,env),purchase=new PurchaseService(pool,env);
 const approvals=new ApprovalCoordinator({...createPurchaseApprovalAdapters(env),...inventory.approvalAdapters()},pool,async()=>services.redis as never,env);
 const credentials:Array<{session:Awaited<ReturnType<typeof store.createSession>>;headers:{authorization:string;"x-sm-device-id":string}}>=[];
 for(let index=0;index<users;index++){
  const id=`PH4-USER-${index}`;
  await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) SELECT ?,?,'SYNTHETIC-NO-LOGIN',role_id,division_id,1 FROM sms_db.sm_employee WHERE employee_id=? ON DUPLICATE KEY UPDATE full_name=VALUES(full_name)",[id,`Synthetic Phase4 user ${index}`,actor.employeeId]);
  const user=await context.findByEmployeeId(id);if(!user)throw new Error("PHASE4_HTTP_USER_REQUIRED");
  const deviceId=`phase4-${randomUUID()}`,session=await store.createSession({user,deviceId,refreshToken:randomUUID(),mobileSessionKey:`phase4:${randomUUID()}`,userAgent:"Synthetic Phase4 benchmark",ipAddress:"127.0.0.1"});
  const cookie=store.buildLoginCookies(session).find(value=>value.startsWith("sm_session="));if(!cookie)throw new Error("PHASE4_SESSION_COOKIE_REQUIRED");
  const token=decodeURIComponent(cookie.split(";")[0]!.slice("sm_session=".length));credentials.push({session,headers:{authorization:`Bearer ${token}`,"x-sm-device-id":deviceId}});
 }
 const handler=createApiFetchHandler({authService:auth,inventoryService:inventory,purchaseService:purchase,approvalCoordinator:approvals});
 const serverOptions={hostname:"127.0.0.1",port:0,fetch:handler,idleTimeout:120};
 const server=Bun.serve(serverOptions),baseUrl=`http://127.0.0.1:${server.port}`;
 const reportPeriod="from=2026-01-01T00%3A00%3A00.000Z&to=2027-01-01T00%3A00%3A00.000Z&limit=25";
 const q01Search:Record<string,string>={"Q01.exact":"PH4-SKU-00000001","Q01.partNumber":"PH4-PN-00000002","Q01.prefix":"Phase4 part 000000","Q01.alias":"PH4 alias 000000","Q01.missing":"missing-phase4-sku"};
 const endpoints=[
  {group:"Q01",path:(n:number)=>{const variant=phase4ReadVariant("Q01",n);return variant==="Q01.availability"?`/api/inventory/references?reference=positions&limit=25&parentId=${fixtureId(2,1)}`:`/api/inventory/references?reference=items&limit=25&search=${encodeURIComponent(q01Search[variant]!)}`;}},
  {group:"Q02",path:()=>"/api/inventory/stock-cards?limit=25"},
  {group:"Q03",path:()=>"/api/inventory/requests?limit=25&sortBy=createdAt&sortDirection=desc"},
  {group:"Q04",path:()=>"/api/inventory/loans?limit=25"},
  {group:"Q05",path:()=>"/api/purchase?section=assignments&limit=25"},
  {group:"Q06",path:()=>"/api/purchase?section=orders&limit=25"},
  {group:"Q07",path:()=>"/api/purchase?section=wov&limit=25"},
  {group:"Q08",path:()=>`/api/inventory/reports?report=material&${reportPeriod}`},
  {group:"Q09",path:(n:number)=>n%3===0?`/api/inventory/reports?report=positions&${reportPeriod}&itemId=${fixtureId(2,1)}`:n%3===1?"/api/inventory/replenishment?limit=25":"/api/inventory/counts?limit=25"},
 ];
 const fixture=await createInventoryFixture(pool,"1000.000001");
 const request=async(path:string,body?:unknown,worker=0)=>{
  const response=await fetch(`${baseUrl}${path}`,{method:body?"POST":"GET",headers:{...credentials[worker%credentials.length]!.headers,...(body?{"content-type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(120_000),redirect:"error"});
  const payload=await response.json() as {success?:boolean;errorCode?:string;data?:unknown};
  if(!response.ok||payload.success===false)throw new Error(`PHASE4_HTTP_${response.status}_${payload.errorCode??"FAILED"}`);
  return payload;
 };
 const write=async(worker:number,iteration:number,receiving=false)=>{
  const key=`phase4:${randomUUID()}`;
  const path=receiving?"/api/purchase/commands":"/api/inventory/commands";
  const input=receiving?{type:"receipt.create",operationKey:key,businessEventKey:key,poId:prepared.scenarios.receiving.poId,items:[{...prepared.scenarios.receiving,poId:undefined,qty:"0.000001",custodianPartyId:null,conditionCode:"GOOD",discrepancyNotes:"Synthetic Phase4 partial receipt load"}]}:{action:"POST",operationKey:key,businessEventKey:key,movementType:"TRANSFER",reason:"Synthetic Phase4 canonical inventory transfer",items:[{itemId:fixture.itemId,sourceBalanceId:fixture.firstBalanceId,destination:fixture.second,quantity:"0.000001"},{itemId:fixture.itemId,sourceBalanceId:fixture.secondBalanceId,destination:fixture.first,quantity:"0.000001"}]};
  const first=await request(path,input,worker);
  if((worker+iteration)%20===0){const replay=await request(path,{...input,operationKey:`phase4-retry:${randomUUID()}`},worker);if(JSON.stringify(first.data)!==JSON.stringify(replay.data))throw new Error("PHASE4_HTTP_REPLAY_MISMATCH");}
 };
 return {env,actor,endpoints,request,write,users:credentials.length,async close(){await server.stop(true);await Promise.all(credentials.map(credential=>store.deleteSessionByKey(credential.session.sessionKey)));await resetRedisClientForTests();}};
}
