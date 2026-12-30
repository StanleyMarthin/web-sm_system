import { expect, test } from "bun:test";
import { SpreadsheetColumnFilter, SpreadsheetFloatingFilter, matchesSpreadsheetFilter, spreadsheetColumn, spreadsheetColumns, spreadsheetSearchSelection, spreadsheetValue, toggleSpreadsheetValue, type SpreadsheetFilterModel } from "@/shared/datagrid/spreadsheet-filter";

test("multiple values match OR while blank, zero and false remain distinct", () => {
  const model: SpreadsheetFilterModel = { filterType: "set", values: ["JAKA", "HARIS", ""] };
  for (const value of ["JAKA", "Haris", null, undefined, ""]) expect(matchesSpreadsheetFilter(model, value)).toBe(true);
  for (const value of ["BOBI", 0, false]) expect(matchesSpreadsheetFilter(model, value)).toBe(false);
  expect(spreadsheetValue(0)).toBe("0"); expect(spreadsheetValue(false)).toBe("FALSE");
});
test("select all preserves future values, exclusion removes only unchecked values", () => {
  const all: SpreadsheetFilterModel = { filterType: "set", values: [], exclude: true };
  const selected = toggleSpreadsheetValue(all, "BOBI");
  expect(matchesSpreadsheetFilter(selected, "JAKA")).toBe(true);
  expect(matchesSpreadsheetFilter(selected, "PEGAWAI BARU")).toBe(true);
  expect(matchesSpreadsheetFilter(selected, "BOBI")).toBe(false);
  expect(all.values).toEqual([]);
  expect(toggleSpreadsheetValue(selected, "BOBI")).toEqual(all);
});
test("unchecking every value means no rows; clearing restores all rows", () => {
  expect(matchesSpreadsheetFilter({ filterType: "set", values: [] }, "JAKA")).toBe(false);
  expect(matchesSpreadsheetFilter(null, "JAKA")).toBe(true);
});
test("shared grid replaces standard filters including grouped columns, preserving disabled and custom filters", () => {
  const custom = () => null;
  for (const filter of [true, "agTextColumnFilter", "agNumberColumnFilter", "agDateColumnFilter"]) {
    const transformed = spreadsheetColumn({ field: "name", filter });
    expect(transformed.filter).toBe(SpreadsheetColumnFilter);
    expect(transformed.floatingFilterComponent).toBe(SpreadsheetFloatingFilter);
  }
  expect(spreadsheetColumn({ filter: false }, true).filter).toBe(false);
  expect(spreadsheetColumn({ filter: custom }, true).filter).toBe(custom);
  expect(spreadsheetColumn({ field: "name" }).filter).toBeUndefined();
  const input = [{ headerName: "Data", children: [{ field: "name" }] }];
  const transformed = spreadsheetColumns(input, true)!;
  expect((transformed[0] as { children: { filter: unknown }[] }).children[0].filter).toBe(SpreadsheetColumnFilter);
  expect(input[0].children[0]).toEqual({ field: "name" });
});

test("applying a search on all values selects matching names, while explicit choices survive multiple searches", () => {
  expect(spreadsheetSearchSelection({ filterType: "set", values: [], exclude: true }, ["JAKA"], "ja")).toEqual({ filterType: "set", values: ["JAKA"] });
  const selected: SpreadsheetFilterModel = { filterType: "set", values: ["HARIS", "JAKA"] };
  expect(spreadsheetSearchSelection(selected, ["JAKA"], "ja")).toEqual(selected);
  expect(spreadsheetSearchSelection({ filterType: "set", values: ["JAKA"], exclude: true }, ["HARIS", "JAKA"], "a")).toEqual({ filterType: "set", values: ["HARIS"] });
});
