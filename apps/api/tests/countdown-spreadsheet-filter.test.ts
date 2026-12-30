import { expect, test } from "bun:test";
import { gridFilterSchema, gridQueryStateSchema } from "@smsystem/contracts/grid";
import { CountdownRepository } from "@/repositories/countdown/countdown.repo";
import { handleCountdownListRoute } from "@/routes/countdown/countdown.routes";
import { permissionCodes } from "@smsystem/permissions";

const scope = { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [12], managedDivisionIds: [], unitIds: [] };
function fixture() {
  const queries: { sql: string; params: unknown[] }[] = [];
  const repo = new CountdownRepository(() => ({ query: async (sql: string, params: unknown[]) => {
    queries.push({ sql, params });
    if (sql.includes("SELECT DISTINCT")) return [[{ value: "JAKA" }, { value: "HARIS" }]];
    return sql.includes("COUNT(*) AS total") ? [[{ total: 0 }]] : [[]];
  } }) as never);
  return { repo, queries };
}
test("set payload validates arrays, blanks and empty selection without widening normal text inputs", () => {
  for (const values of [[], [""], ["JAKA", "HARIS"], ["A".repeat(255)]]) expect(gridFilterSchema.safeParse({ field: "picName", operator: "in", value: JSON.stringify(values) }).success).toBe(true);
  for (const value of ["not JSON", "{}", "[1]", JSON.stringify(Array(1001).fill("A"))]) expect(gridFilterSchema.safeParse({ field: "picName", operator: "in", value }).success).toBe(false);
  expect(gridFilterSchema.safeParse({ field: "picName", operator: "contains", value: "A".repeat(101) }).success).toBe(false);
});
test("server combines selected values within a column and keeps scope and other column filters", async () => {
  const { repo, queries } = fixture();
  await repo.findCountdownBoard({ employeeId: "KD", scope, query: gridQueryStateSchema.parse({ filters: [
    { field: "picName", operator: "in", value: JSON.stringify(["JAKA", "HARIS"]) },
    { field: "panelName", operator: "notIn", value: JSON.stringify(["", "RH' OR 1=1 --"]) },
  ] }) as never });
  const q = queries[0]; expect(q.sql).toContain("IN (?, ?)"); expect(q.sql).toContain("NOT IN (?, ?)");
  expect(q.params).toContain("JAKA"); expect(q.params).toContain("HARIS"); expect(q.params).toContain("");
  expect(q.params).toContain("RH' OR 1=1 --"); expect(q.sql).not.toContain("RH' OR"); expect(q.params).toContain(12);
});
test("empty selection returns no rows", async () => {
  const { repo, queries } = fixture();
  await repo.findCountdownBoard({ employeeId: "KD", scope, query: gridQueryStateSchema.parse({ filters: [{ field: "picName", operator: "in", value: "[]" }] }) as never });
  expect(queries[0].sql).toContain("1 = 0");
});
test("distinct choices retain unit/division scope and the requested context", async () => {
  const { repo, queries } = fixture();
  const result = await repo.findCountdownFilterValues({ employeeId: "KD", scope, field: "picName", valueSearch: "50%_", query: gridQueryStateSchema.parse({ filters: [
    { field: "unitId", operator: "eq", value: "CAR-1" }, { field: "status", operator: "eq", value: "PROSES" },
  ] }) as never });
  expect(result.values).toEqual([{ value: "JAKA", label: "JAKA" }, { value: "HARIS", label: "HARIS" }]);
  expect(queries[0].params).toContain("CAR-1"); expect(queries[0].params).toContain(12);
  expect(queries[0].params).toContain("PROSES"); expect(queries[0].params).toContain("%50!%!_%");
  expect(queries[0].sql).not.toContain("LIMIT"); expect(queries[0].sql).not.toContain("OFFSET");
  await expect(repo.findCountdownFilterValues({ employeeId: "KD", scope, field: "id;DROP TABLE cars", valueSearch: "", query: gridQueryStateSchema.parse({}) as never })).rejects.toThrow("INVALID_FILTER_FIELD");
});
test("facet route uses the existing view permission and rejects malformed selection instead of silently clearing it", async () => {
  let calls = 0;
  const service = { filterValues: async () => { calls++; return { values: [], hasMore: false }; } } as never;
  const auth = (permissions: string[]) => ({ getCurrentSession: async () => ({ user: { employeeId: "KD", permissions, scope } }) }) as never;
  expect((await handleCountdownListRoute(new Request("http://local/api/countdown?filterValues=picName"), auth([]), service)).status).toBe(403);
  expect((await handleCountdownListRoute(new Request("http://local/api/countdown?filterValues=picName&filter=picName:in:nope"), auth([permissionCodes.viewCountdown]), service)).status).toBe(400);
  expect((await handleCountdownListRoute(new Request("http://local/api/countdown?filterValues=picName"), auth([permissionCodes.viewCountdown]), service)).status).toBe(200);
  expect(calls).toBe(1);
});


test("value list includes every distinct value without limiting it to one data page", async () => {
  const names = Array.from({ length: 425 }, (_, i) => ({ value: `PANEL ${i + 1}` }));
  const queries: string[] = [];
  const repo = new CountdownRepository(() => ({ query: async (sql: string) => { queries.push(sql); return [names]; } }) as never);
  const result = await repo.findCountdownFilterValues({ employeeId: "KD", scope, field: "panelName", valueSearch: "", query: gridQueryStateSchema.parse({ page: 9, limit: 10 }) as never });
  expect(result.values.length).toBe(425);
  expect(result.values[424]).toEqual({ value: "PANEL 425", label: "PANEL 425" });
  expect(queries[0]).not.toContain("LIMIT");
  expect(queries[0]).not.toContain("OFFSET");
});

test("prototype property names fail closed before SQL for both value and row filters", async () => {
  const { repo, queries } = fixture();
  for (const field of ["__proto__", "constructor", "toString"]) {
    await expect(repo.findCountdownFilterValues({ employeeId: "KD", scope, field, valueSearch: "", query: gridQueryStateSchema.parse({}) as never })).rejects.toThrow("INVALID_FILTER_FIELD");
    await expect(repo.findCountdownBoard({ employeeId: "KD", scope, query: gridQueryStateSchema.parse({ filters: [{field, operator: "in", value: '["X"]'}] }) as never })).rejects.toThrow("INVALID_FILTER_FIELD");
  }
  expect(queries.length).toBe(0);
});
