import { z } from "zod";
import type { JobPlanRuntimePlannerDraft } from "./job-plan-planner";

const localDraftSchema = z.object({
  clientId: z.string().min(1), isNew: z.literal(true),
  sourceType: z.enum(["countdown", "additional"]), workMode: z.enum(["normal", "overtime"]),
  coreId: z.string(), divisionId: z.number().int().positive().nullable(), carId: z.string(),
  panelId: z.number().int().positive().nullable(), panelName: z.string().nullable().optional(),
  panelCustomNote: z.string().max(150).nullable().optional(),
  jobTypeId: z.string(), jobTypeName: z.string(), employeeId: z.string(), taskDate: z.string(),
  startTime: z.string(), durationText: z.string(), targetTotalText: z.string().optional(),
  deadlineDate: z.string().nullable().optional(), jobDescription: z.string(), initialFinding: z.string(),
  note: z.string(), isOvertime: z.boolean(), isRework: z.boolean(), isPriority: z.boolean(),
  urgent: z.boolean().optional(), isNonTechnicalJob: z.boolean().optional(),
  replacesPlanId: z.string().nullable().optional(), error: z.string().nullable(),
});

export function restoreLocalJobPlanDrafts(raw: string | null): JobPlanRuntimePlannerDraft[] {
  try {
    const parsed = z.array(localDraftSchema).max(100).safeParse(JSON.parse(raw ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}
