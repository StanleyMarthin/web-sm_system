import {randomUUID} from "node:crypto";
import {resolve} from "node:path";
import {expect,test} from "bun:test";
import {openPhase4Target} from "./environment";
import {localRuntimeEnv} from "../../local/config";
import {assertLocalRedis} from "../../schema/runner";
import {loadApiEnv} from "../../../apps/api/src/config/env";
import {getRedisClient,resetRedisClientForTests} from "../../../apps/api/src/redis/client";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
actual("Phase4 global middleware Redis uses the verified Unix socket rather than main development TCP",async()=>{
 const target=await openPhase4Target(),key=`phase4:isolation:${randomUUID()}`;
 try{
  const env=loadApiEnv({...localRuntimeEnv(target.target.config),REDIS_HOST:"192.0.2.1",REDIS_PORT:"1",REDIS_SOCKET_PATH:resolve(target.target.folder,"socket/redis.sock")},"/tmp/smsystem-phase4-no-env");
  const client=await getRedisClient(env);await assertLocalRedis(client,target.target.config);
  await client.set(key,"verified-isolated-socket",{EX:60});expect(await target.redis.get(key)).toBe("verified-isolated-socket");
 }finally{await target.redis.del(key);await resetRedisClientForTests();await target.redis.quit();await target.pool.end();}
});
