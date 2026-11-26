import { describe, expect, test } from "bun:test";
import type { Column, GridApi, IRowNode } from "ag-grid-community";
import { getAgGridClipboardData } from "../../../shared/datagrid/ag-grid-clipboard";

type Row = { name: string; time: string; note?: string; selected?: boolean };
const column = (id: string, label?: string) => ({
  getColId: () => id,
  getColDef: () => label === undefined ? {} : { headerName: label, field: id },
}) as unknown as Column<Row>;
const name = column("name", "Nama"), time = column("time", "Jam"), note = column("note", "Catatan");
const node = (data: Row) => ({ data, isSelected: () => Boolean(data.selected) }) as IRowNode<Row>;

function grid(rows: Row[], columns = [name, time], focusedColumn: Column<Row> | null = name, pinned?: "top" | "bottom") {
  const nodes = rows.map((data, rowIndex) => ({ ...node(data), rowIndex }));
  return {
    isDestroyed: () => false,
    forEachNode: (visit: (row: IRowNode<Row>) => void) => nodes.forEach(visit),
    getAllDisplayedColumns: () => columns,
    getFocusedCell: () => focusedColumn ? { column: focusedColumn, rowIndex: 0, rowPinned: pinned ?? null } : null,
    getDisplayedRowAtIndex: (index: number) => nodes[index],
    getPinnedTopRow: () => nodes[0], getPinnedBottomRow: () => nodes[0],
    getCellValue: ({ rowNode, colKey, useFormatter }: { rowNode: IRowNode<Row>; colKey: Column<Row>; useFormatter: boolean }) => {
      expect(useFormatter).toBe(true);
      return rowNode.data?.[colKey.getColId() as keyof Row];
    },
  } as unknown as GridApi<Row>;
}

describe("AG Grid copy adapter", () => {
  test("copies a focused formatted cell without exposing the rest of the row", () => {
    expect(getAgGridClipboardData(grid([{ name: "Alfa", time: "04:00" }], [name, time], time))).toEqual({ text: "04:00", html: "<table><tr><td>04:00</td></tr></table>" });
  });

  test("copies selected rows in filtered/sorted display order with visible column order", () => {
    const api = grid([{ name: "Beta", time: "02:00", selected: true }, { name: "Tidak dipilih", time: "08:00" }, { name: "Alfa", time: "04:00", selected: true }], [time, column("selection"), name, column("actions", "Aksi")]);
    expect(getAgGridClipboardData(api)?.text).toBe("02:00\tBeta\n04:00\tAlfa");
  });

  test("does not copy actions, selection controls, empty rows or a destroyed grid", () => {
    expect(getAgGridClipboardData(grid([{ name: "Alfa", time: "04:00" }], [], column("actions", "Aksi")))).toBeNull();
    expect(getAgGridClipboardData(grid([]))).toBeNull();
    expect(getAgGridClipboardData(grid([{ name: "Alfa", time: "04:00" }], [name, time], null))).toBeNull();
    const api = grid([]); api.isDestroyed = () => true;
    expect(getAgGridClipboardData(api)).toBeNull();
  });

  test("uses displayed row indexes for cached/lazy rows and skips hidden selections", () => {
    const api = grid([]);
    api.forEachNode = (visit) => [
      { ...node({ name: "Beta", time: "02:00", selected: true }), rowIndex: 2 },
      { ...node({ name: "Tersembunyi", time: "08:00", selected: true }), rowIndex: null },
      { ...node({ name: "Alfa", time: "04:00", selected: true }), rowIndex: 0 },
    ].forEach((row, index) => visit(row, index));
    expect(getAgGridClipboardData(api)?.text).toBe("Alfa\t04:00\nBeta\t02:00");
  });

  test("keeps multiline notes inside an escaped HTML table cell for spreadsheet paste", () => {
    const api = grid([{ name: "<img onerror=alert(1)>", time: "00:00", note: 'A & B\n"lanjut"', selected: true }], [name, note]);
    const result = getAgGridClipboardData(api)!;
    expect(result.text).toBe('<img onerror=alert(1)>\tA & B\n"lanjut"');
    expect(result.html).toContain("&lt;img onerror=alert(1)&gt;");
    expect(result.html).toContain("A &amp; B<br>&quot;lanjut&quot;");
  });

  test("copies focused pinned totals", () => {
    for (const pin of ["top", "bottom"] as const) {
      expect(getAgGridClipboardData(grid([{ name: "Total", time: "08:00" }], [time], time, pin))?.text).toBe("08:00");
    }
  });
});
