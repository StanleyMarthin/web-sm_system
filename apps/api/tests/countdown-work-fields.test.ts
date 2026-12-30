import { expect, test } from "bun:test";
import { countdownCreateRequestSchema, countdownUpdateRequestSchema } from "@smsystem/contracts/countdown";
import { CountdownRepository } from "@/repositories/countdown/countdown.repo";

const scope = { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
const input = { carId: "CAR", divisionId: 12, panelId: 10, jobTypeId: "JOB", targetHoursInitial: 3,
  deadlineDate: "2026-12-31", workDescription: "Ratakan bagian ujung", keterangan: "Menunggu bahan",
  workSteps: [{ instruction: "Periksa bentuk" }, { instruction: "Ratakan busa" }] };

test("work descriptions and steps are distinct from master identity and member notes", () => {
  expect(countdownCreateRequestSchema.parse(input)).toEqual(input);
  expect(countdownUpdateRequestSchema.parse({ workDescription: null, workSteps: [] })).toEqual({ workDescription: null, workSteps: [] });
  expect(countdownCreateRequestSchema.safeParse({ ...input, workSteps: [{ instruction: "  " }] }).success).toBe(false);
});

function fixture(failStep = false) {
  const writes: Array<{ sql: string; values: unknown[] }> = [];
  let committed = 0; let rolledBack = 0;
  const connection = { beginTransaction: async () => {}, release() {},
    commit: async () => { committed++; }, rollback: async () => { rolledBack++; },
    query: async (sql: string) => {
      if (sql.includes("FROM cars")) return [[{ id: "CAR", status: "PLAN" }]];
      if (sql.includes("FROM sm_divisi")) return [[{ id: 12, parentId: null, parent_id: null }]];
      return [[{ id: "JOB" }]];
    },
    execute: async (sql: string, values: unknown[]) => {
      writes.push({ sql, values });
      if (failStep && sql.includes("INSERT INTO sm_countdown_work_steps") && values[1] === 2) throw Error("STEP_WRITE_FAILED");
      return [{ affectedRows: 1 }];
    },
  };
  const repository = new CountdownRepository(() => ({ getConnection: async () => connection }) as never);
  repository.findCountdownDetail = async () => ({ countdownId: "CREATED" }) as never;
  return { repository, writes, state: () => ({ committed, rolledBack }) };
}

test("create stores the description and ordered steps in the Countdown transaction", async () => {
  const f = fixture();
  await f.repository.createCountdown({ employeeId: "KD", scope }, input);
  const insert = f.writes.find(write => write.sql.includes("INSERT INTO sm_jobdesc_countdown"))!;
  expect(insert.sql).toContain("work_description");
  expect(insert.sql).not.toContain("section_name");
  expect(insert.values[8]).toBe(input.workDescription);
  expect(insert.values.at(-1)).toBe(input.keterangan);
  const steps = f.writes.filter(write => write.sql.includes("INSERT INTO sm_countdown_work_steps"));
  expect(steps.map(step => step.values.slice(1))).toEqual([[1, "Periksa bentuk"], [2, "Ratakan busa"]]);
  expect(new Set(steps.map(step => step.values[0])).size).toBe(1);
  expect(f.state()).toEqual({ committed: 1, rolledBack: 0 });
});

test("a step write failure rolls back the Countdown instead of saving a partial set", async () => {
  const f = fixture(true);
  await expect(f.repository.createCountdown({ employeeId: "KD", scope }, input)).rejects.toThrow("STEP_WRITE_FAILED");
  expect(f.state()).toEqual({ committed: 0, rolledBack: 1 });
});

test("history returns instruction, actual notes and employee grade independently", async () => {
  const statements: string[] = [];
  const repository = new CountdownRepository(() => ({ query: async (sql: string) => {
    statements.push(sql);
    if (sql.includes("LIMIT 1")) return [[{ countdownId: "CD", sectionName: "DOORTRIM", panelName: "DOORTRIM LH", workDescription: "Ratakan ujung" }]];
    if (sql.includes("FROM sm_jobdesc_countdown_detail")) return [[{ detailId: "D", actualId: "A", employeeName: "KARSITO", employeeRole: "OP_WORK", employeeGrade: "TK. I", instruction: "Sanding sisi kiri", dailyNotes: "Menunggu lem" }]];
    if (sql.includes("FROM sm_countdown_work_steps")) return [[{ stepId: "9", position: 1, instruction: "Periksa bentuk" }]];
    return [[]];
  } }) as never);
  const detail = await repository.findCountdownDetail({ countdownId: "CD", employeeId: "KD", scope });
  expect(detail?.details[0]).toMatchObject({ employeeGrade: "TK. I", employeeRole: "TK. I", instruction: "Sanding sisi kiri", dailyNotes: "Menunggu lem" });
  expect(detail?.workDescription).toBe("Ratakan ujung");
  expect(detail?.workSteps).toEqual([{ stepId: "9", position: 1, instruction: "Periksa bentuk" }]);
  expect(statements[0]).toContain("mp.panel_name AS sectionName");
  expect(statements[0]).toContain("mjt.job_name AS jobTypeName");
  expect(statements[1]).toContain("plan.id = actual.plandaily_id");
});
