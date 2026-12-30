import { z } from "zod";

export const purchaseReportSortFields = {
  workload: ["employee", "activeHunterItems", "activeAdminItems", "currentArrivedItems", "newAssignments", "endedAssignments", "sourcingEvents", "sourcedItems", "processedOrders", "postedReceipts", "postedHandovers", "postedReturns"],
  orders: ["currency", "unit", "orderCount", "lineCount", "quantity", "amount", "draftAmount", "pendingRevisionAmount", "approvedQuantity", "approvedAmount", "releasedAmount", "purchasedAmount"],
  vendors: ["vendor", "vendorCode", "assignmentCount", "completedAssignments", "cycleCount", "reworkCycles", "acceptedQcLines", "rejectedQcLines", "pendingQcLines", "timedCycles", "executionHours", "measuredDeadlineAssignments", "onTimeAssignments"],
} as const;

export const purchaseReportQuerySchema = z.object({
  report: z.enum(["workload", "orders", "vendors"]),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  employeeId: z.string().trim().min(1).max(50).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/u).optional(),
  search: z.string().trim().max(200).optional(),
  sortBy: z.string().max(40).optional(),
  sortDirection: z.enum(["asc", "desc"]).optional(),
}).strict().superRefine((query, context) => {
  const duration = Date.parse(query.to) - Date.parse(query.from);
  if (duration <= 0 || duration > 366 * 24 * 60 * 60 * 1000) context.addIssue({ code: "custom", path: ["to"], message: "Periode laporan harus lebih dari nol dan maksimal 366 hari." });
  if (query.report !== "orders" && query.currency) context.addIssue({ code: "custom", path: ["currency"], message: "Filter mata uang tersedia pada laporan PO." });
  if (query.sortBy && !(purchaseReportSortFields[query.report] as readonly string[]).includes(query.sortBy)) context.addIssue({ code: "custom", path: ["sortBy"], message: "Kolom pengurutan tidak tersedia pada laporan ini." });
});

export type PurchaseReportQuery = z.infer<typeof purchaseReportQuerySchema>;

export interface PurchaseReportResult {
  report: PurchaseReportQuery["report"];
  from: string;
  to: string;
  rows: Array<Record<string, unknown>>;
  pagination: { offset: number; limit: number; total: number; hasMore: boolean };
  summary: Record<string, string | number>;
  asOf: string;
}
