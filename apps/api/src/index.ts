import { createApiFetchHandler } from "@/app";
import { getApiEnv } from "@/config/env";
import { registerProcessErrorHooks } from "@/observability/process-hooks";
import { assertSessionCryptoKeyConfigured } from "@/services/auth/session.service";
import { getMySqlPool } from "@/db/mysql";
import { getRedisClient } from "@/redis/client";
import { deliverOutboxBatch } from "@/services/transactions/outbox.service";
import { logger } from "@/observability/logger";
import {expireReservationBatch} from "@/services/inventory/reservation-expiry.service";

registerProcessErrorHooks();

const env = getApiEnv();
assertSessionCryptoKeyConfigured(env);

if (typeof Bun === "undefined") {
  throw new Error("Bun runtime is required to start the API server.");
}

const server = Bun.serve({
  hostname: env.API_HOST,
  port: env.API_PORT,
  fetch: createApiFetchHandler(),
});

console.log(`[smsystem-api] listening on http://${server.hostname}:${server.port}`);

let delivering = false;
const outboxTimer = setInterval(async () => {
  if (delivering) return;
  delivering = true;
  try { await expireReservationBatch(getMySqlPool(),env);await deliverOutboxBatch(getMySqlPool(), env, await getRedisClient()); }
  catch (error) { logger.error("outbox delivery failed", { error }); }
  finally { delivering = false; }
}, 1000);
outboxTimer.unref();
