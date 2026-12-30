import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SmartDataGrid } from "@/shared/datagrid/smart-data-grid";

const router: AppRouterInstance = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {}, bfcacheId: "synthetic" };
const props = {
  title: "Synthetic requests", description: "", columns: [{ key: "number", label: "Nomor" }], rows: [{ id: "canonical-id", number: "SYN-001" }],
  meta: { page: 2, limit: 25, total: 26, totalPages: 2, hasNext: false, hasPrev: true },
  state: { page: 2, limit: 25, search: "", sortBy: "number", sortDirection: "asc" as const, filters: [], view: null },
};

test("operational AG Grid mode preserves server paging controls and the house theme", () => {
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={router}><SmartDataGrid {...props} renderMode="ag-grid" /></AppRouterContext.Provider>);
  expect(html).toContain("ag-theme-alpine sms-ag-grid");
  expect(html).not.toContain("<table");
  expect(html).toContain("Halaman 2 / 2");
  expect(html).toContain("Sebelumnya");
});

test("existing unrelated SmartDataGrid callers retain their table rendering", () => {
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={router}><SmartDataGrid {...props} /></AppRouterContext.Provider>);
  expect(html).toContain("<table");
  expect(html).toContain("SYN-001");
  expect(html).not.toContain("ag-theme-alpine sms-ag-grid");
});
