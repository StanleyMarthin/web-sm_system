import { z } from "zod";
import {wovLogisticsSchemas} from "./wov-logistics";
import {purchaseQcCorrectionSchemas} from "./qc-correction";

const id = z.string().trim().min(1).max(64);
const notes = z.string().trim().max(2000).nullable().optional().default(null);
const decimal = z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/u);
const quantity = decimal.refine(value => !/^0+(?:\.0+)?$/u.test(value), "Quantity must be positive.");
const currency = z.string().regex(/^[A-Z]{3}$/u);
const carrierId=z.string().regex(/^[1-9]\d{0,9}$/u).refine(value=>BigInt(value)<=4294967295n,"Invalid carrier identity.");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const common = { operationKey: z.string().min(8).max(100), businessEventKey: z.string().min(8).max(160) };
const allocation = z.object({ prItemId: id, qty: quantity }).strict();
const receiptPhysicalItem=z.object({itemType:z.enum(["INDIVIDUAL","CONTAINER"]),serialNumber:z.string().trim().max(255).optional(),quantity}).strict();
export const purchaseOrderLineSchema = z.object({
  poItemId: id.optional(),
  itemId: id, qty: quantity, unitPrice: decimal, uom: z.string().trim().min(1).max(30),
  allocations: z.array(allocation).max(100).default([]),
}).strict();

export const purchaseCommandSchema = z.discriminatedUnion("type", [
  ...wovLogisticsSchemas,
  ...purchaseQcCorrectionSchemas,
  z.object({ ...common, type: z.literal("request.accept"), subjectType: z.enum(["PR", "WOV"]), subjectId: id, expectedVersion: z.number().int().positive() }).strict(),
  z.object({ ...common,type:z.literal("request.complete-price-check"),prItemId:id,expectedVersion:z.number().int().positive(),notes:z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...common,type:z.literal("request.complete-information"),prItemId:id,expectedVersion:z.number().int().positive(),notes:z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...common,type:z.literal("request.cancel-remainder"),prItemId:id,expectedVersion:z.number().int().positive(),expectedProcessingVersion:z.number().int().positive(),quantity,reason:z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...common,type:z.literal("quotation.record"),vendorId:id,quotationNumber:z.string().trim().min(1).max(100),quotedDate:date,validUntil:date.nullable().optional().default(null),currency,documentUrl:z.string().url().max(2000).refine(value=>/^https?:\/\//u.test(value)).nullable().optional().default(null) }).strict(),
  z.object({ ...common, type: z.literal("responsibility.set"), employeeId: id, scopeCodes: z.array(z.string().regex(/^[A-Z_]{1,50}$/u)).max(20) }).strict(),
  z.object({ ...common, type: z.literal("assignment.set"), prItemId: id.optional(), wovId: id.optional(), employeeId: id, role: z.enum(["HUNTER", "ADMIN"]), assignmentReason:z.string().trim().min(1).max(2000).nullable().optional(),completionResult:z.string().trim().min(1).max(2000).nullable().optional() }).strict().refine(value=>Boolean(value.prItemId)!==Boolean(value.wovId),"Pilih satu item PR atau WOV untuk ditugaskan."),
  z.object({ ...common, type: z.literal("sourcing.record"), prItemId: id, vendorId: id.nullable().optional(), itemId: id.nullable().optional().default(null), qty: quantity.nullable().optional(), unitPrice: decimal.nullable().optional(), currency:currency.nullable().optional(), notes,quotationId:id.nullable().optional(),availability:z.enum(["UNKNOWN","AVAILABLE","PREORDER","UNAVAILABLE"]).optional(),leadTimeDays:z.number().int().nonnegative().max(3650).nullable().optional(),sourceUrl:z.string().url().max(2000).refine(value=>/^https?:\/\//u.test(value)).nullable().optional() }).strict().refine(value=>value.unitPrice==null||!!value.currency,"Isi mata uang jika harga diketahui.").refine(value=>!value.quotationId||!!value.vendorId,"Pilih vendor untuk dokumen penawaran.").refine(value=>(value.vendorId!=null&&value.qty!=null&&value.unitPrice!=null)||!!value.notes||!!value.sourceUrl,"Isi hasil pencarian atau tautan sumber jika penawaran belum lengkap."),
  z.object({...common,type:z.literal("carrier.save"),id:carrierId.optional(),code:z.string().trim().min(1).max(50),name:z.string().trim().min(1).max(255),active:z.boolean(),trackingUrl:z.string().url().max(2000).refine(value=>/^https?:\/\//u.test(value)).nullable().optional().default(null)}).strict(),
  z.object({ ...common, type: z.literal("vendor.save"), id: id.optional(), code: z.string().trim().min(1).max(50), name: z.string().trim().min(1).max(255), active: z.boolean(),vendorType:z.enum(["TOKO","SUPPLIER","BENGKEL_LUAR"]).optional(),contactName:z.string().trim().max(255).nullable().optional(),email:z.string().trim().email().max(254).nullable().optional(),suppliesGoods:z.boolean().optional(),providesServices:z.boolean().optional(),contactPhone:z.string().trim().max(50).nullable().optional(),address:z.string().trim().max(4000).nullable().optional(),notes:z.string().trim().max(4000).nullable().optional() }).strict(),
  z.object({ ...common, type: z.literal("order.create"), vendorId: id, currency, method: z.enum(["NORMAL", "EMERGENCY"]), items: z.array(purchaseOrderLineSchema).min(1).max(100) }).strict(),
  z.object({ ...common, type: z.literal("order.revise"), poId: id, expectedVersion: z.number().int().positive(), reason: z.string().trim().min(1).max(2000), items: z.array(purchaseOrderLineSchema).min(1).max(100) }).strict(),
  z.object({ ...common, type: z.literal("order.release"), poId: id, expectedVersion: z.number().int().positive(), approvalResultId: id }).strict(),
  z.object({ ...common, type: z.literal("order.purchase"), poId: id, expectedVersion: z.number().int().positive(), purchasedAt: z.string().datetime() }).strict(),
  z.object({ ...common, type: z.literal("order.number"), poId: id, poNumber: z.string().trim().min(1).max(100) }).strict(),
  z.object({ ...common, type: z.literal("shipment.create"), carrierId:carrierId.optional(),carrierName: z.string().trim().min(1).max(255).optional(), trackingNumber: z.string().trim().min(1).max(150).nullable().optional(), origin:z.string().trim().min(1).max(255).nullable().optional(),destination:z.string().trim().min(1).max(255).nullable().optional(), estimatedDeparture:z.iso.date().nullable().optional(), estimatedArrival: z.iso.date().nullable().optional().default(null), items: z.array(z.object({ poItemId: id, qty: quantity }).strict()).min(1).max(100) }).strict().refine(value=>Boolean(value.carrierId||value.carrierName),"Pilih ekspedisi atau isi nama ekspedisi.").refine(value=>!value.estimatedDeparture||!value.estimatedArrival||value.estimatedDeparture<=value.estimatedArrival,{path:["estimatedDeparture"],message:"Estimasi berangkat tidak boleh setelah estimasi tiba."}),
  z.object({ ...common, type:z.literal("shipment.track"),shipmentId:id,expectedVersion:z.number().int().positive(),status:z.enum(["IN_TRANSIT","DELAYED","ARRIVED"]),occurredAt:z.string().datetime(),notes:z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...common, type: z.literal("receipt.create"), poId: id, occurredAt:z.string().datetime({offset:true}).optional(),reason:z.string().trim().min(1).max(2000).optional(), items: z.array(z.object({ poItemId: id,receivedItemId:id.optional(), shipmentItemId:id.optional(), physicalItems:z.array(receiptPhysicalItem).min(1).max(100).optional(), qty: quantity, locationId: z.number().int().positive(), ownerPartyId: id, custodianPartyId: id.nullable().optional().default(null), conditionCode: z.string().trim().min(1).max(30),discrepancyNotes:z.string().trim().min(1).max(2000).nullable().optional() }).strict()).min(1).max(100).refine(items=>items.reduce((sum,item)=>sum+(item.physicalItems?.length??1),0)<=100,"Maksimal 100 identitas fisik per penerimaan.") }).strict().refine(value=>!value.occurredAt||!!value.reason,{path:["reason"],message:"Isi alasan jika waktu barang tiba berbeda dari waktu pencatatan."}),
  z.object({ ...common, type: z.literal("receipt.inspect"), grItemId: id, acceptedQty: decimal, rejectedQty: decimal, notes }).strict(),
  z.object({ ...common, type: z.literal("handover.create"), recipientEmployeeId: id, items: z.array(z.object({ grItemId: id, qty: quantity, locationId: z.number().int().positive(), custodianPartyId: id }).strict()).min(1).max(100) }).strict(),
  z.object({ ...common, type: z.literal("return.create"), reason: z.string().trim().min(1).max(2000), items: z.array(z.object({ grItemId: id, qty: quantity, sourceBalanceId: id, disposition: z.enum(["ACCEPTED", "REJECTED"]), resolution: z.enum(["REPLACE", "CANCEL", "CREDIT"]) }).strict()).min(1).max(100) }).strict(),
  z.object({ ...common, type: z.literal("wov.assign"), wovId: id, vendorId: id, targetAt: z.string().datetime().nullable().optional().default(null),executionLocation:z.enum(["ON_SITE","OFF_SITE"]).optional(),scopeDescription:z.string().trim().min(1).max(2000).optional(),agreedAmount:z.string().regex(/^\d{1,15}(?:\.\d{1,4})?$/u).nullable().optional(),currencyCode:currency.nullable().optional(), items: z.array(z.object({ wovItemId: id, qty: quantity }).strict()).min(1).max(100) }).strict().refine(value=>(value.agreedAmount==null)===(value.currencyCode==null),"Currency is required with an agreed amount."),
  z.object({ ...common, type: z.literal("wov.release"), assignmentId: id, expectedVersion: z.number().int().positive(), approvalResultId: id }).strict(),
  z.object({ ...common, type: z.literal("wov.cycle"), assignmentId: id, cycleType: z.enum(["INITIAL", "REWORK"]),executionResult:z.string().trim().min(1).max(2000).optional(),startedAt:z.string().datetime().optional(),completedAt:z.string().datetime().optional(), items: z.array(z.object({ assignmentItemId: id, qty: quantity, rejectedCycleItemId: id.nullable().optional().default(null) }).strict()).min(1).max(100) }).strict().refine(value=>!value.completedAt||!!value.startedAt&&new Date(value.completedAt)>=new Date(value.startedAt),"Completion must follow the start."),
  z.object({ ...common, type: z.literal("wov.inspect"), cycleItemId: id, acceptedQty: decimal, rejectedQty: decimal, notes }).strict(),
]);

export const purchaseSections = ["overview", "requests", "assignments", "sourcing", "orders", "shipments", "receiving", "handovers", "returns", "wov", "vendors", "reports"] as const;
export const purchaseSectionSchema = z.enum(purchaseSections);
export type PurchaseQueue = "all" | "incoming" | "mine";
export type PurchaseSection = z.infer<typeof purchaseSectionSchema>;
export const purchaseListSortFields = Object.fromEntries(purchaseSections.map(section=>[section,["number","title","status","qty","amount","updatedAt",...(section==="requests"?["unitName","divisionName","requesterName"]:[]),...(section==="shipments"?["estimatedArrival"]:[])]])) as unknown as Record<PurchaseSection,readonly string[]>;
export const purchaseWorkspaceQuerySchema=z.object({
  section:purchaseSectionSchema.default("overview"),queue:z.enum(["all","incoming","mine"]).default("all"),
  offset:z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),limit:z.coerce.number().int().min(1).max(500).default(100),
  search:z.string().trim().max(200).optional(),status:z.string().trim().regex(/^[A-Z_]{1,40}$/u).optional(),
  sortBy:z.string().optional(),sortDirection:z.enum(["asc","desc"]).default("desc"),
}).strict().superRefine((query,ctx)=>{if(query.sortBy&&!purchaseListSortFields[query.section].includes(query.sortBy))ctx.addIssue({code:"custom",path:["sortBy"],message:"Unsupported sort field."});});
export type PurchaseReadOptions=Partial<Pick<z.infer<typeof purchaseWorkspaceQuerySchema>,"offset"|"limit"|"search"|"status"|"sortBy"|"sortDirection">>;
export const purchaseDetailSections=["orders","shipments","receiving","handovers","returns","wov","sourcing","assignments","vendors"] as const;
export const purchaseDetailQuerySchema=z.object({section:z.enum(purchaseDetailSections),id,offset:z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),limit:z.coerce.number().int().min(1).max(100).default(25),historyOffset:z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0)}).strict();
export type PurchaseDetailQuery=z.infer<typeof purchaseDetailQuerySchema>;
export interface PurchaseDetailPage {rows:Array<Record<string,unknown>>;offset:number;limit:number;total:number;hasMore:boolean}
export interface PurchaseDocumentDetail {section:PurchaseDetailQuery["section"];id:string;header:Record<string,unknown>;lines:PurchaseDetailPage;history:PurchaseDetailPage;asOf:string}
export type PurchaseCommand = z.infer<typeof purchaseCommandSchema>;
export type PurchaseOrderLine = z.infer<typeof purchaseOrderLineSchema>;
export interface PurchaseRow {
  vendorType?:string;contactName?:string|null;email?:string|null;suppliesGoods?:boolean;providesServices?:boolean;contactPhone?:string|null;address?:string|null;notes?:string|null;
  id: string; number: string; title: string; status: string; unitId: string | null;
  vendorId: string | null; employeeId: string | null; qty: string | null;
  amount: string | null; currency: string | null; updatedAt: string | null;
  subjectId?:string;unitName?:string|null;divisionName?:string|null;requesterName?:string|null;processingEmployeeId?:string|null;approvalDecision?:string|null;receivedBy?:string|null;submittedBy?:string|null;
  subjectType?:"PR"|"WOV";requestItemId?:string;processingEmployeeName?:string|null;
  estimatedDeparture?:string|null;estimatedArrival?:string|null;
  version?:number;
  intent?:"PURCHASE"|"HUNTING"|"PRICE_CHECK";
  originalQuantity?:string;cancelledQuantity?:string;receivedQuantity?:string;remainingQuantity?:string;processingVersion?:number;
}
export interface PurchaseReference { id: string; label: string }
export interface PurchaseRequestReference extends PurchaseReference { version?: number; submittedBy?: string | null; receivedBy?: string | null;approvalDecision?:string|null }
export interface PurchaseWorkspace {
  rows: PurchaseRow[];
  references: {
    requests: PurchaseRequestReference[];
    carriers?:Array<PurchaseReference&{code:string;name:string;active:number;trackingUrl:string|null}>;
    quotations?:Array<PurchaseReference&{vendorId:string;currency:string}>;
    purchasingEmployees?:PurchaseReference[];
    requestItems: Array<PurchaseReference & { prId: string; itemId: string | null; qty: string; uom: string;version?:number;intent?:string;completedAt?:string|null;originalQuantity?:string;cancelledQuantity?:string;processingVersion?:number }>;
    vendors: PurchaseReference[]; employees: PurchaseReference[];
    items: Array<PurchaseReference & { uom: string; trackingPolicy?:string }>;
    locations: PurchaseReference[]; parties: Array<PurchaseReference&{type?:string;vendorId?:string|null}>;
    orders: Array<PurchaseReference & { version: number; makerId: string; pendingRevisionId: string | null; activeRevisionId: string | null }>;
    orderItems: Array<PurchaseReference & { poId: string; itemId: string; qty: string; unitPrice: string; uom: string; trackingPolicy?:string; allocations: Array<{ prItemId: string; qty: string }> }>;
    approvalResults: Array<PurchaseReference & { subjectType: "PO_REVISION" | "WOV_ASSIGNMENT"; subjectId: string; version: number }>;
    receiptItems: Array<PurchaseReference & { grId: string; poId: string; receivedQty: string; acceptedQty: string; rejectedQty: string; balanceId: string; acceptedBalanceId: string | null; rejectedBalanceId: string | null }>;
    wov: PurchaseRequestReference[];
    wovItems: Array<PurchaseReference & { wovId: string; qty: string }>;
    assignments: Array<PurchaseReference & { wovId: string; version: number; makerId: string;vendorId?:string;executionLocation?:string }>;
    assignmentItems: Array<PurchaseReference & { assignmentId: string; qty: string }>;
    cycleItems: Array<PurchaseReference & { assignmentId: string; assignmentItemId?:string;acceptedQty: string; rejectedQty: string }>;
    wovPositions?:Array<PurchaseReference&{assignmentItemId:string;itemId:string;quantity:string}>;
    wovDispatches?:Array<PurchaseReference&{assignmentItemId:string;quantity:string;returnedQuantity:string}>;
    wovRejectedReturns?:Array<PurchaseReference&{assignmentItemId:string;sourceBalanceId:string;quantity:string}>;
    vendorCustodians?:Array<PurchaseReference&{assignmentItemId:string;vendorId:string}>;
    wovCycleItems?:Array<PurchaseReference&{assignmentItemId:string;assignmentId:string;quantity:string}>;
    responsibilities: PurchaseReference[];
    conditions?:PurchaseReference[];
    shipments?:Array<PurchaseReference&{version:number;status:string}>;
    shipmentItems?:Array<PurchaseReference&{shipmentId:string;poItemId:string;poRevisionItemId?:string|null;revisionVersion?:number|null;qty:string;receivedQty:string}>;
    shipmentEvents?:Array<{id:string;label:string;shipmentId:string;status:string;occurredAt:string;notes:string;actor:string}>;
    returnSources?:Array<PurchaseReference&{grItemId:string;disposition:"ACCEPTED"|"REJECTED";quantity?:string}>;
  };
  summary: { openRequests: number; openOrders: number; pendingReceipts: number; activeVendorWork: number;incomingRequests?:number;myAssignments?:number };
  capabilities?:{canAcceptRequests:boolean};
  asOf: string;
  meta?: { offset: number; limit: number; total?:number; hasMoreRows: boolean; truncatedReferences: string[] };
}
export interface PurchaseCommandResult { id: string; status: string; version?: number; inspectionId?: string }
