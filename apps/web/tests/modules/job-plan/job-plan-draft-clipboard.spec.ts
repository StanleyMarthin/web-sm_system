import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { parseClipboardTsv } from "../../../shared/datagrid/clipboard";
import { changeJobPlanDraftTime, createJobPlanRuntimeDraft } from "../../../modules/job-plan/job-plan-planner";

const source = ts.createSourceFile("planner.tsx", readFileSync(new URL("../../../modules/job-plan/components/job-plan-planner-shell.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let handler: ts.FunctionDeclaration | undefined;
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "handleGridKeyDown") handler = node;
  ts.forEachChild(node, visit);
}
visit(source);
if (!handler) throw new Error("Planner clipboard handler missing");
const code = ts.transpile(handler.getText(source), { target: ts.ScriptTarget.ES2022 });

async function paste(start: "A" | "B", text: string, order: Array<"A" | "B"> = ["A", "B"], editingSaved = true) {
  const rows = {
    A: { ...createJobPlanRuntimeDraft(null), clientId: "A", ...(editingSaved ? { editPlanId: "PLAN-A", sharedDraftId: "A", editVersion: 1 } : {}), carId: "CAR-A", coreId: "CORE-A", employeeId: "PIC-A", taskDate: "2026-12-17", startTime: "08:00", durationText: "01:00" },
    B: { ...createJobPlanRuntimeDraft(null), clientId: "B", ...(editingSaved ? { editPlanId: "PLAN-B", sharedDraftId: "B", editVersion: 1 } : {}), carId: "CAR-B", coreId: "CORE-B", employeeId: "PIC-B", taskDate: "2026-12-17", startTime: "08:00", durationText: "01:00" },
  };
  type Row = typeof rows.A;
  let edited: Row[] = [rows.B, rows.A];
  let drafts: Row[] = editingSaved ? [] : [rows.B, rows.A];
  let error: string | null = null;
  const gridApi = { getDisplayedRowAtIndex: (index: number) => order[index] ? { data: rows[order[index]!] } : undefined };
  const deps = {
    canCreate: true, mode: "planner", selfNonTechnicalOnly: false,
    navigator: { clipboard: { readText: async () => text } },
    parseClipboardTsv, selectedContext: null, editDrafts: editingSaved ? edited : [], drafts,
    changeJobPlanDraftTime, gridApi, createJobPlanRuntimeDraft,
    normalizeDraftSelection: () => { throw new Error("Clock-only paste must retain existing references"); },
    setError: (value: string) => { error = value; },
    setEditDrafts: (update: (current: Row[]) => Row[]) => { edited = update(edited); },
    setDrafts: (value: Row[]) => { drafts = value; },
  };
  const fn = new Function(...Object.keys(deps), `${code}; return handleGridKeyDown;`)(...Object.values(deps));
  await fn({
    event: { key: "v", ctrlKey: true, preventDefault() {} }, column: { getColId: () => "startTime" },
    data: rows[start], rowIndex: order.indexOf(start), api: { getDisplayedRowCount: () => order.length },
  });
  return { rows: editingSaved ? edited : drafts, error };
}

test("paste below the last visible saved draft cannot wrap into the draft above", async () => {
  const result = await paste("B", "09:00\n10:00");
  expect(result.rows.find((row) => row.clientId === "A")?.startTime).toBe("08:00");
  expect(result.rows.find((row) => row.clientId === "B")?.startTime).toBe("09:00");
  expect(result.rows).toHaveLength(2);
});

test("saved-draft paste follows visible rows even when state order differs", async () => {
  const result = await paste("A", "09:00\t11:00\n13:00\t15:00");
  expect(result.rows.find((row) => row.clientId === "A")).toMatchObject({ startTime: "09:00", durationText: "02:00", sharedDraftId: "A", coreId: "CORE-A", carId: "CAR-A", employeeId: "PIC-A" });
  expect(result.rows.find((row) => row.clientId === "B")).toMatchObject({ startTime: "13:00", durationText: "02:00", sharedDraftId: "B", coreId: "CORE-B", carId: "CAR-B", employeeId: "PIC-B" });
  expect(result.error).toBeNull();
});

test("filtered-out saved drafts are not paste destinations", async () => {
  const result = await paste("B", "09:00\n10:00", ["B"]);
  expect(result.rows.find((row) => row.clientId === "A")?.startTime).toBe("08:00");
});

test("local-draft paste also follows visible order rather than state order", async () => {
  const result = await paste("A", "09:00\n13:00", ["A", "B"], false);
  expect(result.rows.find((row) => row.clientId === "A")?.startTime).toBe("09:00");
  expect(result.rows.find((row) => row.clientId === "B")?.startTime).toBe("13:00");
});

test("an invalid later pasted clock leaves every previous draft unchanged", async () => {
  const result = await paste("A", "09:00\n25:00");
  expect(result.rows.every((row) => row.startTime === "08:00")).toBe(true);
  expect(result.error).toBeTruthy();
});
