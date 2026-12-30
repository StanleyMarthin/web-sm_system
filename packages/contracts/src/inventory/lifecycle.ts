import {z} from "zod";
const id=z.string().trim().min(1).max(36),notes=z.string().trim().min(1).max(2000);
const operation={operationKey:z.string().trim().min(1).max(100),businessEventKey:z.string().trim().min(1).max(100)};
const quantity=z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/u).refine(value=>/[1-9]/u.test(value));
export const lifecycleCommands=[
 z.object({...operation,action:z.literal("UPDATE_REQUEST_SEARCH"),requestItemId:id,expectedVersion:z.number().int().positive(),status:z.enum(["SEARCHING","FOUND","READY"]),deadlineAt:z.string().datetime({offset:true}).nullable().optional(),notes}).strict(),
 z.object({...operation,action:z.literal("REALLOCATE_RESERVATION"),reservationId:id,targetRequestItemId:id,quantity,notes}).strict(),
 z.object({...operation,action:z.literal("INVESTIGATE_INCIDENT"),incidentId:id,expectedVersion:z.number().int().positive(),status:z.enum(["INVESTIGATING","RESOLVED"]),notes}).strict(),
 z.object({...operation,action:z.literal("SETTLE_REPLACEMENT"),transferId:id,originalMovementItemId:id,replacementMovementItemId:id,quantity,notes}).strict(),
 z.object({...operation,action:z.literal("RECORD_REPLACEMENT"),oldReceiptItemId:id,newInstallationItemId:id,masterPanelId:z.number().int().positive(),oldQuantity:quantity,newQuantity:quantity,disposition:z.enum(["STORE","RETURN_CUSTOMER","SCRAP"]),reason:notes}).strict(),
 z.object({...operation,action:z.literal("REPLACEMENT_DISPOSITION"),replacementId:id,expectedVersion:z.number().int().positive(),disposition:z.enum(["RETURN_CUSTOMER","SCRAP"]),reason:notes}).strict(),
] as const;
export type InventoryLifecycleCommand=z.infer<typeof lifecycleCommands[number]>;
