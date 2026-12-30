import { z } from "zod";

const correction = {
  operationKey: z.string().min(8).max(100),
  businessEventKey: z.string().min(8).max(160),
  inspectionId: z.string().trim().min(1).max(36),
  expectedVersion: z.number().int().positive(),
  acceptedQty: z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/u),
  rejectedQty: z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/u),
  reason: z.string().trim().min(1).max(2000),
};

export const purchaseQcCorrectionSchemas = [
  z.object({ ...correction, type: z.literal("receipt.correct-inspection") }).strict(),
  z.object({ ...correction, type: z.literal("wov.correct-inspection") }).strict(),
] as const;

export const purchaseQcCorrectionSchema = z.discriminatedUnion("type", purchaseQcCorrectionSchemas);
export type PurchaseQcCorrection = z.infer<typeof purchaseQcCorrectionSchema>;
