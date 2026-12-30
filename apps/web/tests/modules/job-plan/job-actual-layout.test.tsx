import { describe, expect, it, mock } from "bun:test";
import type { ColDef, GridApi } from "ag-grid-community";
import ExcelJS from "exceljs";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import type { JobPlanRecord } from "@smsystem/contracts/job-plan";
import type { JobPlanRuntimeDisplayRow } from "@/modules/job-plan/job-plan-planner";
import { buildJobPlanWorkbook, collectJobPlanGridReport } from "@/modules/job-plan/job-plan-report";

let columns: ColDef<JobPlanRuntimeDisplayRow>[] = [];
mock.module("@/shared/datagrid/sms-ag-grid", () => ({
  SmsAgGrid: (props: { columnDefs: ColDef<JobPlanRuntimeDisplayRow>[] }) => { columns = props.columnDefs; return null; },
}));
const router = { refresh() {}, push() {} };
mock.module("next/navigation", () => ({ useRouter: () => router }));
const { JobActualShell } = await import("@/modules/job-plan/components/job-actual-shell");

const row = {
  employeeName: "PIC UJI", divisionName: "INTERIOR", unitName: "UNIT UJI", panelName: "PANEL UJI", jobDescription: "PEKERJAAN DENGAN NAMA PANJANG", planId: "PLAN-1", coreId: "CORE-1", version: 7, approvalState: "APPROVED", executionState: "NOT_STARTED", executionStatus: null, availableActions: ["manual_execution"], accumulatedWorkMinutes: 0, monitoringHistory: [],
} as unknown as JobPlanRuntimeDisplayRow;

function render(canInput = true, actualRows: JobPlanRecord[] = []) {
  return renderToStaticMarkup(<JobActualShell userId="UJI" canInput={canInput} canMonitor={false} canValidate={false} initialDate="2026-12-22" countdowns={[]} employees={[]} actualRows={actualRows} />);
}

describe("Job Aktual operational table", () => {
  it("sizes long displayed text without clipping it or changing number columns", () => {
    render();
    for (const field of ["divisionName", "unitName", "employeeName", "panelName", "jobDescription", "instructionText", "actualNote", "monitoringNote", "qcNote"]) {
      const column = columns.find(c => c.field === field || c.colId === field)!;
      expect(column.wrapText).toBe(true);
      expect(column.autoHeight).toBe(true);
      expect(typeof column.cellStyle).toBe("function");
      const style = column.cellStyle as (params: unknown) => { fontSize: string };
      expect(style({ api: { getCellValue: () => "Lengkap ".repeat(30) }, node: {}, column: {} }).fontSize).toBe("12px");
      expect(style({ api: { getCellValue: () => "Singkat" }, node: {}, column: {} }).fontSize).toBe("13px");
    }
  });

  it("separates operational fields for reading/export, without Plan estimates", () => {
    const html = render();
    expect(html).toContain("Kolom tambahan");
    expect(columns.filter(c => !c.hide).map(c => c.headerName)).toEqual(["DIVISI", "UNIT", "NAMA", "PANEL / PART", "JOBDESC", "KETERANGAN", "MULAI", "ISTIRAHAT", "SELESAI", "PERSENTASE", "TOTAL JAM KERJA", "SISA JAM KERJA", "STATUS"]);
    expect(columns.find(c => c.colId === "requestKind")?.hide).toBe(true);
    expect(columns.some(c => /PLAN START|PLAN FINISH|ESTIMASI/.test(c.headerName ?? ""))).toBe(false);
    expect(columns.some(c => c.colId === "actions")).toBe(false);
    const status = columns.find(c => c.colId === "actualStatus")!;
    expect(status.width).toBe(185);
    expect(status.pinned).toBe("right");
    expect(columns.find(c => c.field === "jobDescription")?.wrapText).toBe(true);
    expect(columns.find(c => c.field === "jobDescription")?.autoHeight).toBe(true);
  });

  it("keeps unit and part independently filterable and exportable", () => {
    render();
    const unit = columns.find(c => c.field === "unitName")!;
    expect(unit.field).toBe("unitName");
    expect(unit.valueGetter).toBeUndefined();
    expect(columns.find(c => c.field === "panelName")?.hide).toBe(false);
    expect(unit.wrapText).toBe(true);
  });

  it("shows all standard filters immediately and puts task-kind filtering in Actual", () => {
    const html = render();
    for (const text of ["KP: Semua", "QA: Semua", "Divisi: Semua", "Status: Semua", "Cari unit, nama, panel, jobdesc", "Hari ini", "Jenis tugas", "Rencana awal", "Tambahan", "Penggantian", "Peralihan"]) expect(html).toContain(text);
    expect(html).not.toContain("Filter lainnya");
  });

  it("uses recorded breaks and Countdown balance, and never fabricates a running finish", () => {
    render(true, [{ planId: "PLAN-1", actualBreakMinutes: 90, remainingHours: 2.5 }] as JobPlanRecord[]);
    const get = (id: string, data = row) => (columns.find(c => (c.colId ?? c.field) === id)!.valueGetter as (p: unknown) => unknown)({ data });
    expect(get("actualBreakMinutes")).toBe("01:30");
    expect(get("remainingText")).toBe("02:30");
    expect(get("actualFinish", { ...row, executionState: "RUNNING", activeSegmentStartedAt: "2026-12-22T08:00:00", actualFinishAt: null })).toBe("-");
    expect(get("actualBreakMinutes", { ...row, planId: "UNKNOWN" })).toBe("-");
    expect(get("remainingText", { ...row, planId: "UNKNOWN", coreId: "UNKNOWN" })).toBe("-");
    expect(get("actualProgress", { ...row, persistedWorkMinutes: 60, progressPercent: null })).toBe("-");
    expect(get("actualProgress", { ...row, monitoringHistory: [{ sequence: 1, time: null, progress: 35, note: null }] })).toBe("35%");
    const duration = columns.find(c => c.field === "accumulatedWorkMinutes")!;
    expect((duration.valueFormatter as (p: unknown) => unknown)({ value: 390 })).toBe("06:30");
  });

  it("keeps task origin available in optional columns for additional, replacement and transfer work", () => {
    render();
    const kind = columns.find(c => c.colId === "requestKind")!.valueGetter as (p: unknown) => string;
    expect(kind({ data: row })).toBe("Rencana awal");
    expect(kind({ data: { ...row, urgent: true } })).toBe("Tambahan");
    expect(kind({ data: { ...row, replacesPlanId: "PREVIOUS" } })).toBe("Penggantian");
    expect(kind({ data: { ...row, replacesPlanId: "PREVIOUS", note: "[Peralihan] Temuan di lapangan" } })).toBe("Peralihan");
  });

  it("exports separate fields, corrected actual duration, recorded rest and remaining Countdown balance to a real workbook", async () => {
    render(true, [{ planId: "PLAN-1", actualBreakMinutes: 90, remainingHours: 2.5 }] as JobPlanRecord[]);
    const data = { ...row, instructionText: "Temuan dan keterangan pekerjaan", actualStartAt: "2026-12-22T08:00:00", actualFinishAt: "2026-12-22T16:00:00", accumulatedWorkMinutes: 390, progressPercent: 60, executionState: "FINISHED_PENDING_VALIDATION", executionStatus: "onprogress", note: "[Tambahan] Temuan di lapangan" };
    const displayed = columns.filter(c => !c.hide).map(def => ({ getColDef: () => def, getColId: () => def.colId ?? def.field! }));
    const api = { isDestroyed: () => false, stopEditing() {}, getAllDisplayedColumns: () => displayed,
      getDisplayNameForColumn: (col: typeof displayed[number]) => col.getColDef().headerName,
      forEachNodeAfterFilterAndSort: (visit: (node: unknown) => void) => visit({ data }),
      getCellValue: ({ colKey }: { colKey: typeof displayed[number] }) => {
        const def = colKey.getColDef();
        const value = typeof def.valueGetter === "function" ? def.valueGetter({ data } as never) : data[def.field as keyof typeof data];
        return typeof def.valueFormatter === "function" ? def.valueFormatter({ value } as never) : value;
      },
    } as unknown as GridApi;
    const report = collectJobPlanGridReport(api, "Hasil Kerja Operasional", "2026-12-22");
    expect(report.headers).not.toContain("AKSI");
    expect(report.headers).toHaveLength(13);
    expect(report.headers).not.toContain("JENIS TUGAS");
    const values = Object.fromEntries(report.headers.map((header, i) => [header, report.rows[0]![i]]));
    expect(values).toMatchObject({ UNIT: "UNIT UJI", NAMA: "PIC UJI", "PANEL / PART": "PANEL UJI", KETERANGAN: "Temuan dan keterangan pekerjaan", MULAI: "08:00", ISTIRAHAT: "01:30", SELESAI: "16:00", PERSENTASE: "60%", "TOTAL JAM KERJA": "06:30", "SISA JAM KERJA": "02:30" });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await buildJobPlanWorkbook(report)));
    const sheet = workbook.getWorksheet("Laporan")!;
    expect(sheet.getCell("H5").value).toBe("01:30");
    expect(sheet.getCell("K5").value).toBe("06:30");
    expect(sheet.getCell("L5").value).toBe("02:30");
    expect(sheet.getCell("M5").value).toBe(values.STATUS);
  });

  it("keeps the status label separate from an accessible action-dialog trigger", () => {
    render(false);
    const status = columns.find(c => c.colId === "actualStatus")!;
    const html = renderToStaticMarkup((status.cellRenderer as (p: unknown) => ReactNode)({ data: row }));
    expect(html).toContain("Rencana");
    expect(html).toContain("Tindakan pekerjaan PIC UJI");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("<svg");
    expect(html).not.toContain("<select");
    expect((status.valueGetter as (p: unknown) => unknown)({ data: row })).toBe("Rencana");
  });

  it("preserves status and recap lock without exposing mutation controls", () => {
    render(true, [{ planId: "PLAN-1", actualSubmittedToLedger: true }] as JobPlanRecord[]);
    const status = columns.find(c => c.colId === "actualStatus")!;
    const html = renderToStaticMarkup((status.cellRenderer as (p: unknown) => ReactNode)({ data: { ...row, executionState: "VALIDATED", executionStatus: "done" } }));
    expect(html).toContain("Selesai");
    expect(html).toContain("Sudah direkap");
    expect(html).not.toContain('aria-haspopup="dialog"');
  });
});
