import { expect, test } from "bun:test";
import { gridPageParams, loadAllGridPages } from "@/shared/datagrid/complete-grid-rows";

const meta = (page: number, total = 3) => ({ page, limit: 2, total, totalPages: Math.ceil(total / 2), hasNext: page * 2 < total, hasPrev: page > 1 });

test("all pages load in order, retaining values outside the initial page", async () => {
  const pages: number[] = [];
  const rows = await loadAllGridPages(async page => {
    pages.push(page);
    return { data: page === 1 ? [{ id: "A" }, { id: "B" }] : [{ id: "C" }], meta: meta(page) };
  }, "id", new AbortController().signal);
  expect(rows.map(row => row.id)).toEqual(["A", "B", "C"]);
  expect(pages).toEqual([1, 2]);
});

test("partial, repeated and changing pages fail instead of presenting an incomplete list", async () => {
  for (const mode of ["missing", "duplicate", "changed", "empty"]) {
    await expect(loadAllGridPages(async page => ({
      data: page === 1 ? [{ id: "A" }, { id: "B" }] : mode === "empty" ? [] : [{ id: mode === "duplicate" ? "B" : "C" }],
      meta: { ...meta(page, mode === "changed" && page === 2 ? 4 : 3), hasNext: mode === "empty" || mode === "missing" ? false : page === 1 },
    }), "id", new AbortController().signal)).rejects.toThrow();
  }
});

test("cancelled loading stops before another page can be requested", async () => {
  const abort = new AbortController();
  const pages: number[] = [];
  await expect(loadAllGridPages(async page => {
    pages.push(page); abort.abort();
    return { data: [{ id: "A" }, { id: "B" }], meta: meta(page) };
  }, "id", abort.signal)).rejects.toThrow();
  expect(pages).toEqual([1]);
});

test("an empty result needs no further page", async () => {
  expect(await loadAllGridPages(async page => ({ data: [], meta: { ...meta(page, 0), totalPages: 1 } }), "id", new AbortController().signal)).toEqual([]);
});

test("a page without progress or a row without identity is not a complete dataset", async () => {
  await expect(loadAllGridPages(async page => ({ data: [], meta: { ...meta(page, 1), hasNext: true } }), "id" as never, new AbortController().signal)).rejects.toThrow("INVALID_GRID_PAGE");
  await expect(loadAllGridPages(async page => ({ data: [{ id: null }], meta: meta(page, 1) }), "id", new AbortController().signal)).rejects.toThrow("GRID_DATA_CHANGED");
});

test("an already cancelled scan never sends a request", async () => {
  const abort = new AbortController(); abort.abort();
  let calls = 0;
  await expect(loadAllGridPages(async page => { calls++; return { data: [{ id: "A" }], meta: meta(page, 1) }; }, "id", abort.signal)).rejects.toThrow();
  expect(calls).toBe(0);
});

test("page requests preserve dates, scope and repeated filters", () => {
  const input = { date: "2026-12-17", unitId: "CAR-1", divisionId: 12, search: "JAKA", page: 9, limit: 25,
    filters: [{ field: "status", operator: "eq", value: "PROSES" }, { field: "picName", operator: "in", value: '["JAKA","HARIS"]' }] };
  expect(gridPageParams(input, 2)).toEqual({ date: "2026-12-17", unitId: "CAR-1", divisionId: "12", search: "JAKA", page: "2", limit: "100", filter: ["status:eq:PROSES", 'picName:in:["JAKA","HARIS"]'] });
  expect(input.page).toBe(9);
});
