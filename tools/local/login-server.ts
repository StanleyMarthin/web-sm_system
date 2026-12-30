import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { createPool } from "mysql2/promise";
import { createClient } from "redis";
import { assertLocalConfig, type LocalConfig } from "./config";
import { createLocalLoginHandler } from "./login";
import { assertLocalDatabase, assertLocalRedis } from "../schema/runner";

const loginHost=process.env.SMS_LOCAL_LOGIN_HOST??"127.0.0.1";
if(loginHost!=="127.0.0.1"&&(!isIP(loginHost)||! /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/u.test(loginHost)||!Object.values(networkInterfaces()).flat().some(address=>address?.address===loginHost))){
  throw new Error("LOCAL_LOGIN_PRIVATE_INTERFACE_REQUIRED");
}
const config: LocalConfig = JSON.parse(await readFile(resolve(import.meta.dir, "../../.dev/local/config.json"), "utf8"));
assertLocalConfig(config);
const pool = createPool({ host: "127.0.0.1", port: config.mysqlPort, user: "root", password: config.rootPassword, database: "sms_db", connectionLimit: 2 });
const redis = createClient({ url: `redis://127.0.0.1:${config.redisPort}` });
redis.on("error", () => console.error("[local-login] Redis unavailable"));
const connection = await pool.getConnection();
try { await assertLocalDatabase(connection, config); }
finally { connection.release(); }
await redis.connect();
await assertLocalRedis(redis, config);
const handler = createLocalLoginHandler(pool, redis, config.sessionSecret, loginHost);
const server = Bun.serve({ hostname: loginHost, port: 13805, maxRequestBodySize: 16_384,
  fetch: handler, error: () => Response.json({ success: false, message: "Local authentication unavailable", data: {} }, { status: 503 }) });
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await server.stop(true);
  await Promise.all([pool.end(), redis.quit()]);
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
console.log(`[local-login] http://${loginHost}:13805`);
