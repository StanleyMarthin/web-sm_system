import { describe, expect, it } from "bun:test";
import { MySqlJobPlanRepository } from "../../../../src/repositories/job-plan/job-plan.repo";

const categories = ["MAIN", "ADDITIONAL", "WO", null, undefined] as const;
const rows = categories.map((taskCategory, index) => ({
  value: `CORE-${index}`,
  label: "Additional urgent work",
  carId: "CAR-1",
  panelId: 11,
  divisionId: 10,
  unitName: "Unit A",
  divisionName: "BODY WORK",
  jobName: "Additional urgent work",
  taskCategory,
  targetTotalHours: 4,
  remainingHours: 4,
  availablePlanHours: 4,
  progressPercent: 0,
}));
const actor = {
  employeeId: "EMP-1",
  scope: {
    canViewAllUnits: true,
    canViewAssignedUnits: false,
    divisionIds: [],
    managedDivisionIds: [],
    unitIds: [],
  },
};
const countdownIds = rows.map(({ value }) => value);
const cases = [
  {
    name: "references",
    load: async (repository: MySqlJobPlanRepository) =>
      (await repository.listReferences({ ...actor, mode: "all" })).countdowns,
    values: [],
  },
  {
    name: "references requested by ID",
    load: async (repository: MySqlJobPlanRepository) =>
      (await repository.listReferences({ ...actor, mode: "normal", countdownIds })).countdowns,
    values: countdownIds,
  },
  {
    name: "draft references",
    load: async (repository: MySqlJobPlanRepository) =>
      [...(await repository.listDraftReferences({ ...actor, countdownIds, panelIds: [] })).countdowns.values()],
    values: countdownIds,
  },
  {
    name: "jobdesc options",
    load: (repository: MySqlJobPlanRepository) =>
      repository.listOptions({ ...actor, kind: "jobdesc", unitId: "CAR-1", panelId: 11, divisionId: 10 }),
    values: ["CAR-1", 11, 10],
  },
];

describe("Job Plan Countdown task category metadata", () => {
  for (const { name, load, values } of cases) {
    it(`retains MAIN, ADDITIONAL, WO and nullable metadata in ${name}`, async () => {
      const repository = new MySqlJobPlanRepository(() => ({
        query: async (sql: string) => [sql.includes("jc.id AS value") ? rows : []],
      }) as never);

      const result = await load(repository);

      expect(result.length).toBe(categories.length);
      categories.forEach((taskCategory, index) => {
        expect(result[index]).toMatchObject({ value: rows[index]!.value, taskCategory: taskCategory ?? null });
      });
    });

    it(`selects and groups the stored category in ${name} with the existing binds`, async () => {
      const statements: Array<{ sql: string; values: unknown[] }> = [];
      const repository = new MySqlJobPlanRepository(() => ({
        query: async (sql: string, queryValues: unknown[]) => {
          statements.push({ sql, values: queryValues });
          return [[]];
        },
      }) as never);

      await load(repository);

      const reads = statements.filter(({ sql }) => sql.includes("jc.id AS value"));
      expect(reads.length).toBe(1);
      const read = reads[0]!;
      expect(read.sql).toContain("jc.task_category AS taskCategory");
      expect(read.sql.slice(read.sql.lastIndexOf("GROUP BY"))).toContain("jc.task_category");
      expect(read.values).toEqual(values);
      expect(statements.every(({ sql }) => !/\b(?:INSERT|UPDATE|DELETE)\b/u.test(sql))).toBe(true);
    });
  }
});
