import {z} from "zod";

const id=z.string().trim().min(1).max(64);
const quantity=z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/u).refine(value=>/[1-9]/u.test(value));
const common={operationKey:z.string().min(8).max(100),businessEventKey:z.string().min(8).max(160)};
export const wovLogisticsSchemas=[
 z.object({...common,type:z.literal("wov.dispatch"),assignmentItemId:id,sourceBalanceId:id,locationId:z.number().int().positive(),vendorCustodianPartyId:id,rejectedReturnId:id.optional(),qty:quantity}).strict(),
 z.object({...common,type:z.literal("wov.return"),dispatchId:id,cycleItemId:id,locationId:z.number().int().positive(),custodianPartyId:id.nullable().optional().default(null),qty:quantity}).strict(),
] as const;
export type WovLogisticsCommand=z.infer<typeof wovLogisticsSchemas[number]>;
