import { gridMetaSchema, gridQueryStateSchema } from "@smsystem/contracts/grid";
import { galleryPhotoTypeSchema } from "../gallery/gallery";
import { z } from "zod";

export const countdownTaskCategorySchema = z.enum([
  "MAIN",
  "ADDITIONAL",
  "WO",
  "WOV",
]);

export const countdownStatusSchema = z.enum(["PLAN", "PROSES", "QC_READY", "DONE"]);

export const countdownRevisionStatusSchema = z.enum([
  "REQUESTED",
  "MO_REVIEW",
  "APPROVED",
  "REJECTED",
]);

const countdownRevisionDateSchema = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const countdownBoardRowSchema = z.object({
  countdownId: z.string(),
  carId: z.string(),
  unitName: z.string(),
  customerName: z.string().nullable(),
  divisionId: z.number().int().nullable(),
  divisionName: z.string().nullable(),
  panelId: z.number().int().nullable(),
  findingId: z.string().uuid().nullable().optional(),
  panelName: z.string().nullable(),
  componentName: z.string().nullable().optional(),
  sectionName: z.string().nullable(),
  workDescription: z.string().nullable().optional(),
  taskCategory: z.string(),
  jobTypeId: z.string().nullable(),
  jobTypeName: z.string().nullable(),
  prerequisiteCoreId: z.string().nullable().optional(),
  refWoId: z.string().nullable().optional(),
  picPlan: z.string().nullable().optional(),
  picName: z.string().nullable().optional(),
  requiredGrade: z.string().nullable().optional(),
  kpName: z.string().nullable().optional(),
  kdName: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  temuanAwal: z.string().nullable().optional(),
  keterangan: z.string().nullable().optional(),
  targetHoursInitial: z.number(),
  timeExtensionHours: z.number(),
  timeReductionHours: z.number().nonnegative().default(0).optional(),
  targetHoursRevised: z.number(),
  totalActualHours: z.number(),
  remainingHours: z.number(),
  overrunHours: z.number().nonnegative().default(0).optional(),
  workdayAlias: z.string().nullable().optional(),
  actualProgressPercent: z.number(),
  status: z.string(),
  extensionRequestStatus: countdownRevisionStatusSchema.nullable(),
  requestedExtensionHours: z.number().nonnegative(),
  requestedDeadline: z.string().nullable(),
  revisionReason: z.string().nullable(),
  countRevision: z.number().int().nonnegative(),
  startDate: z.string().nullable(),
  deadlineDate: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  isOverdue: z.boolean(),
});

export const countdownBoardEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.array(countdownBoardRowSchema),
  references: z.object({
    divisions: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
        code: z.string().nullable().optional(),
        parentId: z.number().int().nullable().optional(),
        parentName: z.string().nullable().optional(),
        parentCode: z.string().nullable().optional(),
      }),
    ),
    units: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
      }),
    ),
    panels: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
        carId: z.string().nullable().optional(),
        section: z.string().nullable().optional(),
        category: z.string().nullable().optional(),
      }),
    ),
    sections: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
      }),
    ).optional(),
    jobTypes: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
        divisionId: z.number().int().nullable().optional(),
        divisionName: z.string().nullable().optional(),
        divisionParentId: z.number().int().nullable().optional(),
        divisionParentName: z.string().nullable().optional(),
        divisionParentCode: z.string().nullable().optional(),
      }),
    ),
    employees: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
        divisionId: z.number().int().nullable().optional(),
        grade: z.string().nullable().optional(),
      }),
    ).optional(),
    grades: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
      }),
    ).optional(),
    taskCategories: z.array(
      z.object({
        label: z.string(),
        value: z.string(),
      }),
    ).optional(),
  }).optional(),
  canManage: z.boolean().optional(),
  canCreate: z.boolean().optional(),
  canUpdate: z.boolean().optional(),
  canDelete: z.boolean().optional(),
  canImport: z.boolean().optional(),
  canExport: z.boolean().optional(),
  meta: gridMetaSchema,
  query: gridQueryStateSchema,
});

export const countdownDetailPhotoSchema = z.object({
  photoId: z.string(),
  type: galleryPhotoTypeSchema,
  url: z.string(),
  caption: z.string().nullable(),
  uploader: z.string().nullable(),
  time: z.string(),
});

export const countdownDetailEntrySchema = z.object({
  detailId: z.string(),
  actualId: z.string().nullable(),
  entryType: z.string(),
  employeeId: z.string().nullable(),
  employeeName: z.string(),
  employeeRole: z.string().nullable(),
  employeeGrade: z.string().nullable().optional(),
  instruction: z.string().nullable().optional(),
  planNotes: z.string().nullable().optional(),
  workDate: z.string(),
  startTime: z.string(),
  finishTime: z.string(),
  billedHours: z.number().nullable(),
  rawDurationHours: z.number().nullable().optional(),
  progressPercent: z.number(),
  taskStatus: z.string(),
  dailyNotes: z.string().nullable(),
  photos: z.array(countdownDetailPhotoSchema),
});

export const countdownRevisionHistoryEntrySchema = z.object({
  revisionId: z.string(),
  countdownId: z.string(),
  revisionType: z.enum(["EXTENSION", "REDUCTION", "CORRECTION"]),
  reasonCode: z.string(),
  oldTargetHours: z.number().nullable(),
  newTargetHours: z.number().nullable(),
  deltaHours: z.number().nullable(),
  oldDeadlineDate: z.string().nullable(),
  newDeadlineDate: z.string().nullable(),
  reasonDetail: z.string().nullable(),
  changedBy: z.string().nullable(),
  employeeName: z.string().nullable(),
  createdAt: z.string(),
  referenceType: z.string().nullable(),
  referenceId: z.string().nullable(),
  approvalStatus: z.enum(["REQUESTED", "APPROVED", "REJECTED"]),
  status: countdownRevisionStatusSchema,
});

export const countdownDetailSchema = countdownBoardRowSchema.extend({
  workSteps: z.array(z.object({ stepId: z.string(), position: z.number().int().positive(), instruction: z.string() })).optional(),
  details: z.array(countdownDetailEntrySchema),
  revisionHistory: z.array(countdownRevisionHistoryEntrySchema).default([]).optional(),
});

export const countdownDetailEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.object({
    countdown: countdownDetailSchema,
  }),
  canManage: z.boolean().optional(),
  canCreate: z.boolean().optional(),
  canUpdate: z.boolean().optional(),
  canDelete: z.boolean().optional(),
  canImport: z.boolean().optional(),
  canExport: z.boolean().optional(),
  canRequestRevision: z.boolean().optional(),
  canApproveRevision: z.boolean().optional(),
  canApproveMoRevision: z.boolean().optional(),
  canReduceTarget: z.boolean().optional(),
});

export const countdownRevisionRequestSchema = z.object({
  requestedHours: z.number().nonnegative(),
  requestedDeadline: countdownRevisionDateSchema,
  reason: z.string().trim().min(1).max(1000),
  sourceType: z.string().trim().min(1).max(50).optional(),
  referenceId: z.string().trim().min(1).max(64).optional(),
}).refine(value => value.sourceType?.toUpperCase() !== "MONITORING" || Boolean(value.referenceId), {
  message: "Pekerjaan monitoring wajib dipilih.", path: ["referenceId"],
});

export const countdownRevisionDecisionSchema = z.object({
  isApproved: z.boolean(),
  approvedHours: z.number().nonnegative(),
  approvedDeadline: countdownRevisionDateSchema,
});

export const countdownTargetReductionSchema = z.object({
  commandId: z.string().trim().min(1).max(64),
  remainingMinutes: z.number().int().nonnegative().safe(),
  expectedTargetMinutes: z.number().int().nonnegative().safe(),
  expectedActualMinutes: z.number().int().nonnegative().safe(),
  reason: z.string().trim().min(1).max(1000),
  plan: z.object({ planId: z.string().trim().min(1).max(100), expectedVersion: z.number().int().positive() }).optional(),
}).refine(value => !value.plan || value.remainingMinutes > 0, { message: "Plan memerlukan sisa waktu lebih dari nol." });

export interface CountdownTargetReductionResult {
  countdownId: string;
  targetHours: number;
  remainingHours: number;
  planVersion?: number;
  reused: boolean;
}

export type CountdownTargetReduction = z.infer<typeof countdownTargetReductionSchema>;

export const countdownImportIssueSchema = z.object({
  rowNumber: z.number().int().nonnegative(),
  field: z.string(),
  message: z.string(),
  value: z.string().nullable(),
});

export const countdownImportResultSchema = z.object({
  inserted: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  issues: z.array(countdownImportIssueSchema),
});

export const countdownImportEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: countdownImportResultSchema,
});

export const countdownTemplateRowSchema = z.object({
  carId: z.string(),
  unitName: z.string().optional(),
  divisionId: z.string(),
  divisionName: z.string().optional(),
  panelId: z.string().optional(),
  panelName: z.string().optional(),
  taskCategory: countdownTaskCategorySchema,
  sectionName: z.string().optional(),
  workDescription: z.string().optional(),
  jobTypeId: z.string().optional(),
  jobTypeName: z.string().optional(),
  targetHoursInitial: z.number(),
  startDate: z.string().optional(),
  deadlineDate: z.string().optional(),
  prerequisiteCoreId: z.string().optional(),
  refWoId: z.string().optional(),
  note: z.string().optional(),
  temuanAwal: z.string().optional(),
  keterangan: z.string().optional(),
});

export const countdownCreateRequestSchema = z.object({
  carId: z.string().trim().min(1).max(100),
  divisionId: z.number().int().positive(),
  panelId: z.number().int().positive().nullable().optional(),
  findingId: z.string().uuid().nullable().optional(),
  taskCategory: countdownTaskCategorySchema.optional(),
  sectionName: z.string().trim().max(255).optional(),
  workDescription: z.string().trim().max(4000).nullable().optional(),
  workSteps: z.array(z.object({ instruction: z.string().trim().min(1).max(2000) })).max(100).optional(),
  jobTypeId: z.string().trim().min(1).max(100).nullable().optional(),
  targetHoursInitial: z.number().nonnegative(),
  startDate: z.string().trim().min(1).max(20).nullable().optional(),
  deadlineDate: z.string().trim().min(1).max(20),
  prerequisiteCoreId: z.string().trim().min(1).max(100).nullable().optional(),
  refWoId: z.string().trim().min(1).max(100).nullable().optional(),
  picPlan: z.string().trim().max(100).nullable().optional(),
  requiredGrade: z.string().trim().max(50).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  temuanAwal: z.string().trim().max(1000).nullable().optional(),
  keterangan: z.string().trim().max(1000).nullable().optional(),
  status: countdownStatusSchema.optional(),
});

export const countdownBatchCreateRequestSchema = z.object({
  operationKey: z.string().trim().min(1).max(64),
  items: z.array(countdownCreateRequestSchema.extend({ jobTypeId: z.string().trim().min(1).max(100), targetHoursInitial: z.number().positive() })).min(1).max(25),
}).superRefine(({ items }, ctx) => {
  const first = items[0];
  const jobs = new Set<string>();
  items.forEach((item, index) => {
    if (item.carId !== first.carId || item.panelId !== first.panelId || item.divisionId !== first.divisionId) ctx.addIssue({ code: "custom", path: ["items", index], message: "Semua pekerjaan harus pada Part dan divisi yang sama." });
    if (jobs.has(item.jobTypeId)) ctx.addIssue({ code: "custom", path: ["items", index, "jobTypeId"], message: "Jobdesc yang sama cukup diisi sekali." });
    jobs.add(item.jobTypeId);
  });
});

export const countdownBatchCreateEnvelopeSchema = z.object({
  success: z.boolean(), message: z.string(),
  data: z.object({ countdownIds: z.array(z.string()).min(1).max(25) }),
});
export type CountdownBatchCreateRequest = z.infer<typeof countdownBatchCreateRequestSchema>;

/**
 * Update countdown mengikuti aturan seragam: `null` mengosongkan nilai, `undefined` mempertahankan
 * nilai lama. Field wajib (carId, divisionId, targetHoursInitial, deadlineDate,
 * taskCategory, status) menolak `null` karena tidak punya arti "kosong".
 */
export const countdownUpdateRequestSchema = countdownCreateRequestSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "Minimal satu field wajib diisi untuk update countdown.",
  });

export type CountdownBoardRow = z.infer<typeof countdownBoardRowSchema>;
export type CountdownDetail = z.infer<typeof countdownDetailSchema>;
export type CountdownRevisionHistoryEntry = z.infer<typeof countdownRevisionHistoryEntrySchema>;
export type CountdownImportResult = z.infer<typeof countdownImportResultSchema>;
export type CountdownTemplateRow = z.infer<typeof countdownTemplateRowSchema>;
export type CountdownCreateRequest = z.infer<typeof countdownCreateRequestSchema>;
export type CountdownUpdateRequest = z.infer<typeof countdownUpdateRequestSchema>;
export type CountdownRevisionRequest = z.infer<typeof countdownRevisionRequestSchema>;
export type CountdownRevisionDecision = z.infer<typeof countdownRevisionDecisionSchema>;
