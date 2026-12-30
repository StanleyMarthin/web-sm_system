import { createClient } from "redis";
import type { Pool } from "mysql2/promise";
import type { LocalConfig } from "../local/config";
import { assertLocalRedis, loadVerifiedLocalPool } from "../schema/runner";
import type { ApprovalRedis } from "../../apps/api/src/services/approval/approval.service";

export async function withVerifiedServices<T>(action: (services: {
  pool: Pool;
  redis: ApprovalRedis & { del(key: string): Promise<number> };
  config: LocalConfig;
}) => Promise<T>): Promise<T> {
  if (process.env.SMS_LOCAL_ACCEPTANCE !== "1") throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
  const { pool, config } = await loadVerifiedLocalPool();
  const redis = createClient({ socket: { host: "127.0.0.1", port: config.redisPort,
    reconnectStrategy: false, connectTimeout: 1_000 }, disableOfflineQueue: true });
  redis.on("error", () => {});
  try {
    await redis.connect();
    await assertLocalRedis(redis, config);
    return await action({ pool, redis: redis as unknown as ApprovalRedis & { del(key: string): Promise<number> }, config });
  } finally {
    try { if (redis.isOpen) await redis.quit(); }
    finally { await pool.end(); }
  }
}
