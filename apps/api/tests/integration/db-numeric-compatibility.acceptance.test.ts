import { expect, test } from "bun:test";
import type { RowDataPacket } from "mysql2/promise";
import { loadApiEnv } from "@/config/env";
import { createMySqlPool } from "@/db/mysql";
import { localRuntimeEnv } from "../../../../tools/local/config";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;

actual("shared database driver preserves numeric grid counts, unsafe BIGINT and exact quantities", async () => {
  await withVerifiedServices(async ({ config }) => {
    const pool = createMySqlPool(loadApiEnv(localRuntimeEnv(config), "/tmp/smsystem-no-env"));
    try {
      for (const method of ["query", "execute"] as const) {
        const [rows] = await pool[method]<RowDataPacket[]>(`SELECT COUNT(*) total,
          CAST(9007199254740993 AS UNSIGNED) unsafeId,
          CAST(1.000001 AS DECIMAL(18,6)) exactQuantity FROM sms_db.sm_employee`);
        expect(typeof rows[0]!.total).toBe("number");
        expect(Number.isSafeInteger(rows[0]!.total)).toBe(true);
        expect(rows[0]!.unsafeId).toBe("9007199254740993");
        expect(rows[0]!.exactQuantity).toBe("1.000001");
      }
    } finally {
      await pool.end();
    }
  });
});
