import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createPool } from "mysql2/promise";
import { createClient } from "redis";
import { assertLocalConfig, createLocalConfig, type LocalConfig } from "./config";
import { seedLocalAdmin } from "./seed";
import { seedSyntheticReferences } from "./synthetic";
import { assertLocalDatabase, localRedisMarker, readLocalSchemaMigrations, runLocalSchemaMigrations } from "../schema/runner";

const root = resolve(import.meta.dir, "../..");
const folder = resolve(root, ".dev/local");
const args = process.argv.slice(2);
if (args.some(arg => !["--prepare-only", "--apply-only"].includes(arg)) || args.length > 1) throw new Error("Use --prepare-only or --apply-only.");
if (process.env.NODE_ENV === "production") throw new Error("Local bootstrap cannot run in production mode.");
await mkdir(folder, { recursive: true, mode: 0o700 });
const path = resolve(folder, "config.json");
let config: LocalConfig;
try {
  config = JSON.parse(await readFile(path, "utf8"));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  config = createLocalConfig();
  await writeFile(path, JSON.stringify(config, null, 2), { mode: 0o600, flag: "wx" });
}
assertLocalConfig(config);
await writeFile(resolve(folder, "mysql.env"), `MYSQL_ROOT_PASSWORD=${config.rootPassword}\nMYSQL_ROOT_HOST=%\n`, { mode: 0o600 });
await chmod(path, 0o600);
await chmod(resolve(folder, "mysql.env"), 0o600);
if (args.includes("--prepare-only")) {
  console.log("Private local configuration prepared; no database connection made.");
  process.exit(0);
}
if (!args.includes("--apply-only")) {
  const compose = Bun.spawn(["docker", "compose", "-p", config.project, "-f", "tools/local/compose.yml", "up", "-d", "--wait", "--wait-timeout", "180"],
    { cwd: root, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if (await compose.exited !== 0) throw new Error("Local database services did not start; existing files and databases were preserved.");
}
const pool = createPool({ host: "127.0.0.1", port: config.mysqlPort, user: "root", password: config.rootPassword, database: "sms_db", connectionLimit: 2 });
try {
  const connection = await pool.getConnection();
  try {
    const identity = await assertLocalDatabase(connection, config, { allowUnbound: true });
    if (!config.serverUuid) {
      config.serverUuid = identity.serverUuid;
      await writeFile(path, JSON.stringify(config, null, 2), { mode: 0o600 });
    }
  } finally { connection.release(); }
  await runLocalSchemaMigrations(pool, config, await readLocalSchemaMigrations());
  const created = await seedLocalAdmin(pool);
  await seedSyntheticReferences(pool);
  const redis = createClient({ url: `redis://127.0.0.1:${config.redisPort}` });
  redis.on("error", () => console.error("[local-bootstrap] Isolated Redis unavailable."));
  try {
    await redis.connect();
    const marker = JSON.stringify({ project: config.project, serverUuid: config.serverUuid });
    const previous = await redis.get(localRedisMarker);
    if (previous && previous !== marker) throw new Error("LOCAL_REDIS_IDENTITY_MISMATCH");
    await redis.set(localRedisMarker, marker, { NX: true });
  } finally { if (redis.isOpen) await redis.quit(); }
  console.log(created ? "Local admin created: username admin / password admin" : "Local setup already exists; account, password and data were preserved.");
  console.log("Run npm run local:start, then open http://127.0.0.1:13000");
} finally {
  await pool.end();
}
