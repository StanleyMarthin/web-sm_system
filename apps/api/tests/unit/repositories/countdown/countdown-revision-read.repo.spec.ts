import { describe, expect, it } from "bun:test";
import type { AuthScope } from "@smsystem/contracts/auth";
import { countdownBoardRowSchema, countdownDetailSchema } from "@smsystem/contracts/countdown";
import { CountdownRepository } from "../../../../src/repositories/countdown/countdown.repo";
import { sanitizeCountdownGridQuery } from "@/services/countdown/query";

const scope: AuthScope = {
  canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [7], managedDivisionIds: [], unitIds: [],
};
const row = {
  countdownId: "CD-1", carId: "UNIT-1", unitName: "Unit 1", customerName: null,
  divisionId: 7, divisionName: "Mekanik", panelId: null, panelName: null,
  sectionName: "Mesin", taskCategory: "MAIN", jobTypeId: null, jobTypeName: null,
  targetHoursInitial: "8.00", timeExtensionHours: "4.50", timeReductionHours: "1.50",
  targetHoursRevised: "11.00", totalActualHours: "13.25", remainingHours: "0.00", overrunHours: "2.25",
  actualProgressPercent: 35, status: "PROSES", extensionRequestStatus: "MO_REVIEW",
  requestedExtensionHours: "2.00", requestedDeadline: null, revisionReason: null, countRevision: 2,
  startDate: null, deadlineDate: null, createdAt: null, updatedAt: null, isOverdue: 0,
};
const query = sanitizeCountdownGridQuery({
  page: 1, limit: 25, search: "", sortBy: "updatedAt", sortDirection: "desc", view: null, filters: [],
});
const normalizeSql = (sql: string) => sql.replace(/\s+/gu, " ").trim();
const effectiveStatus = "CASE WHEN cr.approval_status = 'REQUESTED' AND cr.reference_type = 'MO_REVIEW' THEN 'MO_REVIEW' ELSE cr.approval_status END";

describe("CountdownRepository revision read model", () => {
  it("reads approved signed additions/reductions and overrun without changing actual progress", async () => {
    const statements: string[] = [];
    const repository = new CountdownRepository(() => ({ query: async (sql: string) => {
      statements.push(normalizeSql(sql));
      return statements.length === 1 ? [[{ total: 1 }]] : [[row]];
    } }) as never);
    const result = await repository.findCountdownBoard({ employeeId: "EMP-1", scope, query });
    expect(result.rows[0]).toMatchObject({
      targetHoursInitial: 8, timeExtensionHours: 4.5, timeReductionHours: 1.5, targetHoursRevised: 11,
      totalActualHours: 13.25, overrunHours: 2.25, remainingHours: 0, actualProgressPercent: 35,
    });
    expect(countdownBoardRowSchema.safeParse(result.rows[0]).success).toBe(true);
    const sql = statements[1]!;
    expect(/SUM\(cr.delta_hours\).*cr.countdown_id = cd.id.*cr.approval_status = 'APPROVED'.*cr.revision_type = 'EXTENSION'.*cr.delta_hours > 0.*AS timeExtensionHours/u.test(sql)).toBe(true);
    expect(/SUM\(ABS\(cr.delta_hours\)\).*cr.countdown_id = cd.id.*cr.approval_status = 'APPROVED'.*cr.revision_type = 'REDUCTION'.*cr.delta_hours < 0.*AS timeReductionHours/u.test(sql)).toBe(true);
    expect(sql).toContain("GREATEST(COALESCE(cd.total_actual_hours, 0) - COALESCE(cd.target_hours, cd.target_hours_initial, 0), 0)");
    expect(sql).toContain(effectiveStatus);
    expect(sql).toContain("ORDER BY cr.created_at DESC, cr.id DESC LIMIT 1");
    expect(sql.includes("0 AS timeExtensionHours")).toBe(false);
  });

  it("keeps capacity remaining and legacy requested additions nonnegative after a reduction", async () => {
    const repository = new CountdownRepository(() => ({ query: async (sql: string) =>
      sql.includes("SELECT COUNT(*) AS total") ? [[{ total: 1 }]] : [[{
        ...row, remainingHours: "-2.25", requestedExtensionHours: "-1.50", timeReductionHours: null, overrunHours: null,
      }]],
    }) as never);
    const result = await repository.findCountdownBoard({ employeeId: "EMP-1", scope, query });
    expect(result.rows[0]).toMatchObject({ remainingHours: 0, requestedExtensionHours: 0, timeReductionHours: 0, overrunHours: 0 });
    expect(countdownBoardRowSchema.safeParse(result.rows[0]).success).toBe(true);
  });

  it("reads append-only history only after the existing scoped summary succeeds", async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const history = [{
      revisionId: "9007199254740993", countdownId: "CD-1", revisionType: "REDUCTION", reasonCode: "TARGET_REDUCTION",
      oldTargetHours: "12.50", newTargetHours: "11.00", deltaHours: "-1.50", oldDeadlineDate: "2026-12-14", newDeadlineDate: null,
      reasonDetail: "Scope reduced", changedBy: "EMP-2", employeeName: "Reviewer", createdAt: String(Date.parse("2026-12-14T09:00:00Z")),
      referenceType: "COUNTDOWN_REVISION", referenceId: "REQUEST-1", approvalStatus: "APPROVED", status: "APPROVED",
    }, {
      revisionId: "9007199254740994", countdownId: "CD-1", revisionType: "CORRECTION", reasonCode: "REVIEW",
      oldTargetHours: null, newTargetHours: null, deltaHours: null, oldDeadlineDate: null, newDeadlineDate: null,
      reasonDetail: null, changedBy: null, employeeName: null, createdAt: String(Date.parse("2026-12-14T09:00:00Z")),
      referenceType: "MO_REVIEW", referenceId: null, approvalStatus: "REQUESTED", status: "MO_REVIEW",
    }];
    const repository = new CountdownRepository(() => ({ query: async (sql: string, params: unknown[]) => {
      statements.push({ sql: normalizeSql(sql), params });
      if (sql.includes("LIMIT 1")) return [[row]];
      if (sql.includes("FROM sm_jobdesc_countdown_revisions cr")) return [history];
      return [[]];
    } }) as never);
    const result = await repository.findCountdownDetail({ employeeId: "EMP-1", scope, countdownId: "CD-1" });
    expect(result?.revisionHistory).toEqual([
      { ...history[0], createdAt: "2026-12-14T09:00:00.000Z", oldTargetHours: 12.5, newTargetHours: 11, deltaHours: -1.5 },
      { ...history[1], createdAt: "2026-12-14T09:00:00.000Z" },
    ]);
    expect(countdownDetailSchema.safeParse(result).success).toBe(true);
    expect(statements.length).toBe(5);
    expect(statements[0]?.sql).toContain("WHERE cd.id = ? AND");
    expect(statements[0]?.sql).toContain("cd.division_id IN (?)");
    expect(statements[0]?.sql).toContain("selected_division.parent_id = cd.division_id");
    expect(statements[0]?.params).toEqual(["CD-1", 7, 7]);
    const historyQuery = statements.find(({ sql }) => sql.includes("AS revisionId"))!;
    expect(historyQuery.params).toEqual(["CD-1"]);
    expect(historyQuery.sql).toContain("CAST(cr.id AS CHAR) AS revisionId");
    expect(historyQuery.sql).toContain("CAST(UNIX_TIMESTAMP(cr.created_at) * 1000 AS CHAR) AS createdAt");
    expect(historyQuery.sql).toContain("LEFT JOIN sm_employee");
    expect(historyQuery.sql).toContain("employee_id = cr.changed_by");
    expect(historyQuery.sql).toContain("WHERE cr.countdown_id = ?");
    expect(historyQuery.sql).toContain("ORDER BY cr.created_at ASC, cr.id ASC");
    expect(historyQuery.sql).toContain("cr.approval_status AS approvalStatus");
    expect(historyQuery.sql).toContain(`${effectiveStatus} AS status`);
    expect(historyQuery.sql.includes("approval_status = 'APPROVED'")).toBe(false);
  });

  it("does not fetch history, work entries, or photos for an absent or forbidden countdown", async () => {
    const statements: string[] = [];
    const repository = new CountdownRepository(() => ({ query: async (sql: string) => {
      statements.push(sql); return [[]];
    } }) as never);
    expect(await repository.findCountdownDetail({
      employeeId: "EMP-1", scope: { ...scope, divisionIds: [] }, countdownId: "HIDDEN",
    })).toBe(null);
    expect(statements.length).toBe(1);
    expect(statements[0]).toContain("1 = 0");
  });

  it("returns empty history for a scoped countdown without revision events", async () => {
    const repository = new CountdownRepository(() => ({ query: async (sql: string) =>
      sql.includes("LIMIT 1") ? [[row]] : [[]],
    }) as never);
    const result = await repository.findCountdownDetail({ employeeId: "EMP-1", scope, countdownId: "CD-1" });
    expect(result?.revisionHistory).toEqual([]);
  });

  it("preserves history query errors instead of returning a misleading empty history", async () => {
    const repository = new CountdownRepository(() => ({ query: async (sql: string) => {
      if (sql.includes("LIMIT 1")) return [[row]];
      if (sql.includes("FROM sm_jobdesc_countdown_revisions cr")) throw new Error("READ_FAILED");
      return [[]];
    } }) as never);
    let message = "";
    try {
      await repository.findCountdownDetail({ employeeId: "EMP-1", scope, countdownId: "CD-1" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("READ_FAILED");
  });
});

describe("CountdownRepository latest revision stage filters", () => {
  for (const value of ["REQUESTED", "MO_REVIEW", "APPROVED", "REJECTED"]) {
    it(`keeps ${value} filtering scoped and identical in count and paginated data`, async () => {
      const statements: Array<{ sql: string; params: unknown[] }> = [];
      const repository = new CountdownRepository(() => ({ query: async (sql: string, params: unknown[]) => {
        statements.push({ sql: normalizeSql(sql), params });
        return statements.length === 1 ? [[{ total: 0 }]] : [[]];
      } }) as never);
      const filtered = sanitizeCountdownGridQuery({
        ...query, page: 2, filters: [{ field: "extensionRequestStatus", operator: "eq", value }],
      });
      expect(filtered.filters.length).toBe(1);
      await repository.findCountdownBoard({ employeeId: "EMP-1", scope, query: filtered });
      for (const { sql } of statements) {
        expect(sql).toContain(effectiveStatus);
        expect(sql).toContain("ORDER BY cr.created_at DESC, cr.id DESC LIMIT 1 ) = ?");
        expect(sql).toContain("cd.division_id IN (?)");
      }
      expect(statements[0]?.params).toEqual([7, 7, value]);
      expect(statements[1]?.params).toEqual([7, 7, value, 25, 25]);
    });
  }

  it("uses generic filter operators with bound values and escaped LIKE patterns", async () => {
    for (const [operator, sqlOperator] of [["gt", ">"], ["gte", ">="], ["lt", "<"], ["lte", "<="], ["contains", "LIKE"]] as const) {
      const statements: Array<{ sql: string; params: unknown[] }> = [];
      const repository = new CountdownRepository(() => ({ query: async (sql: string, params: unknown[]) => {
        statements.push({ sql: normalizeSql(sql), params });
        return statements.length === 1 ? [[{ total: 0 }]] : [[]];
      } }) as never);
      const value = "MO_REVIEW%' OR 1=1 --!";
      const filtered = sanitizeCountdownGridQuery({ ...query, filters: [{ field: "extensionRequestStatus", operator, value }] });
      expect(filtered.filters.length).toBe(1);
      await repository.findCountdownBoard({ employeeId: "EMP-1", scope, query: filtered });
      for (const { sql } of statements) {
        expect(sql).toContain(`ORDER BY cr.created_at DESC, cr.id DESC LIMIT 1 ) ${sqlOperator} ?`);
        expect(sql.includes(value)).toBe(false);
      }
      expect(statements[0]?.params).toEqual([7, 7, operator === "contains" ? "%MO!_REVIEW!%' OR 1=1 --!!%" : value]);
    }
  });
});
