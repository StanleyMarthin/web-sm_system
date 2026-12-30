import { z } from "zod";

const id = z.string().trim().min(1).max(36);
export const inventoryReportSortFields:Record<string,string[]>={
  positions:["item","unit","location","owner","custodian","unitName","openingQuantity","inQuantity","outQuantity","closingQuantity","presenceInCount","presenceOutCount"],
  material:["item","unit","unitName","job","division","consumedQuantity","reversedQuantity","netQuantity","usageCount"],
  deadstock:["item","unit","location","owner","quantity","firstReceiptAt","lastUsageAt","status"],
  turnover:["item","unit","owner","openingQuantity","closingQuantity","averageQuantity","usedQuantity","turnoverRatio","calculationStatus"],
};

export const inventoryReportQuerySchema = z.object({
  report: z.enum(["positions", "material", "deadstock", "turnover"]),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  timeBasis: z.enum(["occurred", "posted"]).default("occurred"),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  itemId: id.optional(),
  locationId: z.coerce.number().int().positive().optional(),
  carId: id.optional(),
  countdownId: id.optional(),
  divisionId: z.coerce.number().int().positive().optional(),
  search:z.string().trim().max(200).optional(),
  sortBy:z.string().max(40).optional(),
  sortDirection:z.enum(["asc","desc"]).default("asc"),
}).strict().superRefine((query, context) => {
  const duration = Date.parse(query.to) - Date.parse(query.from);
  if (duration <= 0 || duration > 366 * 24 * 60 * 60 * 1000) {
    context.addIssue({ code: "custom", path: ["to"], message: "Periode laporan harus lebih dari nol dan maksimal 366 hari." });
  }
  if (query.report !== "material" && (query.countdownId || query.divisionId)) {
    context.addIssue({ code: "custom", path: ["report"], message: "Filter pekerjaan dan divisi tersedia pada laporan pemakaian bahan." });
  }
  if(["deadstock","turnover"].includes(query.report)&&query.timeBasis!=="occurred")context.addIssue({code:"custom",path:["timeBasis"],message:"Laporan pemakaian stok memakai tanggal kejadian aktual."});
  if(query.sortBy&&!inventoryReportSortFields[query.report].includes(query.sortBy))context.addIssue({code:"custom",path:["sortBy"],message:"Urutan tidak tersedia pada laporan ini."});
});

export type InventoryReportQuery = z.infer<typeof inventoryReportQuerySchema>;

export interface InventoryReportResult {
  report: InventoryReportQuery["report"];
  from: string;
  to: string;
  timeBasis: InventoryReportQuery["timeBasis"];
  rows: Array<Record<string, unknown>>;
  pagination: { offset: number; limit: number; total: number; hasMore: boolean };
  summary: Record<string, string | number>;
  asOf: string;
}
