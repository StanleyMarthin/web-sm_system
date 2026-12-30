import { z } from "zod";
import type { InventoryPosition } from "./inventory";

const id = z.string().trim().min(1).max(36);
const quantity = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/u)
  .refine(value => /[1-9]/u.test(value), "Quantity must be positive.");
const operation = {
  operationKey: z.string().trim().min(1).max(100),
  businessEventKey: z.string().trim().min(1).max(100),
  materialIssueId: id,
  sourceBalanceId: id,
  quantity,
  presenceMove: z.boolean().default(false),
  notes: z.string().trim().max(2000).optional(),
};

export function materialCommandSchemas(position: z.ZodType<InventoryPosition>) {
  return [
    z.object({ ...operation, action: z.literal("CONSUME_MATERIAL") }).strict(),
    z.object({ ...operation, action: z.literal("RETURN_MATERIAL"), destination: position }).strict(),
  ] as const;
}

export type MaterialCommand = z.infer<ReturnType<typeof materialCommandSchemas>[number]>;
