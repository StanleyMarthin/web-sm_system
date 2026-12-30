import { describe, expect, it, mock } from "bun:test";
import type { ColDef } from "ag-grid-community";
import { renderToStaticMarkup } from "react-dom/server";
import type { JobPlanRuntimeDisplayRow } from "@/modules/job-plan/job-plan-planner";

let columns: ColDef<JobPlanRuntimeDisplayRow>[] = [];
let rows: JobPlanRuntimeDisplayRow[] = [];
mock.module("@/shared/datagrid/sms-ag-grid", () => ({
  SmsAgGrid: (props: { columnDefs: typeof columns; rowData: typeof rows }) => {
    columns = props.columnDefs;
    rows = props.rowData;
    return null;
  },
}));
const router = { refresh() {}, push() {} };
mock.module("next/navigation", () => ({ useRouter: () => router }));
const { JobPlanPlannerShell } = await import("@/modules/job-plan/components/job-plan-planner-shell");

function render() {
  return renderToStaticMarkup(<JobPlanPlannerShell
    userId="TEST" canCreate={true} canApprove={false} initialDate="2026-12-23"
    countdowns={[]} employees={[]} divisions={[]} panels={[]} jobTypes={[]}
    initialDraftRows={[
      { planId: "LATE", coreId: "C1", assignedUserId: "A", assignedUserName: "AGUS", taskDate: "2026-12-23", status: "DRAFT", targetHours: 1, startTime: "13:00", finishTime: "14:00" },
      { planId: "BOBI", coreId: "C2", assignedUserId: "B", assignedUserName: "BOBI", taskDate: "2026-12-23", status: "DRAFT", targetHours: 1, startTime: "08:00", finishTime: "09:00" },
      { planId: "EARLY", coreId: "C3", assignedUserId: "A", assignedUserName: "AGUS", taskDate: "2026-12-23", status: "DRAFT", targetHours: 1, startTime: "08:00", finishTime: "09:00" },
    ] as never}
  />);
}

describe("Job Plan complete text and default order", () => {
  it("sizes long displayed text without clipping it or changing number columns", () => {
    render();
    for (const field of ["divisionId", "employeeId", "carId", "panelId", "coreId", "jobDescription"]) {
      const column = columns.find(c => c.field === field || c.colId === field)!;
      expect(column.wrapText).toBe(true);
      expect(column.autoHeight).toBe(true);
      expect(typeof column.cellStyle).toBe("function");
      const style = column.cellStyle as (params: unknown) => { fontSize: string };
      expect(style({ api: { getCellValue: () => "Lengkap ".repeat(30) }, node: {}, column: {} }).fontSize).toBe("12px");
      expect(style({ api: { getCellValue: () => "Singkat" }, node: {}, column: {} }).fontSize).toBe("13px");
    }
  });

  it("lets personnel, unit, part, job and instruction cells grow to show all their text", () => {
    render();
    for (const field of ["divisionId", "employeeId", "carId", "panelId", "coreId", "jobDescription"]) {
      const column = columns.find(column => column.field === field)!;
      expect(column.wrapText).toBe(true);
      expect(column.autoHeight).toBe(true);
      expect(column.cellClass).toContain("whitespace-normal");
      expect(column.cellClass).toContain("break-words");
    }
  });

  it("sorts the displayed saved drafts by name and start time", () => {
    render();
    expect(rows.map(row => row.planId)).toEqual(["EARLY", "LATE", "BOBI"]);
  });
});
