import { z } from "zod";
import {
  gridMetaSchema,
  gridQueryStateSchema,
} from "../grid/grid";

export const jobPlanStatusSchema = z.string().trim().toUpperCase().pipe(z.enum([
  "DRAFT",
  "PENDING",
  "PENDING_ADV",
  "PENDING_KP",
  "PENDING_MP",
  "PLAN",
  "ONPROGRESS",
  "READY_QC",
  "DONE",
  "REJECTED",
  "CANCEL",
]));

export const jobPlanWindowSchema = z.enum(["daily", "weekly"]);

export const jobPlanModeSchema = z.enum(["all", "normal", "overtime"]);
export const jobPlanExportFormatSchema = z.enum(["csv", "xlsx", "pdf", "image"]);
export const jobPlanCreateModeSchema = z.enum(["normal", "overtime"]);
export const jobPlanWorkspaceSourceSchema = z.enum(["countdown", "wo", "additional"]);

export const jobPlanReferenceOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  code: z.string().nullable().optional(),
  isTeknis: z.boolean().nullable().optional(),
  isTechnical: z.boolean().nullable().optional(),
  parentId: z.number().int().nullable().optional(),
  parentName: z.string().nullable().optional(),
  parentCode: z.string().nullable().optional(),
});

export const jobPlanEmployeeOptionSchema = jobPlanReferenceOptionSchema.extend({
  divisionId: z.number().int().nullable(),
  divisionName: z.string().nullable().optional(),
});

export const jobPlanCountdownOptionSchema = jobPlanReferenceOptionSchema.extend({
  taskCategory: z.string().nullable().optional(),
  unitName: z.string(),
  carId: z.string(),
  panelId: z.number().int().positive().nullable().optional(),
  divisionId: z.number().int().nullable(),
  divisionName: z.string(),
  panelName: z.string().nullable().optional(),
  panelSectionName: z.string().nullable().optional(),
  jobName: z.string().nullable().optional(),
  workDescription: z.string().nullable().optional(),
  kpId: z.string().nullable().optional(),
  kpName: z.string().nullable().optional(),
  qaIds: z.array(z.string()).optional().default([]),
  qaNames: z.array(z.string()).optional().default([]),
  targetTotalHours: z.number().nullable().optional(),
  remainingHours: z.number(),
  availablePlanHours: z.number().nullable().optional(),
  progressPercent: z.number().nullable().optional(),
  status: z.string().nullable().optional(),
});

export const jobPlanUnitOptionSchema = jobPlanReferenceOptionSchema.extend({
  unitName: z.string(),
});

export const jobPlanWorkOrderOptionSchema = jobPlanReferenceOptionSchema.extend({
  carId: z.string(),
  unitName: z.string(),
  divisionId: z.number().int().nullable(),
  divisionName: z.string().nullable().optional(),
  panelName: z.string().nullable().optional(),
  estimatedHours: z.number(),
});

export const jobPlanPanelOptionSchema = jobPlanReferenceOptionSchema.extend({
  carId: z.string().nullable().optional(),
  panelName: z.string(),
  componentName: z.string().nullable().optional(),
  partName: z.string().nullable().optional(),
});

export const jobPlanJobTypeOptionSchema = jobPlanReferenceOptionSchema.extend({
  divisionId: z.number().int().nullable(),
  divisionName: z.string().nullable().optional(),
  divisionParentId: z.number().int().nullable().optional(),
  divisionParentName: z.string().nullable().optional(),
  divisionParentCode: z.string().nullable().optional(),
  jobName: z.string(),
});

const jobPlanRecordBaseSchema = z.object({
  planId: z.string(),
  coreId: z.string(),
  taskDate: z.string(),
  unitName: z.string(),
  divisionId: z.number().int().nullable(),
  divisionName: z.string(),
  panelName: z.string().nullable().optional(),
  panelSectionName: z.string().nullable().optional(),
  jobName: z.string().nullable().optional(),
  masterJobName: z.string().nullable().optional().catch(null),
  assignedUserId: z.string(),
  assignedUserName: z.string(),
  targetHours: z.number(),
  targetDailyHours: z.number().nullable().catch(null),
  targetTotalHours: z.number().nullable().catch(null),
  startTime: z.string().nullable(),
  finishTime: z.string().nullable(),
  isOvertime: z.boolean(),
  isPriority: z.boolean(),
  status: jobPlanStatusSchema,
  jobDescription: z.string(),
  instructionText: z.string().catch(""),
  note: z.string().nullable(),
  draftSourceType: z.string().trim().max(32).nullable().optional(),
  draftCarId: z.string().trim().max(100).nullable().optional(),
  draftPanelId: z.number().int().positive().nullable().optional(),
  draftJobTypeId: z.string().trim().max(100).nullable().optional(),
  draftDeadlineDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).nullable().optional(),
  draftIsRework: z.boolean().nullable().optional(),
  draftUrgent: z.boolean().nullable().optional(),
  draftReplacesPlanId: z.string().trim().min(1).max(100).nullable().optional(),
  draftLinkedPlanId: z.string().nullable().optional(),
  draftLinkedPlanVersion: z.number().int().positive().nullable().optional(),
  draftIsNonTechnicalJob: z.boolean().nullable().optional(),
  draftPanelCustomNote: z.string().trim().max(150).nullable().optional(),
  availablePlanHours: z.number().nullable().optional(),
  remainingHours: z.number().nullable(),
  progressPercent: z.number().nullable(),
  actualId: z.string().nullable().optional(),
  actualSubmittedToLedger: z.boolean().optional(),
  actualHistoricalUnbilled: z.boolean().optional(),
  actualStartTime: z.string().nullable().optional(),
  actualFinishTime: z.string().nullable().optional(),
  actualStatus: z.string().nullable().optional(),
  actualProgressPercent: z.number().nullable().optional(),
  actualBreakMinutes: z.number().nullable().optional(),
  actualNote: z.string().nullable().optional(),
  actualValidationStatus: z.string().nullable().optional(),
  actualValidationProgress: z.number().nullable().optional(),
  actualValidationNote: z.string().nullable().optional(),
  actualMonitoringNote: z.string().nullable().optional(),
  actualQcNote: z.string().nullable().optional(),
  actualQcResult: z.string().nullable().optional(),
  actualQcLevel: z.string().nullable().optional(),
  countdownStatus: z.string().nullable().optional(),
});

export const jobPlanRecordSchema = jobPlanRecordBaseSchema.transform((row) => ({
  ...row,
  masterJobName: row.masterJobName ?? row.jobName ?? row.jobDescription ?? row.panelName ?? null,
  instructionText: row.instructionText || row.jobDescription || "",
  targetDailyHours: row.targetDailyHours ?? row.targetHours,
}));

export const jobPlanSummarySchema = z.object({
  totalHours: z.number(),
  pendingCount: z.number().int().min(0),
  approvedCount: z.number().int().min(0),
  overtimeCount: z.number().int().min(0),
});

export const jobPlanGridReferenceSchema = z.object({
  employees: z.array(jobPlanEmployeeOptionSchema),
  divisions: z.array(jobPlanReferenceOptionSchema),
  units: z.array(jobPlanUnitOptionSchema),
  countdowns: z.array(jobPlanCountdownOptionSchema),
  workOrders: z.array(jobPlanWorkOrderOptionSchema),
  panels: z.array(jobPlanPanelOptionSchema),
  jobTypes: z.array(jobPlanJobTypeOptionSchema),
  statuses: z.array(jobPlanReferenceOptionSchema),
});

export const jobPlanGridQuerySchema = gridQueryStateSchema.extend({
  coreId: z.string().trim().min(1).max(64).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).default("2026-01-01"),
  window: jobPlanWindowSchema.default("daily"),
  mode: jobPlanModeSchema.default("normal"),
  dateStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).default("2026-01-01"),
  dateEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).default("2026-01-01"),
});

export const jobPlanGridEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.array(jobPlanRecordSchema),
  meta: gridMetaSchema,
  references: jobPlanGridReferenceSchema,
  query: jobPlanGridQuerySchema,
  summary: jobPlanSummarySchema,
});

export const jobPlanOptionKindSchema = z.enum([
  "divisions",
  "employees",
  "units",
  "panels",
  "jobdesc",
]);

export const jobPlanOptionsEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.array(z.union([
    jobPlanCountdownOptionSchema,
    jobPlanEmployeeOptionSchema,
    jobPlanUnitOptionSchema,
    jobPlanPanelOptionSchema,
    jobPlanReferenceOptionSchema,
  ])),
});

export const jobPlanPicLoadSchema = z.object({
  normal: z.object({
    used: z.number(),
    max: z.number(),
    remaining: z.number(),
  }),
  overtime: z.object({
    used: z.number(),
    max: z.number(),
    remaining: z.number(),
  }),
});

export const jobPlanPicLoadEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: z.object({
    employeeId: z.string(),
    taskDate: z.string(),
    capacity: jobPlanPicLoadSchema,
  }),
});

export const jobPlanMutationResultSchema = z.object({
  createdIds: z.array(z.string()).default([]),
  updatedPlanId: z.string().nullable().default(null),
  deletedPlanId: z.string().nullable().default(null),
  status: jobPlanStatusSchema.nullable().default(null),
});

export const jobPlanMutationEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: jobPlanMutationResultSchema,
});

const timeSchema = z
  .string()
  .trim()
  .regex(/^\d{2}:\d{2}$/u)
  .nullable()
  .optional();

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const durationHoursSchema = z.string().trim().regex(/^\d{1,3}:\d{2}$/u);
const nullableTextSchema = z.string().trim().max(255).nullable().optional().default(null);
const optionalNullableTextSchema = z.string().trim().max(255).nullable().optional();

export const jobPlanDraftItemSchema = z.object({
  coreId: z.string().trim().min(1).max(64),
  assignedUserId: z.string().trim().min(1).max(50),
  taskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  targetHours: z.number().positive().max(12),
  startTime: timeSchema.default(null),
  finishTime: timeSchema.default(null),
  jobDescription: z.string().trim().min(1).max(500),
  note: z.string().trim().max(500).nullable().optional().default(null),
  isOvertime: z.boolean().default(false),
  isPriority: z.boolean().default(false),
});

export const createJobPlanRequestSchema = jobPlanDraftItemSchema;

export const bulkCreateJobPlanRequestSchema = z.object({
  plans: z.array(jobPlanDraftItemSchema).min(1).max(100),
});

export const jobPlanWorkspaceDraftRowSchema = z.object({
  source: jobPlanWorkspaceSourceSchema,
  referenceId: z.string().trim().max(100).nullable().optional().default(null),
  carId: z.string().trim().max(100).nullable().optional().default(null),
  divisionId: z.number().int().positive().nullable().optional(),
  panelId: z.number().int().positive().nullable().optional().default(null),
  jobTypeId: z.string().trim().max(100).nullable().optional().default(null),
  jobTypeName: z.string().trim().max(150).nullable().optional().default(null),
  assignedUserId: z.string().trim().min(1).max(50),
  targetHours: z.number().positive().max(12),
  startTime: timeSchema.default(null),
  finishTime: timeSchema.default(null),
  jobDescription: z.string().trim().min(1).max(500),
  note: z.string().trim().max(500).nullable().optional().default(null),
  isPriority: z.boolean().default(false),
  isNonTechnicalJob: z.boolean().default(false),
  picPlan: z.string().trim().max(50).nullable().optional(),
  requiredGrade: optionalNullableTextSchema,
});

export const createJobPlanWorkspaceRequestSchema = z.object({
  mode: jobPlanCreateModeSchema,
  taskDate: isoDateSchema,
  deadlineDate: isoDateSchema,
  projectTargetHours: durationHoursSchema,
  isRework: z.boolean().default(false),
  rows: z.array(jobPlanWorkspaceDraftRowSchema).min(1).max(100),
});

export const createJobPlanAdditionalCountdownRequestSchema = z.object({
  carId: z.string().trim().max(100).nullable().optional().default(null),
  divisionId: z.number().int().positive(),
  panelId: z.number().int().positive().nullable().optional().default(null),
  panelCustomNote: z.string().trim().max(150).nullable().optional(),
  isNonTechnicalJob: z.boolean().default(false),
  urgent: z.boolean().optional(),
  jobTypeId: z.string().trim().max(100).nullable().optional().default(null),
  jobTypeName: z.string().trim().max(150).nullable().optional().default(null),
  taskDate: isoDateSchema,
  deadlineDate: isoDateSchema,
  // targetHours di sini adalah target total pekerjaan (bisa lintas hari), bukan target harian.
  targetHours: z.number().positive().max(24 * 30),
  jobDescription: z.string().trim().min(1).max(500),
  initialFinding: z.string().trim().max(1000).nullable().optional().default(null),
  note: z.string().trim().max(500).nullable().optional().default(null),
  picPlan: z.string().trim().max(50).nullable().optional(),
  requiredGrade: optionalNullableTextSchema,
}).superRefine((input, context) => {
  if (input.isNonTechnicalJob && input.jobDescription.length > 255) {
    context.addIssue({ code: "custom", path: ["jobDescription"], message: "Nama aktivitas maksimal 255 karakter." });
  }
  if (!input.isNonTechnicalJob) {
    if (!input.carId) context.addIssue({ code: "custom", path: ["carId"], message: "Pilih unit pekerjaan teknis." });
    if (!input.panelId) context.addIssue({ code: "custom", path: ["panelId"], message: "Pilih panel/part pekerjaan teknis." });
  }
});

export const createJobPlanAdditionalCountdownResponseSchema = z.object({
  coreId: z.string(),
  jobTypeId: z.string(),
  carId: z.string(),
  divisionId: z.number().int().nullable(),
  panelId: z.number().int().nullable(),
  unitName: z.string().nullable(),
  divisionName: z.string().nullable(),
  isNewJobType: z.boolean(),
  isNewCore: z.boolean(),
});

export const updateJobPlanRequestSchema = jobPlanDraftItemSchema.omit({
  coreId: true,
}).partial().extend({
  assignedUserId: z.string().trim().min(1).max(50).optional(),
  taskDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).optional(),
  targetHours: z.number().positive().max(12).optional(),
  jobDescription: z.string().trim().min(1).max(500).optional(),
});

export const updateJobPlanStatusRequestSchema = z.object({
  status: jobPlanStatusSchema,
  note: z.string().trim().max(500).nullable().optional().default(null),
});

export const jobPlanDraftRecordSchema = z.object({
  draftItemId: z.string().trim().min(1).max(120),
  replacesPlanId: z.string().trim().min(1).max(100).nullable().optional(),
  linkedPlanId: z.string().trim().min(1).max(100).nullable().optional(),
  linkedPlanVersion: z.number().int().positive().nullable().optional(),
  sourceType: z.string().trim().min(1).max(32).default("COUNTDOWN"),
  coreId: z.string().trim().max(64).nullable().optional().default(null),
  carId: z.string().trim().max(100).nullable().optional().default(null),
  unitName: nullableTextSchema,
  divisionId: z.number().int().nullable().optional().default(null),
  divisionName: nullableTextSchema,
  panelId: z.number().int().positive().nullable().optional().default(null),
  panelName: nullableTextSchema,
  panelCustomNote: z.string().trim().max(150).nullable().optional(),
  jobTypeId: z.string().trim().max(100).nullable().optional().default(null),
  jobName: nullableTextSchema,
  assignedUserId: z.string().trim().min(1).max(50),
  assignedUserName: nullableTextSchema,
  taskDate: isoDateSchema,
  targetHours: z.number().positive().max(12),
  startTime: timeSchema.default(null),
  finishTime: timeSchema.default(null),
  jobDescription: z.string().trim().min(1).max(500),
  note: z.string().trim().max(500).nullable().optional().default(null),
  isOvertime: z.boolean().default(false),
  isPriority: z.boolean().default(false),
  deadlineDate: isoDateSchema.nullable().optional().default(null),
  isRework: z.boolean().default(false),
  isNonTechnicalJob: z.boolean().default(false),
  urgent: z.boolean().optional(),
  picPlan: z.string().trim().max(50).nullable().optional(),
  requiredGrade: optionalNullableTextSchema,
});

export const saveJobPlanDraftRequestSchema = z.object({
  replaceItems: z.boolean().default(false),
  items: z.array(jobPlanDraftRecordSchema).min(1).max(200),
});

export const submitJobPlanDraftRequestSchema = z.object({
  draftItemIds: z.array(z.string().trim().min(1).max(120)).min(1).max(200),
});

export const deleteJobPlanDraftRequestSchema = z.object({
  draftItemIds: z.array(z.string().trim().min(1).max(120)).min(1).max(200),
});

export type JobPlanStatus = z.infer<typeof jobPlanStatusSchema>;
export type JobPlanMode = z.infer<typeof jobPlanModeSchema>;
export type JobPlanExportFormat = z.infer<typeof jobPlanExportFormatSchema>;
export type JobPlanCreateMode = z.infer<typeof jobPlanCreateModeSchema>;
export type JobPlanWindow = z.infer<typeof jobPlanWindowSchema>;
export type JobPlanWorkspaceSource = z.infer<typeof jobPlanWorkspaceSourceSchema>;
export type JobPlanOptionKind = z.infer<typeof jobPlanOptionKindSchema>;
export type JobPlanRecord = z.infer<typeof jobPlanRecordSchema>;
export type JobPlanSummary = z.infer<typeof jobPlanSummarySchema>;
export type JobPlanGridQuery = z.infer<typeof jobPlanGridQuerySchema>;
export type JobPlanGridReference = z.infer<typeof jobPlanGridReferenceSchema>;
export type JobPlanPicLoad = z.infer<typeof jobPlanPicLoadSchema>;
export type JobPlanDraftItem = z.infer<typeof jobPlanDraftItemSchema>;
export type CreateJobPlanRequest = z.infer<typeof createJobPlanRequestSchema>;
export type BulkCreateJobPlanRequest = z.infer<typeof bulkCreateJobPlanRequestSchema>;
export type JobPlanWorkspaceDraftRow = z.infer<typeof jobPlanWorkspaceDraftRowSchema>;
export type CreateJobPlanWorkspaceRequest = z.infer<typeof createJobPlanWorkspaceRequestSchema>;
export type CreateJobPlanAdditionalCountdownRequest = z.infer<typeof createJobPlanAdditionalCountdownRequestSchema>;
export type CreateJobPlanAdditionalCountdownResponse = z.infer<typeof createJobPlanAdditionalCountdownResponseSchema>;
export type UpdateJobPlanRequest = z.infer<typeof updateJobPlanRequestSchema>;
export type UpdateJobPlanStatusRequest = z.infer<typeof updateJobPlanStatusRequestSchema>;
export type JobPlanDraftRecord = z.infer<typeof jobPlanDraftRecordSchema>;
export type SaveJobPlanDraftRequest = z.infer<typeof saveJobPlanDraftRequestSchema>;
export type SubmitJobPlanDraftRequest = z.infer<typeof submitJobPlanDraftRequestSchema>;
export type DeleteJobPlanDraftRequest = z.infer<typeof deleteJobPlanDraftRequestSchema>;
