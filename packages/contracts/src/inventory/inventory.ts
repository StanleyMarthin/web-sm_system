import { z } from "zod";
import { materialCommandSchemas } from "./material";
import { assemblyCommandSchemas } from "./assembly";
import {lifecycleCommands} from "./lifecycle";
import {catalogCommands} from "./catalog";
import {partAllocationCommands} from "./part-allocation";
import { warehouseItemConditionSchema } from "../warehouse/warehouse";
export type {InventoryCatalogCommand} from "./catalog";
export type { MaterialCommand } from "./material";
export type { AssemblyCommand } from "./assembly";

const id = z.string().trim().min(1).max(36);
const actorId = z.string().trim().min(1).max(50);
export const inventoryQuantitySchema = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/u);
export const inventoryPositionSchema = z.object({
  locationId: z.number().int().positive(),
  ownerPartyId: id,
  custodianPartyId: id.nullable().optional(),
  conditionCode: z.string().trim().min(1).max(30),
  availabilityState: z.enum(["AVAILABLE", "HOLD", "UNVERIFIED", "PENDING_HANDOVER"]),
  inventoryItemId: id.nullable().optional(),
  stockCardItemId: id.nullable().optional(),
  lotId: id.nullable().optional(),
}).strict();

export const inventoryPostItemSchema = z.object({
  itemId: id,
  quantity: inventoryQuantitySchema,
  inputUomId:id.optional(),
  sourceBalanceId: id.nullable().optional(),
  destination: inventoryPositionSchema.nullable().optional(),
  presenceMove: z.boolean().default(false),
  reservationId: id.optional(),
  transactionItemId: id.optional(),
  loanId: id.optional(),
  materialUsageId: id.optional(),
  materialIssueId: id.optional(),
  substitutionApprovalId: id.optional(),
  partAllocationId: id.optional(),
  destinationMasterPanelId: z.number().int().positive().optional(),
}).strict().refine((item) => Boolean(item.sourceBalanceId || item.destination), "A movement needs a source or destination.")
  .refine((item) => /[1-9]/u.test(item.quantity) || item.presenceMove, "A zero quantity movement must move container presence.");

export const inventoryPostSchema = z.object({
  businessEventKey: z.string().trim().min(1).max(100),
  movementType: z.enum(["OPENING_BALANCE", "CUSTOMER_RECEIPT", "CUSTOMER_RETURN", "PURCHASE_RECEIPT", "QC_DISPOSITION", "HANDOVER", "PURCHASE_RETURN", "STORE", "TRANSFER", "LOAN_ISSUE", "LOAN_RETURN", "CONSUMPTION", "INSTALLATION", "VENDOR_DISPATCH", "VENDOR_RETURN", "CUSTODY_TRANSFER", "UNIT_TRANSFER", "ADJUSTMENT", "SCRAP", "LOSS", "REVERSAL"]),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  reversesMovementId: id.optional(),
  items: z.array(inventoryPostItemSchema).min(1).max(100),
}).strict();

const operation = {
  operationKey: z.string().trim().min(1).max(100),
  businessEventKey: z.string().trim().min(1).max(100),
};
const requestItem = z.object({
  itemId: id,
  quantity: inventoryQuantitySchema.refine((value) => /[1-9]/u.test(value), "Quantity must be positive."),
  purpose: z.enum(["LOAN", "INSTALL", "MATERIAL", "STORE"]),
  countdownId: id.nullable().optional(),
  masterPanelId: z.number().int().positive().nullable().optional(),
  returnDeadlineAt: z.string().datetime({ offset: true }).nullable().optional(),
}).strict();

export const warehouseRequestPolicySchema = z.object({
  version: z.number().int().positive(), needType: z.enum(["STANDARD","SUPPORT","ROUTINE","ROUTINE_TOOLS"]),
  category: z.string().min(1).max(50), purposes: z.array(z.enum(["LOAN","INSTALL","MATERIAL","STORE"])).min(1),
  requesterRoles: z.array(z.enum(["MEMBER","KD","KP","QA","PM","WAREHOUSE_HEAD"])).min(1),
}).strict();

export const inventoryCommandSchema = z.discriminatedUnion("action", [
  ...catalogCommands,
  ...partAllocationCommands,
  ...lifecycleCommands,
  ...materialCommandSchemas(inventoryPositionSchema),
  ...assemblyCommandSchemas,
  z.object({ ...operation, action:z.literal("PROPOSE_SUBSTITUTION"), requestItemId:id, expectedVersion:z.number().int().positive(), alternativeItemId:id, quantity:inventoryQuantitySchema.refine(value=>/[1-9]/u.test(value),"Quantity must be positive."), notes:z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...operation, action:z.literal("DECIDE_SUBSTITUTION"), substitutionApprovalId:id, expectedVersion:z.number().int().positive(), decision:z.enum(["APPROVED","REJECTED"]), notes:z.string().trim().max(2000).optional() }).strict(),
  z.object({ ...operation, action:z.literal("REQUEST_POLICY"), itemId:id, policy:warehouseRequestPolicySchema }).strict(),
  z.object({ ...operation, action: z.literal("REQUEST"), carId: id, notes: z.string().max(4000).optional(), photoUrls: z.array(z.string().url()).max(20).optional(), itemCondition: warehouseItemConditionSchema.nullable().optional(), items: z.array(requestItem).min(1).max(100) }).strict(),
  z.object({ ...operation, action: z.literal("REVISE_REQUEST"), requestItemId: id, expectedVersion: z.number().int().positive(), quantity: inventoryQuantitySchema, reason: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...operation, action: z.literal("RESERVE"), balanceId: id, requestItemId: id, quantity: inventoryQuantitySchema, expiresAt: z.string().datetime({ offset: true }).optional() }).strict(),
  z.object({ ...operation, action: z.literal("RELEASE_RESERVATION"), reservationId: id }).strict(),
  z.object({ ...operation, action: z.literal("FULFILL"), requestItemId: id, expectedVersion: z.number().int().positive(), sourceBalanceId: id, destination: inventoryPositionSchema, quantity: inventoryQuantitySchema, reservationId: id.optional(), substitutionApprovalId:id.optional(),partAllocationId:id.optional(), presenceMove: z.boolean().default(false) }).strict(),
  z.object({ ...operation, action: z.literal("RETURN_LOAN"), loanId: id, sourceBalanceId: id, destination: inventoryPositionSchema, quantity: inventoryQuantitySchema, presenceMove: z.boolean().default(false) }).strict(),
  z.object({ ...operation, action: z.literal("TRANSFER_LOAN_CUSTODY"), loanId:id,sourceBalanceId:id,destination:inventoryPositionSchema,quantity:inventoryQuantitySchema,presenceMove:z.boolean().default(false),newBorrowerId:actorId }).strict(),
  z.object({ ...operation, action: z.literal("POST"), movementType: z.enum(["CUSTOMER_RECEIPT", "STORE", "TRANSFER", "CONSUMPTION", "INSTALLATION", "CUSTODY_TRANSFER", "UNIT_TRANSFER"]), occurredAt: z.string().datetime({ offset: true }).optional(), carId: id.optional(), destinationCarId:id.optional(), transferType:z.enum(["TEMPORARY","PERMANENT"]).optional(), replacementRequired:z.boolean().optional(), items: z.array(inventoryPostItemSchema).min(1).max(100), reason: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...operation, action: z.literal("REVERSE"), movementId: id, reason: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...operation, action: z.literal("STOCK_CARD"), carId: id, label: z.string().trim().min(1).max(255), items: z.array(z.object({ itemId: id, masterPanelId: z.number().int().positive().nullable().optional(), physicalItemType: z.enum(["INDIVIDUAL", "CONTAINER"]).optional(), serialNumber: z.string().max(100).optional() }).strict()).min(1).max(100) }).strict(),
  z.object({ ...operation, action: z.literal("COUNT"), balanceId: id, quantity: inventoryQuantitySchema, presence: z.boolean(), countedAt: z.string().datetime({ offset: true }), expectedVersion: z.string().regex(/^\d+$/u) }).strict(),
  z.object({ ...operation, action: z.literal("ADJUST_COUNT"), countId: id, reason: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...operation, action: z.literal("INCIDENT"), balanceId: id, incidentType: z.enum(["DAMAGE", "LOSS", "DISCREPANCY"]), occurredAt: z.string().datetime({ offset: true }).optional(), quantity: inventoryQuantitySchema, notes: z.string().trim().min(1).max(4000) }).strict(),
  z.object({ ...operation, action: z.literal("REPLENISHMENT_POLICY"), itemId: id, locationId: z.number().int().positive(), minimumQuantity: inventoryQuantitySchema, targetQuantity: inventoryQuantitySchema }).strict(),
  z.object({ ...operation, action: z.literal("ASSEMBLE"), parentInventoryItemId: id, componentInventoryItemId: id, detach: z.boolean().default(false) }).strict(),
]);

export type InventoryPosition = z.infer<typeof inventoryPositionSchema>;
export type InventoryPostItem = z.input<typeof inventoryPostItemSchema>;
export type InventoryPostCommand = z.input<typeof inventoryPostSchema>;
export type InventoryCommand = z.infer<typeof inventoryCommandSchema>;
export const inventoryActorIdSchema = actorId;

export const inventoryListSortFields:Record<string,readonly string[]>={
 replacements:["oldItem","newItem","unit","panel","oldQuantity","newQuantity","disposition","status","createdAt"],
 "part-allocations":["item","unit","panel","location","quantity","status","startedAt","endedAt"],
 transfers:["sourceUnit","destinationUnit","transferType","status","createdAt"],requests:["requestNumber","unit","requester","status","createdAt"],loans:["item","borrower","deadline","status","issuedQuantity","returnedQuantity"],
 balances:["item","location","owner","custodian","quantity","condition","state"],dashboard:["item","location","quantity"],
 movements:["type","actor","occurredAt","postedAt"],reservations:["quantity","status","expiresAt"],counts:["referenceQuantity","physicalQuantity","varianceQuantity","countedAt","status"],
 "physical-items":["item","type","serialNumber","unit"],storage:["name"],"stock-cards":["label","unit","item"],incidents:["type","quantity","status","occurredAt","createdAt"],
 replenishment:["item","warehouse","status","minimumQuantity","targetQuantity"],assembly:["parentItem","componentItem","joinedAt","detachedAt"],substitutions:["requestedItem","alternativeItem","quantity","decision","createdAt"],"material-issues":["item","quantity","consumedQuantity","returnedQuantity","remainingQuantity","createdAt"],
};
export interface InventoryReadOptions {
  catalog?:"uoms"|"lots"|"conversions"|"groups"|"categories"|"conditions"|"panelMappings"|"alternatives"|"locationRules"|"parties";
  offset?: number;
  limit?: number;
  reference?: keyof InventoryWorkspace["references"];
  search?: string;
  status?:string;
  sortBy?:string;
  sortDirection?:"asc"|"desc";
  requestId?:string;
  parentId?:string;
  panelId?:number;
}

export interface InventoryWorkspace {
  actorId?: string;
  rows: Array<Record<string, unknown>>;
  pagination?: { offset: number; limit: number; total: number; hasMore: boolean };
  referenceMeta?: Record<string, { limit: number; returned: number; truncated: boolean }>;
  references: {
    partySubjects?:Array<{id:string;name:string}>;
    uoms?:Array<{id:string;name:string}>;
    lots?:Array<{id:string;name:string}>;
    groups?:Array<{id:string;name:string}>;
    categories?:Array<{id:string;name:string}>;
    locationRules?:Array<{id:number;name:string;version:number;parentLocationId?:number|null}>;
    items: Array<{ id: string; name: string; category: string; unit: string | null; itemCode?: string | null; partNumber?: string | null; requestPolicyVersion?:number;version?:number;groupId?:string|null;categoryId?:string|null }>;
    positions: Array<{ id: string; label: string; itemId: string; quantity: string; availableQuantity: string; version:string;
      locationId?: number; ownerPartyId?: string; custodianPartyId?: string | null; conditionCode?: string; availabilityState?: string;
      inventoryItemId?: string | null; stockCardItemId?: string | null; lotId?: string | null; presence?: boolean;
    }>;
    requestItems: Array<{ id: string; label: string; version: number; quantity: string; fulfilledQuantity: string; searchVersion?:number; searchStatus?:string; searchDeadlineAt?:string|null;
      requestId?:string;requestNumber?:string|null;carId?:string|null;divisionId?:number;itemId?:string;itemName?:string;uom?:string;masterPanelId?:number|null;countdownId?:string|null;requestStatus?:string;purpose?:string }>;
    partTransfers?:Array<{id:string;label:string;movementId:string;status:string}>;
    movementItems?:Array<{id:string;label:string;movementId:string}>;
    replacementReceipts?:Array<{id:string;label:string;carId:string}>;
    replacementInstallations?:Array<{id:string;label:string;carId:string;masterPanelId?:number|null}>;
    replacements?:Array<{id:string;label:string;version:number;status:string}>;
    incidents?:Array<{id:string;label:string;version:number;status:string}>;
    partAllocations?:Array<{id:string;label:string;balanceId:string;masterPanelId:number;carId:string;quantity:string}>;
    loans: Array<{ id: string; label: string; quantity: string; returnedQuantity: string;requestId?:string;requestItemId?:string;itemId?:string;borrowerId?:string }>;
    substitutions?: Array<{ id: string; label: string; requestItemId: string; version: number; alternativeItemId: string; quantity: string; decision: string }>;
    materialIssues?: Array<{ id: string; label: string; requestItemId: string; balanceId: string; quantity: string; consumedQuantity: string; returnedQuantity: string; remainingQuantity: string }>;
    units: Array<{ id: string; name: string }>;
    parties: Array<{ id: string; name: string; type: string; employeeId?:string|null }>;
    locations: Array<{ id: number; name: string }>;
    reservations: Array<{id:string;label:string}>;
    movements: Array<{id:string;label:string}>;
    counts: Array<{id:string;label:string}>;
    physicalItems: Array<{id:string;label:string;itemId?:string;stockCardItemId?:string|null}>;
    conditions?:Array<{id:string;name:string}>;
    masterPanels?:Array<{id:string;label:string;carId:string}>;
    countdownJobs?:Array<{id:string;label:string;carId:string;panelId:number|null}>;
  };
  summary: Record<string, string | number>;
  asOf: string;
}

export interface InventoryCommandResult {
  approvalStartError?:string;
  id: string;
  status: string;
  version?: number;
  movementId?: string;
}
