import { afterEach, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ColDef } from "ag-grid-community";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { InventoryWorkspace } from "@smsystem/contracts/inventory";
import type { InventoryReportResult } from "@smsystem/contracts/inventory-reports";
import { permissionCodes } from "@smsystem/permissions";

interface GridInput {
  rowData: Array<Record<string, unknown>>;
  columnDefs: ColDef<Record<string, unknown>>[];
  pagination?: boolean;
  getRowId: (input: { data: Record<string, unknown> }) => string;
}
const grids: GridInput[] = [];
mock.module("@/shared/datagrid/sms-ag-grid", () => ({ SmsAgGrid: (props: GridInput) => {
  grids.push(props);
  return <div data-grid-boundary="sms-ag-grid" />;
} }));
const { InventoryReportsShell } = await import("@/modules/warehouse/components/inventory-reports-shell");
const { InventoryWorkspaceShell } = await import("@/modules/warehouse/components/inventory-workspace-shell");
afterEach(() => { grids.length = 0; });
const router: AppRouterInstance = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {}, bfcacheId: "synthetic" };
const render = (node: ReactNode) => renderToStaticMarkup(<AppRouterContext.Provider value={router}>{node}</AppRouterContext.Provider>);
const workspace: InventoryWorkspace = { rows: Array.from({ length: 25 }, (_, index) => ({ id: `request-${index}`, requestNumber: `SYN-${index}`,
  unit: "Unit sintetis", requester: "Pemohon sintetis", status: "SUBMITTED", createdAt: "2026-11-28T03:00:00Z" })),
  references: { items: [], positions: [], requestItems: [], loans: [], units: [], parties: [], locations: [], reservations: [], movements: [], counts: [], physicalItems: [] },
  summary: {}, pagination: { offset: 25, limit: 25, total: 77, hasMore: true }, asOf: "2026-11-28T03:00:00Z" };

test("Warehouse renders one server page into AG Grid without a second client pagination layer", () => {
  const html = render(<InventoryWorkspaceShell section="requests" workspace={workspace} permissions={[permissionCodes.warehouseView]} />);
  expect(grids.length).toBe(1);
  expect(grids[0]!.rowData).toEqual(workspace.rows);
  expect(grids[0]!.pagination === true).toBe(false);
  expect(grids[0]!.getRowId({ data: workspace.rows[0]! })).toBe("request-0");
  expect(html).toContain("26–50 dari 77 baris");
  expect((html.match(/aria-label="Halaman transaksi"/gu) ?? []).length).toBe(1);
  expect(html).toContain("Cari seluruh data");
});

test("Requester view retains two familiar destinations and suppresses console setup even for a broadly authorized user", () => {
  const html = render(<InventoryWorkspaceShell section="requests" own workspace={workspace} permissions={Object.values(permissionCodes)} />);
  expect(html).toContain("Permintaan saya");
  expect(html).toContain("Buat permintaan");
  expect(html).toContain('href="/warehouse/requests?engine=requests"');
  expect(html).toContain('href="/warehouse/requests?engine=loans"');
  expect(html.includes('aria-label="Bagian Warehouse"')).toBe(false);
  expect(html.includes("Atur jalur permintaan barang")).toBe(false);
  expect(html.includes('href="/warehouse?')).toBe(false);
});

test("request and loan grids distinguish approval, fulfillment and overdue obligations without client quantity arithmetic", () => {
  render(<InventoryWorkspaceShell section="requests" workspace={{ ...workspace, rows: [{ id: "done", status: "APPROVED", fulfillmentStatus: "CLOSED" }] }} permissions={[permissionCodes.warehouseView]} />);
  expect(grids[0]!.columnDefs.find(column => column.field === "status")?.headerName).toBe("Persetujuan");
  const fulfillment = grids[0]!.columnDefs.find(column => column.field === "fulfillmentStatus")!;
  expect(fulfillment?.headerName).toBe("Pemenuhan");
  const format = fulfillment.valueFormatter as (input: { value: unknown }) => string;
  expect(format({ value: "CLOSED" })).toBe("Selesai");
  expect(format({ value: "PARTIAL" })).toBe("Terpenuhi sebagian");
  expect(format({ value: "OPEN" })).toBe("Belum dipenuhi");
  grids.length = 0;
  render(<InventoryWorkspaceShell section="loans" workspace={{ ...workspace, rows: [{ id: "loan", status: "PARTIAL", outstandingQuantity: "0.000001", isOverdue: true }] }} permissions={[permissionCodes.warehouseView]} />);
  const outstanding = grids[0]!.columnDefs.find(column => column.field === "outstandingQuantity")!;
  expect(outstanding?.headerName).toBe("Belum dikembalikan");
  expect((outstanding.valueFormatter as (input: { value: unknown }) => string)({ value: "0.000001" })).toBe("0,000001");
  const overdue = grids[0]!.columnDefs.find(column => column.field === "isOverdue")!;
  expect(overdue?.headerName).toBe("Lewat deadline");
  expect((overdue.valueFormatter as (input: { value: unknown }) => string)({ value: true })).toBe("Ya");
});

test("Catalog settings show only actions for the chosen task and retain the existing AG Grid",()=>{
 const html=render(<InventoryWorkspaceShell section="catalog" workspace={{...workspace,rows:[{id:"unit-a",code:"PCS",name:"Buah",dimension:"COUNT",active:1,decimalAllowed:0}]}} filters={{catalog:"uoms"}} permissions={[permissionCodes.warehouseStockCardManage,permissionCodes.warehouseView]}/>);
 expect(html).toContain("Simpan satuan");expect(html).toContain("Pengaturan barang dan lokasi");expect(html.includes("Daftarkan batch")).toBe(false);expect(grids).toHaveLength(1);expect(grids[0].columnDefs.map(column=>column.headerName)).toContain("Jumlah pecahan");
});

test("Position report columns format all six decimals without binary floating point conversion", () => {
  const result: InventoryReportResult = { report: "positions", timeBasis: "occurred", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z",
    rows: [{ id: "position-a", item: "Barang sintetis", openingQuantity: "999999999999.123456", inQuantity: "0.000001", outQuantity: "0.000000", closingQuantity: "999999999999.123457" }],
    summary: {}, pagination: { offset: 0, limit: 25, total: 1, hasMore: false }, asOf: workspace.asOf };
  const html = render(<InventoryReportsShell result={result} from="2026-11-01" to="2026-11-28" />);
  expect(grids.length).toBe(1);
  expect(grids[0]!.pagination === true).toBe(false);
  for (const [field, value, expected] of [["openingQuantity", "999999999999.123456", "999.999.999.999,123456"],
    ["inQuantity", "0.000001", "0,000001"], ["outQuantity", "0.000000", "0"]]) {
    const formatter = grids[0]!.columnDefs.find(column => column.field === field)!.valueFormatter;
    expect(typeof formatter).toBe("function");
    expect((formatter as (input: { value: string }) => string)({ value: value! })).toBe(expected);
  }
  expect(html).toContain('aria-label="Jenis laporan"');
  expect(html).toContain('aria-label="Dasar tanggal"');
  expect(html).toContain("Dari tanggal");
  expect(html).toContain("Sampai tanggal");
  expect(html).toContain("1–1 dari 1 baris");
});

test("Material report shows actual consumption fields and one server pager", () => {
  const result: InventoryReportResult = { report: "material", timeBasis: "posted", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z",
    rows: [{ id: "usage-a", item: "Bahan sintetis", consumedQuantity: "1.000001", reversedQuantity: "0.000001", netQuantity: "1" }],
    summary: {}, pagination: { offset: 25, limit: 25, total: 51, hasMore: true }, asOf: workspace.asOf };
  const html = render(<InventoryReportsShell result={result} from="2026-11-01" to="2026-11-28" />);
  expect(grids[0]!.columnDefs.map(column => column.field)).toContain("netQuantity");
  expect(grids[0]!.columnDefs.some(column => column.field === "openingQuantity")).toBe(false);
  expect(grids[0]!.pagination === true).toBe(false);
  expect(html).toContain("Penyerahan bahan belum dianggap habis dipakai");
  expect(html).toContain("26–50 dari 51 baris");
  expect((html.match(/aria-label="Halaman laporan"/gu) ?? []).length).toBe(1);
});

test("Empty report retains its filters and explains why the grid has no rows", () => {
  const result: InventoryReportResult = { report: "positions", timeBasis: "occurred", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z",
    rows: [], summary: {}, pagination: { offset: 0, limit: 25, total: 0, hasMore: false }, asOf: workspace.asOf };
  const html = render(<InventoryReportsShell result={result} from="2026-11-01" to="2026-11-28" />);
  expect(grids.length).toBe(0);
  expect(html).toContain("Belum ada data yang sesuai dengan periode laporan");
  expect(html).toContain("Tampilkan");
  expect(html).toContain("0 baris");
});
