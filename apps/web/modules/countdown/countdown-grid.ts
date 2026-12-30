import type { CountdownBoardRow } from "@smsystem/contracts/countdown";
import { encodeGridFilterToken, type GridFilter, type GridQueryState } from "@smsystem/contracts/grid";
import type { FilterModel, SortModelItem } from "ag-grid-community";
import { fetchCountdownBoard } from "@/shared/api/countdown/countdown";

export const COUNTDOWN_BLOCK_SIZE = 100;
export interface CountdownGridSnapshot {
  filterModel: FilterModel;
  sortModel: SortModelItem[];
}

export function buildCountdownGridRequest(state: GridQueryState, snapshot: CountdownGridSnapshot, page = 1) {
  const filters: GridFilter[] = [...state.filters];
  for (const [field, model] of Object.entries(snapshot.filterModel)) {
    if (model.filterType === "set" && Array.isArray(model.values)) {
      filters.push({ field, operator: model.exclude ? "notIn" : "in", value: JSON.stringify(model.values) });
      continue;
    }
    if (model.conditions) throw new Error("Filter kolom belum didukung.");
    if (model.filter == null || model.filter === "") continue;
    const operator = {
      contains: "contains", equals: "eq", greaterThan: "gt", greaterThanOrEqual: "gte", lessThan: "lt", lessThanOrEqual: "lte",
    }[String(model.type)] as GridFilter["operator"] | undefined;
    if (!operator) throw new Error("Filter kolom belum didukung.");
    filters.push({ field, operator, value: String(model.filter) });
  }
  const sort = snapshot.sortModel[0];
  return {
    page: String(page), limit: String(COUNTDOWN_BLOCK_SIZE), search: state.search,
    sortBy: sort?.colId ?? state.sortBy, sortDirection: sort?.sort ?? state.sortDirection,
    filter: filters.map(encodeGridFilterToken),
  };
}

export async function loadCountdownPrintRows(
  state: GridQueryState,
  snapshot: CountdownGridSnapshot,
  readBoard: typeof fetchCountdownBoard = fetchCountdownBoard,
): Promise<CountdownBoardRow[]> {
  const rows: CountdownBoardRow[] = [];
  const ids = new Set<string>();
  let total = 0;
  let totalPages = 1;
  for (let page = 1; page <= totalPages; page++) {
    const { payload } = await readBoard("", buildCountdownGridRequest(state, snapshot, page));
    if (!payload) throw new Error("Data cetak belum lengkap. Coba lagi.");
    if (page === 1) { total = payload.meta.total; totalPages = payload.meta.totalPages; }
    if (payload.meta.total !== total || payload.meta.totalPages !== totalPages || payload.meta.page !== page) throw new Error("Data berubah saat menyiapkan cetak. Muat ulang dan coba lagi.");
    for (const row of payload.data) {
      if (ids.has(row.countdownId)) throw new Error("Data berubah saat menyiapkan cetak. Muat ulang dan coba lagi.");
      ids.add(row.countdownId); rows.push(row);
    }
  }
  if (rows.length !== total) throw new Error("Data cetak belum lengkap. Coba lagi.");
  return rows;
}

export function buildCountdownFilterValuesRequest(state: GridQueryState, snapshot: CountdownGridSnapshot, field: string) {
  const filterModel = { ...snapshot.filterModel };
  delete filterModel[field];
  return buildCountdownGridRequest(state, { ...snapshot, filterModel });
}
