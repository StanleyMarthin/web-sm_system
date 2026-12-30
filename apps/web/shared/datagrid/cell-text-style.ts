import type { CellClassParams, CellStyle } from "ag-grid-community";

export function readableCellTextStyle<TData>(params: CellClassParams<TData>): CellStyle {
  const value = params.api.getCellValue({ rowNode: params.node, colKey: params.column, useFormatter: true });
  return { fontSize: String(value ?? "").trim().length > 100 ? "12px" : "13px" };
}
