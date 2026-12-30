import { z } from "zod";
import type { PurchaseWorkspace } from "./purchase";

export const purchaseReferenceKeys = ["carriers","requests", "requestItems", "vendors", "employees", "items", "locations", "parties", "orders", "orderItems", "receiptItems", "wov", "wovItems", "assignments", "assignmentItems", "cycleItems", "responsibilities", "approvalResults", "conditions", "shipments", "shipmentItems", "shipmentEvents", "returnSources","quotations","purchasingEmployees","wovPositions","wovDispatches","wovRejectedReturns","vendorCustodians","wovCycleItems"] as const satisfies ReadonlyArray<keyof PurchaseWorkspace["references"]>;
export const purchaseReferenceParentFields: Partial<Record<PurchaseReferenceKey, string>> = { requestItems: "prId", orderItems: "poId", receiptItems: "poId", wovItems: "wovId", assignments: "wovId", assignmentItems: "assignmentId", cycleItems: "assignmentId", shipmentItems: "poItemId", approvalResults: "subjectId", shipmentEvents: "shipmentId", returnSources: "grItemId",quotations:"vendorId",wovPositions:"assignmentItemId",wovDispatches:"assignmentItemId",wovRejectedReturns:"assignmentItemId",vendorCustodians:"assignmentItemId",wovCycleItems:"assignmentItemId" };
export const purchaseReferenceQuerySchema = z.object({
  reference: z.enum(purchaseReferenceKeys),
  search: z.string().trim().max(200).default(""),
  parentId: z.string().trim().min(1).max(64).optional(),
  disposition: z.enum(["ACCEPTED", "REJECTED"]).optional(),
  offset: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).strict().superRefine((query, context) => {
  if(["wovPositions","wovDispatches","wovRejectedReturns","vendorCustodians","wovCycleItems"].includes(query.reference)&&!query.parentId)context.addIssue({code:"custom",path:["parentId"],message:"Select the assignment item first."});
  if (query.parentId && !purchaseReferenceParentFields[query.reference]) context.addIssue({ code: "custom", path: ["parentId"], message: "Parent filtering is not available for this reference." });
  if (query.disposition && query.reference !== "returnSources") context.addIssue({ code: "custom", path: ["disposition"], message: "Disposition filtering is only available for return sources." });
});
export type PurchaseReferenceKey = typeof purchaseReferenceKeys[number];
export type PurchaseReferenceQuery = z.infer<typeof purchaseReferenceQuerySchema>;
export interface PurchaseReferencePage<K extends PurchaseReferenceKey = PurchaseReferenceKey> {
  reference: K;
  rows: NonNullable<PurchaseWorkspace["references"][K]>;
  meta: { offset: number; limit: number; total: number; hasMoreRows: boolean };
  asOf: string;
}
