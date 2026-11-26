import { describe, expect, it } from "bun:test";
import assert from "node:assert/strict";
import { createPrRequestSchema } from "@smsystem/contracts/pr";
import type { ApiEnv } from "@/config/env";
import { MySqlPrRepository } from "../../../../src/repositories/pr/pr.repo";

function fixture(panelExists = true) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  let commits = 0;
  let rollbacks = 0;
  const connection = {
    beginTransaction: async () => undefined,
    commit: async () => { commits++; },
    rollback: async () => { rollbacks++; },
    release: () => undefined,
    query: async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      if (sql.includes("master_panels")) return [panelExists ? [{ id: 533 }] : []];
      return [[]];
    },
    execute: async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      return [{ affectedRows: 1 }];
    },
  };
  const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase" } as ApiEnv;
  return {
    repository: new MySqlPrRepository(() => ({ getConnection: async () => connection }) as never, env),
    statements,
    get commits() { return commits; },
    get rollbacks() { return rollbacks; },
  };
}

const context = { actorId: "EMP-1", actorName: "Requester", divisionName: "INTERIOR" };
const input = createPrRequestSchema.parse({
  carId: "220S", panelId: 533,
  items: [{ itemName: "Bracket", qty: 1, uom: "pcs" }],
});

describe("PR master panel relation", () => {
  it("accepts a unit master part without a Countdown and saves the header reference", async () => {
    const f = fixture();
    await f.repository.create(context, input);
    const validation = f.statements.find(({ sql }) => sql.includes("master_panels"));
    expect(validation?.sql).toContain("WHERE id = ? AND car_id = ?");
    expect(validation?.params).toEqual([533, "220S"]);
    expect(f.statements.some(({ sql }) => sql.includes("sm_jobdesc_countdown"))).toBe(false);
    const insert = f.statements.find(({ sql }) => sql.includes("INSERT INTO") && sql.includes("pur_pr_header"));
    expect(insert?.params[3]).toBe(533);
    expect(f.commits).toBe(1);
    expect(f.rollbacks).toBe(0);
  });

  it("rejects a missing or cross-unit master part before writing a PR", async () => {
    const f = fixture(false);
    await assert.rejects(f.repository.create(context, input), /UNIT_PANEL_NOT_FOUND/);
    expect(f.statements.some(({ sql }) => sql.includes("INSERT INTO"))).toBe(false);
    expect(f.commits).toBe(0);
    expect(f.rollbacks).toBe(1);
  });

  it("keeps multi-item name-only PRs without inventing a master relation", async () => {
    const f = fixture();
    await f.repository.create(context, { ...input, panelId: null, items: [input.items[0]!, { ...input.items[0]!, itemName: "Bolt" }] });
    expect(f.statements.some(({ sql }) => sql.includes("master_panels"))).toBe(false);
    const insert = f.statements.find(({ sql }) => sql.includes("INSERT INTO") && sql.includes("pur_pr_header"));
    expect(insert?.params[3]).toBe(null);
    expect(f.statements.filter(({ sql }) => sql.includes("INSERT INTO") && sql.includes("pur_pr_items")).length).toBe(2);
  });
});
