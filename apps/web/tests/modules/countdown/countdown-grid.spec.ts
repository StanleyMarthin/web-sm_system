import { describe, expect, it, test } from "bun:test";
import type { CountdownBoardRow } from "@smsystem/contracts/countdown";
import type { GridQueryState } from "@smsystem/contracts/grid";
import { buildCountdownFilterValuesRequest, buildCountdownGridRequest, loadCountdownPrintRows, type CountdownGridSnapshot } from "../../../modules/countdown/countdown-grid";
import { buildCountdownPrintHtml } from "../../../modules/countdown/countdown-print";

const state: GridQueryState = { page: 3, limit: 25, search: "ENGINE", sortBy: "updatedAt", sortDirection: "desc", view: null, filters: [{ field: "unitId", operator: "eq", value: "UNIT-1" }] };
const snapshot: CountdownGridSnapshot = { filterModel: { componentName: { filterType: "text", type: "contains", filter: "ENGINE" }, targetHoursRevised: { filterType: "text", type: "equals", filter: "01:30" }, actualProgressPercent: { filterType: "number", type: "greaterThan", filter: 0 } }, sortModel: [{ colId: "panelName", sort: "asc" }] };
const row = (id: number) => ({ countdownId: `CD-${id}`, unitName: "Unit fixture", componentName: "ENGINE", panelName: "TIMING COVER", divisionName: "MECHANIC", jobTypeName: "Perbaikan", targetHoursRevised: 1.5, totalActualHours: 0.5, remainingHours: 1, actualProgressPercent: 30, status: "QC_READY" }) as CountdownBoardRow;
const board = (page: number, total: number, data: CountdownBoardRow[]) => ({ status: 200, payload: { data, meta: { page, total, totalPages: Math.max(1, Math.ceil(total / 100)) } } }) as never;

describe("Countdown column filtering and print", () => {
  it("keeps the selected job origin in lazy loading and print requests alongside unit and column filters", () => {
    for (const origin of ["MAIN", "ADDITIONAL", "WO", "WOV"]) {
      const request = buildCountdownGridRequest({ ...state, filters: [...state.filters, { field: "taskCategory", operator: "eq", value: origin }] }, snapshot, 2);
      expect(request.filter).toContain(`taskCategory:eq:${origin}`);
      expect(request.filter).toContain("unitId:eq:UNIT-1");
      expect(request.filter).toContain("componentName:contains:ENGINE");
    }
  });
  it("retains URL scope and global search and maps column filters and sort to server queries", () => {
    expect(buildCountdownGridRequest(state, snapshot, 2)).toEqual({
      page: "2", limit: "100", search: "ENGINE", sortBy: "panelName", sortDirection: "asc",
      filter: ["unitId:eq:UNIT-1", "componentName:contains:ENGINE", "targetHoursRevised:eq:01:30", "actualProgressPercent:gt:0"],
    });
  });

  it("rejects compound and unsupported filters instead of sending partial rules", () => {
    expect(() => buildCountdownGridRequest(state, { filterModel: { panelName: { type: "notContains", filter: "test" } }, sortModel: [] })).toThrow("Filter kolom belum didukung.");
    expect(() => buildCountdownGridRequest(state, { filterModel: { panelName: { type: "contains", filter: "test", conditions: [] } }, sortModel: [] })).toThrow("Filter kolom belum didukung.");
    expect(() => buildCountdownGridRequest(state, { filterModel: { panelName: { filterType: "text", operator: "AND", conditions: [{ type: "contains", filter: "left" }, { type: "contains", filter: "right" }] } }, sortModel: [] })).toThrow("Filter kolom belum didukung.");
  });

  it("loads every filtered page for print, including rows never loaded by the grid", async () => {
    const requests: Array<Record<string, string | string[] | undefined>> = [];
    const result = await loadCountdownPrintRows(state, snapshot, async (_cookie, query) => {
      requests.push(query);
      const page = Number(query.page), start = (page - 1) * 100;
      return board(page, 205, Array.from({ length: Math.min(100, 205 - start) }, (_, index) => row(start + index)));
    });
    expect(result.length).toBe(205);
    expect(requests.map((query) => query.page)).toEqual(["1", "2", "3"]);
    expect(requests.every((query) => query.limit === "100" && JSON.stringify(query.filter) === JSON.stringify(requests[0]?.filter))).toBe(true);
  });

  it("fails the print when a later page fails or the result set changes", async () => {
    for (const mode of ["failed", "duplicate", "changed", "truncated"] as const) {
      let message = "";
      try {
        await loadCountdownPrintRows(state, snapshot, async (_cookie, query) => {
          const page = Number(query.page);
          if (page === 1) return board(1, 101, Array.from({ length: 100 }, (_, index) => row(index)));
          if (mode === "failed") return { status: 503, payload: null };
          return board(2, mode === "changed" ? 102 : 101, mode === "truncated" ? [] : [row(mode === "duplicate" ? 0 : 100)]);
        });
      } catch (error) { message = (error as Error).message; }
      expect(message.length > 0).toBe(true);
    }
  });

  it("escapes report data and uses the displayed duration and status format", () => {
    const html = buildCountdownPrintHtml([{ ...row(1), panelName: '<script>alert("x")</script>' }], { unit: "Unit & fixture", division: "MECHANIC", search: '"ENGINE"' });
    expect(html).toContain("@page { size: A4 landscape;");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html.includes("<script>")).toBe(false);
    expect(html).toContain("Unit &amp; fixture");
    expect(html).toContain("01:30");
    expect(html).toContain("QC READY");
    expect(html).toContain("1 data sesuai filter");
  });
});


test("multiple choices survive lazy loading and print, including empty and excluded selections", () => {
  for (const exclude of [true, false]) {
    const filterModel = { panelName: { filterType: "set", values: ["RH", "LH", ""], exclude } };
    const request = buildCountdownGridRequest(state, { filterModel, sortModel: [] });
    expect(request.filter).toContain(`panelName:${exclude ? "notIn" : "in"}:["RH","LH",""]`);
  }
  expect(buildCountdownGridRequest(state, { filterModel: { picName: { filterType: "set", values: [] } }, sortModel: [] }).filter).toContain("picName:in:[]");
});
test("value lists ignore only their own column selection and keep external filters", () => {
  const request = buildCountdownFilterValuesRequest({ ...state, filters: [...state.filters, { field: "status", operator: "eq", value: "PROSES" }] }, { filterModel: {
    status: { filterType: "set", values: ["DONE"] }, panelName: { filterType: "set", values: ["RH"] },
  }, sortModel: [] }, "status");
  expect(request.filter).toContain("status:eq:PROSES");
  expect(request.filter).toContain('panelName:in:["RH"]');
  expect(request.filter).not.toContain('status:in:["DONE"]');
});
