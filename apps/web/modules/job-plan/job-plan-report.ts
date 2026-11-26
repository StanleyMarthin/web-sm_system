import type { GridApi } from "ag-grid-community";

export interface JobPlanGridReport {
  title: string;
  date: string;
  headers: string[];
  rows: string[][];
}

export function collectJobPlanGridReport<T>(api: GridApi<T>, title: string, date: string): JobPlanGridReport {
  if (api.isDestroyed()) throw new Error("Tabel belum siap. Muat ulang dan coba lagi.");
  api.stopEditing();
  const columns = api.getAllDisplayedColumns().filter((column) => column.getColDef().headerName && column.getColId() !== "actions");
  const rows: string[][] = [];
  api.forEachNodeAfterFilterAndSort((node) => {
    if (node.data) rows.push(columns.map((column) => String(api.getCellValue({ rowNode: node, colKey: column, useFormatter: true }) ?? "")));
  });
  if (!rows.length) throw new Error("Tidak ada data sesuai filter untuk diunduh atau dicetak.");
  return { title, date, headers: columns.map((column) => api.getDisplayNameForColumn(column, "csv")), rows };
}

export async function buildJobPlanWorkbook(report: JobPlanGridReport): Promise<ArrayBuffer> {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Laporan", { pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  sheet.addRow([report.title]);
  sheet.addRow(["Tanggal", report.date]);
  sheet.addRow([`${report.rows.length} data sesuai filter`]);
  sheet.addRow(report.headers);
  sheet.addRows(report.rows);
  sheet.columns.forEach((column, index) => { column.width = Math.min(40, Math.max(14, (report.headers[index]?.length ?? 0) + 5)); });
  sheet.getRow(1).font = { bold: true, size: 14 };
  sheet.getRow(4).eachCell((cell) => {
    cell.font = { bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF75C9DD" } };
  });
  sheet.eachRow((row) => { row.alignment = { vertical: "top", wrapText: true }; });
  sheet.views = [{ state: "frozen", ySplit: 4 }];
  sheet.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: report.headers.length } };
  return new Uint8Array(await workbook.xlsx.writeBuffer()).buffer;
}

export async function downloadJobPlanReport(report: JobPlanGridReport, filename: string) {
  const buffer = await buildJobPlanWorkbook(report);
  const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a");
  link.href = url; link.download = filename;
  document.body.appendChild(link);
  try { link.click(); } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function buildJobActualPrintHtml(report: JobPlanGridReport): string {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>${escapeHtml(report.title)}</title><style>
    @page { size: A4 landscape; margin: 8mm; }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    body { font-family: Arial, sans-serif; color: #111827; font-size: 8px; }
    h1 { background: #075f75; color: white; padding: 8px; text-align: center; font-size: 14px; }
    table { width: 100%; border-collapse: collapse; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th { background: #75c9dd; border: 1px solid #13aee0; padding: 5px 3px; }
    td { border: 1px solid #62c4e8; padding: 4px 3px; overflow-wrap: anywhere; white-space: pre-wrap; }
  </style></head><body><h1>${escapeHtml(report.title)}</h1>
  <p>Tanggal: ${escapeHtml(report.date)} · ${report.rows.length} data sesuai filter</p>
  <table><thead><tr>${report.headers.map((value) => `<th>${escapeHtml(value)}</th>`).join("")}</tr></thead>
  <tbody>${report.rows.map((row) => `<tr>${row.map((value) => `<td>${escapeHtml(value)}</td>`).join("")}</tr>`).join("")}</tbody></table></body></html>`;
}
