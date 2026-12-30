import { afterAll, afterEach, expect, mock, test } from "bun:test";
import type { GridMeta, GridQueryState } from "@smsystem/contracts/grid";
import type { QaInspectionRecord } from "@smsystem/contracts/qa";
import type { QcQueueRecord } from "@smsystem/contracts/qc";
import { renderToStaticMarkup } from "react-dom/server";
import type { SpreadsheetRowsController } from "@/shared/datagrid/complete-grid-rows";

const completeGrid = { ...await import("@/shared/datagrid/complete-grid-rows") };
const smsAgGrid = { ...await import("@/shared/datagrid/sms-ag-grid") };
const navigation = { ...await import("next/navigation") };
type RawRow = QaInspectionRecord | QcQueueRecord;
interface HookInput {
  rows: RawRow[];
  meta: GridMeta;
  query: object;
  rowKey: string;
  fetchPage(page: number): Promise<{ payload: unknown; status: number }>;
}
interface GridInput {
  rowData: Array<RawRow & { inspections?: QaInspectionRecord[] }>;
  filterRows?: SpreadsheetRowsController;
  pagination?: boolean;
  onRowClicked(event: { data: RawRow }): void;
}
let hookInput: HookInput;
let gridInput: GridInput;
let completeRows: RawRow[] | null = null;
const pushed: string[] = [];
const controller: SpreadsheetRowsController = { async prepare() {}, close() {}, filterChanged() {} };
mock.module("@/shared/datagrid/complete-grid-rows", () => ({
  ...completeGrid,
  useCompleteGridRows(input: HookInput) {
    hookInput = input;
    return {
      key: JSON.stringify(input.query), rows: completeRows ?? input.rows, filterRows: controller,
      meta: completeRows ? { ...input.meta, page: 1, limit: completeRows.length, total: completeRows.length, totalPages: 1, hasNext: false, hasPrev: false } : input.meta,
      isComplete: completeRows !== null,
    };
  },
}));
mock.module("@/shared/datagrid/sms-ag-grid", () => ({
  SmsAgGrid(props: GridInput) { gridInput = props; return <div data-testid="grid" />; },
}));
mock.module("next/navigation", () => ({
  useRouter: () => ({ push(url: string) { pushed.push(url); }, replace() {}, refresh() {} }),
  usePathname: () => "/qc", useSearchParams: () => new URLSearchParams("divisionId=12"),
}));
afterAll(() => {
  mock.module("@/shared/datagrid/complete-grid-rows", () => completeGrid);
  mock.module("@/shared/datagrid/sms-ag-grid", () => smsAgGrid);
  mock.module("next/navigation", () => navigation);
});
const { QaWorkspaceShell } = await import("@/modules/qa/components/qa-workspace-shell");
const { QcShell } = await import("@/modules/qc/components/qc-shell");

const state: GridQueryState = {
  page: 2, limit: 100, search: "SYN", sortBy: "inspectionDate", sortDirection: "desc", view: null,
  filters: [
    { field: "divisionId", operator: "eq", value: "12" },
    { field: "carId", operator: "eq", value: "CAR-1" },
    { field: "dateFrom", operator: "eq", value: "2026-12-01" },
    { field: "dateTo", operator: "eq", value: "2026-12-17" },
  ],
};
const meta: GridMeta = { page: 2, limit: 100, total: 201, totalPages: 3, hasNext: true, hasPrev: true };
const qaRow = (qcId: string, coreId = "CORE-1"): QaInspectionRecord => ({
  qcId, coreId, carId: "CAR-1", unitName: "Unit sintetis", divisionId: 12, divisionName: "Divisi sintetis",
  inspectionDate: qcId === "QC-1" ? "2026-12-17" : "2026-12-16", panelName: null, jobName: "Job sintetis",
  inspectorId: null, inspectorName: null, qcLevel: null, resultStatus: "LOLOS", inspectionDurationMinutes: null,
  qcNotes: qcId, photoBeforeUrl: null, evidencePhotoUrl: null, issueType: null, issueArea: null,
  issueCause: null, priorityLevel: null, recommendation: null, followupStatus: null,
});
const qaReferences = { units: [], divisions: [], resultStatuses: [], priorityLevels: [], followupStatuses: [], issueTypes: [], issueAreas: [] };
const qcRow: QcQueueRecord = {
  coreId: "CORE-2", carId: "CAR-1", unitName: "Unit sintetis", customerName: null, divisionId: 12,
  divisionName: "Divisi sintetis", panelId: null, panelName: null, taskCategory: "MAIN", jobName: "Job sintetis",
  countdownStatus: "READY_QC", qcLastStatus: null, qcLevel: null, latestQcId: null, refWoId: null,
  waitingHours: 2, remainingHours: null, targetHours: null, deadlineDate: null, latestInspectionDate: null,
  latestInspectionNotes: null, photoBeforeUrl: null, evidencePhotoUrl: null, reworkPlanId: null,
  reworkTaskDate: null, reworkAssignedUserId: null, reworkAssignedUserName: null, reworkPlanStatus: null,
  linkedIssueId: null, openIssueCount: 0,
};
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; completeRows = null; pushed.length = 0; });

async function checkPageRequest(path: string) {
  const requests: URL[] = [];
  globalThis.fetch = mock(async (input: string | URL | Request) => {
    requests.push(new URL(input instanceof Request ? input.url : input));
    return new Response(null, { status: 403 });
  }) as typeof fetch;
  const result = await hookInput.fetchPage(3);
  expect(result.payload).toBeNull();
  expect(result.status).toBe(403);
  expect(requests.length).toBe(1);
  expect(requests[0]!.pathname).toBe(path);
  expect(requests[0]!.searchParams.get("page")).toBe("3");
  expect(requests[0]!.searchParams.get("limit")).toBe("100");
  expect(requests[0]!.searchParams.get("search")).toBe("SYN");
  expect(requests[0]!.searchParams.getAll("filter")).toEqual(state.filters.map(filter => `${filter.field}:${filter.operator}:${filter.value}`));
}

function expectCompletePaging(html: string) {
  expect(gridInput.filterRows).toBe(controller);
  expect(gridInput.pagination).not.toBe(true);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Sebelumnya<\/button>/);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Berikutnya<\/button>/);
}

test("QA loads raw inspection IDs, then groups all pages without losing same-job history", async () => {
  const rows = [qaRow("QC-1")];
  const fetch = mock(async () => { throw new Error("Unexpected eager fetch"); });
  globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
  renderToStaticMarkup(<QaWorkspaceShell {...{ rows, meta, state, references: qaReferences, canEdit: false }} />);
  expect(fetch).not.toHaveBeenCalled();
  expect(hookInput.rows).toBe(rows);
  expect(hookInput.rowKey).toBe("qcId");
  await checkPageRequest("/api/qa/inspections");
  const olderInspection = qaRow("QC-2");
  completeRows = [...rows, olderInspection, qaRow("QC-3", "CORE-3")];
  const html = renderToStaticMarkup(<QaWorkspaceShell {...{ rows, meta, state, references: qaReferences, canEdit: false }} />);
  expect(gridInput.rowData.length).toBe(2);
  expect(gridInput.rowData[0]!.inspections).toEqual([rows[0]!, olderInspection]);
  expect(gridInput.rowData[0]!.inspections![1]).toBe(olderInspection);
  expect(html).toContain("2 jobdesc dari 3 pemeriksaan");
  expectCompletePaging(html);
});

for (const [activeTab, endpoint] of [["ready", "queue"], ["rework", "rework"], ["recheck", "recheck"]] as const) {
  test(`QC ${activeTab} keeps its scoped endpoint, complete rows and selection identity`, async () => {
    const rows: QcQueueRecord[] = [];
    const props = { activeTab, rows, meta, state, references: { divisions: [], units: [], statuses: [], qcLevels: [] },
      summary: { readyCount: 0, recheckCount: 0, activeReworkCount: 0, finalReadyUnits: 0 },
      detail: null, finalChecklist: null, canSubmit: false, canValidate: false };
    const fetch = mock(async () => { throw new Error("Unexpected eager fetch"); });
    globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
    const initialHtml = renderToStaticMarkup(<QcShell {...props} />);
    expect(fetch).not.toHaveBeenCalled();
    expect(initialHtml).toContain("Halaman 2");
    expect(hookInput.rows).toBe(rows);
    expect(hookInput.rowKey).toBe("coreId");
    expect(hookInput.query).toEqual({ ...state, tab: activeTab });
    await checkPageRequest(`/api/qc/${endpoint}`);
    completeRows = [qcRow];
    const html = renderToStaticMarkup(<QcShell {...props} />);
    expect(gridInput.rowData[0]).toBe(qcRow);
    expect(html).toContain("1 - 1 dari 1 baris");
    expect(html).toContain("Halaman 1");
    expectCompletePaging(html);
    gridInput.onRowClicked({ data: qcRow });
    const selected = new URL(pushed[0]!, "https://synthetic.invalid").searchParams;
    expect(selected.get("coreId")).toBe(qcRow.coreId);
    expect(selected.get("carId")).toBe(qcRow.carId);
    expect(selected.get("tab")).toBe(activeTab);
  });
}
