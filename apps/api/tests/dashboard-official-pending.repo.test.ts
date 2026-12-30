import { describe, expect, test } from "bun:test";
import {
  MySqlDashboardRepository,
  buildDashboardQueryParams,
} from "@/repositories/dashboard/dashboard.repo";

const testEnv = {
  CORE_DB_NAME: "sms_db",
  PURCHASE_DB_NAME: "sms_purchase",
  WAREHOUSE_DB_NAME: "sms_warehouse",
} as never;

describe("MySqlDashboardRepository official pending approval counts", () => {
  test("getPendingActions filters PR/WOV to officially submitted non-rejected rows with canonical target division", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes("sm_jobdesc_wo")) return [[{ total: 2 }], []];
        if (sql.includes("pur_pr_header")) return [[{ total: 3 }], []];
        if (sql.includes("vnd_wo_vendor")) return [[{ total: 0 }], []];
        if (sql.includes("wh_transactions")) return [[{ total: 1 }], []];
        return [[], []];
      },
    };

    const repository = new MySqlDashboardRepository(pool as never, testEnv, {} as never, {} as never);
    const params = buildDashboardQueryParams(
      {
        employeeId: "SYN-ALL",
        scope: {
          canViewAllUnits: true,
          canViewAssignedUnits: false,
          divisionIds: [],
          managedDivisionIds: [],
          unitIds: [],
        },
      },
      "2026-11-28",
      { divisionId: "7", unitId: "CAR-9" },
    );

    const result = await repository.getPendingActions(params);
    const prCall = calls.find((call) => call.sql.includes("pur_pr_header"));
    const vendorCall = calls.find((call) => call.sql.includes("vnd_wo_vendor"));

    expect(prCall?.sql).toContain("h.submitted_by IS NOT NULL");
    expect(prCall?.sql).toContain("COALESCE(h.acc_tracking, 'PENDING_ADV') <> 'APPROVED'");
    expect(prCall?.sql).toContain("COALESCE(h.status, 'OPEN') NOT IN ('REJECTED', 'CANCELLED')");
    expect(prCall?.sql).toContain("COALESCE(h.request_division_id, req.division_id) = ?");
    expect(prCall?.params).toEqual(["CAR-9", 7]);

    expect(vendorCall?.sql).toContain("w.submitted_by IS NOT NULL");
    expect(vendorCall?.sql).toContain("COALESCE(w.acc_tracking, 'PENDING_ADV') <> 'APPROVED'");
    expect(vendorCall?.sql).toContain("COALESCE(w.status, 'OPEN') NOT IN ('REJECTED', 'CANCELLED')");
    expect(vendorCall?.sql).toContain("COALESCE(w.request_division_id, req.division_id) = ?");
    expect(vendorCall?.params).toEqual(["CAR-9", 7]);

    expect(result).toEqual({
      woApproval: 2,
      prApproval: 3,
      vendorApproval: 0,
      warehouseApproval: 1,
      total: 6,
    });
  });

  test("getPendingActions scopes divisionIds via canonical target division and handles zero/null/error counts", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes("sm_jobdesc_wo")) return [[{ total: null }], []];
        if (sql.includes("pur_pr_header")) return [[{ total: 0 }], []];
        if (sql.includes("vnd_wo_vendor")) throw new Error("vendor table unavailable");
        if (sql.includes("wh_transactions")) return [[{ total: 2 }], []];
        return [[], []];
      },
    };

    const repository = new MySqlDashboardRepository(pool as never, testEnv, {} as never, {} as never);
    const params = buildDashboardQueryParams(
      {
        employeeId: "SYN-KP",
        scope: {
          canViewAllUnits: false,
          canViewAssignedUnits: true,
          divisionIds: [4, 5],
          managedDivisionIds: [4],
          unitIds: ["CAR-1"],
        },
      },
      "2026-11-28",
      { divisionId: "4" },
    );

    const result = await repository.getPendingActions(params);
    const prCall = calls.find((call) => call.sql.includes("pur_pr_header"));
    const vendorCall = calls.find((call) => call.sql.includes("vnd_wo_vendor"));

    expect(prCall?.sql).toContain("COALESCE(h.request_division_id, req.division_id) IN (?, ?)");
    expect(prCall?.sql).toContain("COALESCE(h.request_division_id, req.division_id) = ?");
    expect(prCall?.params).toEqual(["SYN-KP", 4, 5, "CAR-1", "SYN-KP", "SYN-KP", "SYN-KP", 4]);

    expect(vendorCall?.sql).toContain("COALESCE(w.request_division_id, req.division_id) IN (?, ?)");
    expect(vendorCall?.sql).toContain("COALESCE(w.request_division_id, req.division_id) = ?");
    expect(vendorCall?.params).toEqual(["SYN-KP", 4, 5, "CAR-1", "SYN-KP", "SYN-KP", "SYN-KP", 4]);

    expect(result).toEqual({
      woApproval: 0,
      prApproval: 0,
      vendorApproval: null,
      warehouseApproval: 2,
      total: 2,
    });
  });
});
