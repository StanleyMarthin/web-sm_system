import { z } from "zod";

export const panelFindingInputSchema = z.object({
  id: z.string().uuid(),
  divisionId: z.number().int().positive(),
  initialFinding: z.string().trim().min(1).max(4000),
  workDescription: z.string().trim().max(4000).nullable(),
  photoIds: z.array(z.string().regex(/^[1-9]\d*$/u)).max(30).refine(ids => new Set(ids).size === ids.length),
  expectedVersion: z.number().int().positive().optional(),
}).strict();
export const panelFindingSchema = z.object({
  id: z.string().uuid(), panelId: z.number().int().positive(), divisionId: z.number().int().positive().nullable(),
  divisionName: z.string().nullable(), initialFinding: z.string(), workDescription: z.string().nullable(),
  createdBy: z.string().nullable(), createdByName: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(),
  version: z.number().int().positive(), canEdit: z.boolean(), legacySourceKey: z.string().nullable(),
  photos: z.array(z.object({ id: z.string(), url: z.string(), caption: z.string().nullable() })),
});
export const panelFindingsEnvelopeSchema = z.object({
  success: z.boolean(), message: z.string(), data: z.object({
    findings: z.array(panelFindingSchema),
    divisions: z.array(z.object({ value: z.number().int().positive(), label: z.string(), canWrite: z.boolean() })),
  }),
});
export type PanelFinding = z.infer<typeof panelFindingSchema>;
export type PanelFindingInput = z.infer<typeof panelFindingInputSchema>;
