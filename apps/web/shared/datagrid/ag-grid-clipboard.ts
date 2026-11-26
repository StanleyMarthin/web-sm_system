import type { Column, GridApi, IRowNode } from "ag-grid-community";

function isCopyableColumn<TRow>(column: Column<TRow>) {
  const definition = column.getColDef();
  const label = (definition.headerName ?? definition.field ?? "").trim().toLowerCase();
  return Boolean(label) && !["aksi", "action", "actions"].includes(label) && column.getColId() !== "actions";
}

export function getAgGridClipboardData<TRow>(api: GridApi<TRow>) {
  if (api.isDestroyed()) return null;
  const rows: IRowNode<TRow>[] = [];
  api.forEachNode((node) => { if (node.data && node.rowIndex !== null && node.isSelected()) rows.push(node); });
  rows.sort((a, b) => (a.rowIndex ?? 0) - (b.rowIndex ?? 0));
  let columns = api.getAllDisplayedColumns().filter(isCopyableColumn);
  if (rows.length === 0) {
    const focused = api.getFocusedCell();
    if (!focused || !isCopyableColumn(focused.column)) return null;
    const row = focused.rowPinned === "top" ? api.getPinnedTopRow(focused.rowIndex)
      : focused.rowPinned === "bottom" ? api.getPinnedBottomRow(focused.rowIndex) : api.getDisplayedRowAtIndex(focused.rowIndex);
    if (!row?.data) return null;
    rows.push(row);
    columns = [focused.column];
  }
  if (columns.length === 0) return null;
  const cells = rows.map((rowNode) => columns.map((colKey) => String(api.getCellValue({ rowNode, colKey, useFormatter: true }) ?? "")));
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replace(/\r\n|\r|\n/gu, "<br>");
  return {
    text: cells.map((row) => row.join("\t")).join("\n"),
    html: `<table>${cells.map((row) => `<tr>${row.map((value) => `<td>${escape(value)}</td>`).join("")}</tr>`).join("")}</table>`,
  };
}
