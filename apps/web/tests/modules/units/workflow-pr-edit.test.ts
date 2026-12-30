import { afterEach, expect, mock, test } from "bun:test";
import { createWorkflowJobForm, submitWorkflowJobUpdate } from "@/modules/workflow-job/workflow-job-create";

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; mock.restore(); });

test("editing the first PR item preserves other details and binds revision and intent", async () => {
  let input: Record<string, unknown> = {};
  global.fetch = mock(async (_url, init) => {
    input = JSON.parse(String(init?.body));
    return Response.json({ success: true, message: "Updated", data: { prId: "SYN-PR", accTracking: "PENDING_ADV", status: "OPEN" } });
  });
  const context = { carId: "SYN-UNIT", panelId: 7, panelName: "Synthetic Panel", divisionId: "4" };
  const second = { detailId: "SYN-DETAIL-B", masterItemId: "SYN-SKU-B", itemName: "Second", qty: 2, uom: "pcs", originType: "LOKAL" as const,intent:"HUNTING" as const };
  const form = { ...createWorkflowJobForm(context, "PR"), operationKey: "synthetic-intent", expectedDocumentVersion: 3, title: "Updated first", qty: "4",prIntent:"PRICE_CHECK" as const, prItems: [
    { detailId: "SYN-DETAIL-A", masterItemId: "SYN-SKU-A", itemName: "First", qty: 1, uom: "pcs", originType: "LN" as const }, second,
  ] };
  const result = await submitWorkflowJobUpdate({ id: "SYN-PR", context, form, references: { divisions: [{ value: "4", label: "Synthetic" }], sections: [], jobTypes: [] } });
  expect(result.success).toBe(true);
  expect(input.expectedVersion).toBe(3);
  expect(input.operationKey).toBe("synthetic-intent");
  expect(input.businessEventKey).toBe("synthetic-intent");
  expect(input.items).toMatchObject([{ detailId: "SYN-DETAIL-A", masterItemId: "SYN-SKU-A", qty: 4, originType: "LN",intent:"PRICE_CHECK" }, second]);
});
