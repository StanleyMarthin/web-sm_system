import { describe, expect, it } from "bun:test";
import ExcelJS from "exceljs";
import type { GridApi } from "ag-grid-community";
import { buildJobActualPrintHtml, buildJobPlanWorkbook, collectJobPlanGridReport, type JobPlanGridReport } from "../../../modules/job-plan/job-plan-report";

const report: JobPlanGridReport = { title: "Hasil Pekerjaan", date: "2026-11-18", headers: ["PERSONIL", "ACTUAL START", "DURASI AKTUAL", "STATUS", "QC", "CATATAN"], rows: [["Pekerja fixture", "08:00", "01:30", "Sedang dikerjakan", "-", '=HYPERLINK("https://example.com")']] };

describe("Job Plan and Actual reports", () => {
  it("reads formatted values in grid filter/sort order and excludes action/selection columns", () => {
    const column = (id: string, headerName?: string) => ({ getColId: () => id, getColDef: () => ({ headerName }) });
    const columns = [column("selection"), column("employeeName", "PERSONIL"), column("duration", "DURASI AKTUAL"), column("qc", "QC"), column("actions", "AKSI")];
    const formattedCalls: boolean[] = [];
    let stopped = false;
    const api = {
      isDestroyed: () => false, stopEditing: () => { stopped = true; }, getAllDisplayedColumns: () => columns,
      getDisplayNameForColumn: (col: typeof columns[number]) => col.getColDef().headerName,
      forEachNodeAfterFilterAndSort: (visit: (node: unknown) => void) => { visit({ data: { employeeName: "Budi", duration: "01:30", qc: "-" } }); visit({ data: { employeeName: "Andi", duration: "02:00", qc: "Lolos QC" } }); },
      getCellValue: ({ rowNode, colKey, useFormatter }: { rowNode: { data: Record<string, string> }; colKey: typeof columns[number]; useFormatter: boolean }) => { formattedCalls.push(useFormatter); return rowNode.data[colKey.getColId()]; },
    } as unknown as GridApi;
    const result = collectJobPlanGridReport(api, "Aktual", report.date);
    expect(result.headers).toEqual(["PERSONIL", "DURASI AKTUAL", "QC"]);
    expect(result.rows).toEqual([["Budi", "01:30", "-"], ["Andi", "02:00", "Lolos QC"]]);
    expect(stopped).toBe(true);
    expect(formattedCalls.every(Boolean)).toBe(true);
  });

  it("rejects an empty filtered result instead of exporting a misleading report", () => {
    const api = { isDestroyed: () => false, stopEditing() {}, getAllDisplayedColumns: () => [], forEachNodeAfterFilterAndSort() {} } as unknown as GridApi;
    expect(() => collectJobPlanGridReport(api, "Aktual", report.date)).toThrow("Tidak ada data sesuai filter");
  });

  it("builds a real XLSX with current metadata, formatted times and literal formula-like notes", async () => {
    const bytes = await buildJobPlanWorkbook(report);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(bytes));
    const sheet = workbook.getWorksheet("Laporan")!;
    expect(sheet.getCell("A1").value).toBe("Hasil Pekerjaan");
    expect(sheet.getCell("B2").value).toBe("2026-11-18");
    expect(sheet.getCell("A4").value).toBe("PERSONIL");
    expect(sheet.getCell("C5").value).toBe("01:30");
    expect(sheet.getCell("E5").value).toBe("-");
    expect(sheet.getCell("F5").value).toBe(report.rows[0]![5]);
    expect(sheet.getCell("F5").type).toBe(ExcelJS.ValueType.String);
    expect(sheet.actualRowCount).toBe(5);
  });

  it("escapes print content and keeps the actual/QC values shown in the grid", () => {
    const html = buildJobActualPrintHtml({ ...report, title: 'Aktual <script>alert("x")</script>' });
    expect(html).toContain("A4 landscape");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html.includes("<script>")).toBe(false);
    expect(html).toContain("01:30");
    expect(html).toContain("Sedang dikerjakan");
    expect(html).toContain("<td>-</td>");
    expect(html).toContain("1 data sesuai filter");
  });
});
