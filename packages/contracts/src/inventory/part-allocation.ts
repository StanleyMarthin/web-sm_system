import { z } from "zod";

const id = z.string().trim().min(1).max(36);
const operation = { operationKey: z.string().trim().min(1).max(100), businessEventKey: z.string().trim().min(1).max(100) };
const quantity = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/u).refine(value => /[1-9]/u.test(value), "Quantity must be positive.");

export const partAllocationCommands = [
  z.object({ ...operation, action: z.literal("ALLOCATE_PART"), balanceId: id, masterPanelId: z.number().int().positive(), quantity }).strict(),
  z.object({ ...operation, action: z.literal("RELEASE_PART_ALLOCATION"), allocationId: id }).strict(),
] as const;

export type InventoryPartAllocationCommand = z.infer<typeof partAllocationCommands[number]>;
