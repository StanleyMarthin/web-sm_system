import { describe, expect, test } from "bun:test";
import { MySqlCalendarRepository } from "@/repositories/calendar/calendar.repo";
import {
  MySqlDashboardRepository,
  buildDashboardQueryParams,
} from "@/repositories/dashboard/dashboard.repo";

const testEnv = {
  CORE_DB_NAME: "sms_db",
  PURCHASE_DB_NAME: "sms_purchase",
  WAREHOUSE_DB_NAME: "sms_warehouse",
} as never;

const globalSession = {
  employeeId: "SYN-PHYS",
  scope: {
    canViewAllUnits: true,
    canViewAssignedUnits: false,
    divisionIds: [],
    managedDivisionIds: [],
    unitIds: [],
  },
};

describe("physical vehicle filter repository queries", () => {
  test("calendar listPlanUnits excludes virtual units via c.unit_type = 'PHYSICAL'", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return [
          [
            {
              carId: "CAR-1",
              divisionId: 2,
              divisionName: "Body",
              allocatedHours: 12,
              priorityRank: 1,
              notes: null,
              unitName: "Unit A",
              customerName: "Cust A",
              isMargin: 1,
              materialStatus: "READY",
              materialNote: null,
              targetDeliveryDate: "2026-12-05",
              remainingHours: 8,
            },
          ],
          [],
        ];
      },
    };

    const repository = new MySqlCalendarRepository(() => pool as never, testEnv, {} as never);
    const rows = await repository.listPlanUnits("plan-1");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("JOIN cars c ON c.id = pu.car_id");
    expect(calls[0]?.sql).toContain("c.unit_type = 'PHYSICAL'");
    expect(calls[0]?.params).toEqual(["plan-1"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.carId).toBe("CAR-1");
    expect(rows[0]?.materialReady).toBe(true);
  });

  test("dashboard listCountdownOverdue and listUnitWorkHours exclude virtual units while getManhourSummary keeps general labor unfiltered", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes("AS overdueDays")) {
          return [
            [
              {
                countdownId: "CD-1",
                carId: "CAR-1",
                unitName: "Unit A",
                divisionName: "Body",
                panelName: "Door",
                deadlineDate: "2026-11-25",
                overdueDays: 3,
                remainingHours: 4.5,
              },
            ],
            [],
          ];
        }
        if (sql.includes("GROUP BY wl.car_id, c.unit_name")) {
          return [[{ carId: "CAR-1", unitName: "Unit A", actualHours: 6.25 }], []];
        }
        return [[], []];
      },
    };

    const repository = new MySqlDashboardRepository(pool as never, testEnv, {} as never, {} as never);
    const params = buildDashboardQueryParams(globalSession, "2026-11-28");

    const overdue = await repository.listCountdownOverdue(params);
    const unitHours = await repository.listUnitWorkHours(params);
    await repository.getManhourSummary(params);

    expect(calls[0]?.sql).toContain("c.unit_type = 'PHYSICAL'");
    expect(calls[0]?.params).toEqual(["2026-11-28", "2026-11-28"]);
    expect(overdue[0]?.carId).toBe("CAR-1");
    expect(overdue[0]?.overdueDays).toBe(3);

    expect(calls[1]?.sql).toContain("c.unit_type = 'PHYSICAL'");
    expect(calls[1]?.params).toEqual(["2026-11-28"]);
    expect(unitHours[0]).toEqual({ carId: "CAR-1", unitName: "Unit A", actualHours: 6.25 });

    expect(calls.slice(2).length).toBeGreaterThan(0);
    for (const call of calls.slice(2)) {
      expect(call.sql).not.toContain("unit_type");
    }
  });
});

 test("dashboard unit filter binds once in vehicle and general labor queries without malformed AND",async()=>{
  const calls:Array<{sql:string;params:unknown[]}>=[];
  const pool={query:async(sql:string,params:unknown[]=[])=>{calls.push({sql,params});return [[],[]];}};
  const repository=new MySqlDashboardRepository(pool as never,testEnv,{} as never,{} as never);
  const params=buildDashboardQueryParams(globalSession,"2026-12-06",{unitId:"SYN-UNIT"});
  await repository.listUnitWorkHours(params);await repository.getManhourSummary(params);
  expect(calls[0]?.params).toEqual(["2026-12-06","SYN-UNIT"]);
  expect(calls[0]?.sql).toContain("AND wl.car_id = ?");
  expect(calls.some(call=>call.sql.includes("AND wl.work_date = ? AND wl.car_id = ?"))).toBe(true);
  for(const call of calls)expect(/AND\s+AND/u.test(call.sql)).toBe(false);
 });
