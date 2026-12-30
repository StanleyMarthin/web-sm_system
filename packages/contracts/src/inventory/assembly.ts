import { z } from "zod";

const id = z.string().trim().min(1).max(36);
const operation = {
  operationKey: z.string().trim().min(1).max(100),
  businessEventKey: z.string().trim().min(1).max(100),
};
const destination = { parentInventoryItemId: id, destinationLocationId: z.number().int().positive() };
export const assemblyCommandSchemas = [
  z.object({ ...operation, action: z.literal("SET_ASSEMBLY_COMPONENT"), parentItemId: id, componentItemId: id,
    quantity: z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/u).refine(value => /[1-9]/u.test(value), "Quantity must be positive.") }).strict(),
  z.object({ ...operation, ...destination, action: z.literal("MOVE_ASSEMBLY"), custodianPartyId: id.nullable().optional(), reason: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...operation, ...destination, action: z.literal("FULFILL_ASSEMBLY"), requestItemId: id, expectedVersion: z.number().int().positive(), custodianPartyId: id }).strict(),
  z.object({ ...operation, ...destination, action: z.literal("RETURN_ASSEMBLY"), custodianPartyId: id.nullable().optional() }).strict(),
] as const;

export type AssemblyCommand = z.infer<typeof assemblyCommandSchemas[number]>;
