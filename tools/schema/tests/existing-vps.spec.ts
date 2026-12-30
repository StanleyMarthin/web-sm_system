import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { executePlan, originalUuid, prerequisite } from "../existing-vps";

describe("existing VPS structure migration safeguards", () => {
  const schema = readFileSync(new URL("../../local/schema.sql", import.meta.url), "utf8");
  test("uses only the two existing Warehouse compatibility definitions", () => {
    for (const table of ["wh_stock_adjustments", "wh_stock_opname"] as const) {
      const step = prerequisite(schema, table);
      expect(step.sql.startsWith(`CREATE TABLE sms_warehouse.${table} (`)).toBe(true);
      expect(step.sql).not.toMatch(/sms_local_setup|INSERT|TRUNCATE|DROP|FOREIGN_KEY_CHECKS/u);
      expect(step.precondition).toContain("COUNT(*)=0");
      expect(step.postcondition).toContain("COUNT(*)=1");
    }
  });
  test("rejects a missing or tampered prerequisite definition", () => {
    expect(() => prerequisite("", "wh_stock_adjustments")).toThrow("EXISTING_COMPATIBILITY_DDL_MISSING");
    expect(() => prerequisite(schema.replace("CREATE TABLE IF NOT EXISTS `wh_stock_adjustments` (", "CREATE TABLE IF NOT EXISTS `wh_stock_adjustments` (\n DROP TABLE dangerous,"), "wh_stock_adjustments")).toThrow("UNSAFE_COMPATIBILITY_DDL");
  });
  test("cannot treat the original database as a disposable rehearsal", async () => {
    const plan = { targetUuid: originalUuid, backupSha256: "a".repeat(64), steps: [], originalDdl: {}, columns: {} };
    await expect(executePlan(plan, "b".repeat(64), "rehearsal", originalUuid, "/missing/result.json")).rejects.toThrow("EXPLICIT_TARGET_IDENTITY_REQUIRED");
    await expect(executePlan(plan, "b".repeat(64), "original", "e8490670-ef00-11f1-90c8-4c3b429c478d", "/missing/result.json")).rejects.toThrow("EXPLICIT_TARGET_IDENTITY_REQUIRED");
  });
});
