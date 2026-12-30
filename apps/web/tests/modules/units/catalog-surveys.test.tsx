import { expect, it, mock } from "bun:test";
import type { ColDef } from "ag-grid-community";
import { renderToStaticMarkup } from "react-dom/server";
let columns: ColDef[] = [];
mock.module("@/shared/datagrid/sms-ag-grid", () => ({ SmsAgGrid: (props: { columnDefs: ColDef[] }) => { columns = props.columnDefs; return null; } }));
const { UnitCatalogSurveys } = await import("@/modules/units/components/unit-catalog-surveys");
it("exposes the requested readable survey fields and real tracking link", () => {
  renderToStaticMarkup(<UnitCatalogSurveys unitId="UNIT/1" />);
  expect(columns.map(column => column.headerName)).toEqual(["Nama item / part", "Nomor part", "Temuan awal", "Langkah pengerjaan", "Foto", "Detail"]);
  const detail = columns.find(column => column.colId === "detail")!;
  expect(renderToStaticMarkup(detail.cellRenderer({ data: { masterPanelId: 458, itemName: "Door" } }))).toContain('/units/UNIT%2F1/panels/panel-458');
  expect(renderToStaticMarkup(detail.cellRenderer({ data: { masterPanelId: null } }))).not.toContain('href=');
  expect(columns[0].getQuickFilterText!({ data: { itemName: "Bolt", componentName: "INTERIOR", panelName: "Door" } } as never)).toContain("INTERIOR Door");
});
