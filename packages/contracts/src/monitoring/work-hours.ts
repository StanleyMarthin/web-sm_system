import { z } from "zod";

export const workHoursDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine((value) => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Tanggal tidak valid.");

export function workHoursWeekDates(value: string): string[] {
  const date = new Date(`${workHoursDateSchema.parse(value)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(date);
    day.setUTCDate(day.getUTCDate() + index);
    return day.toISOString().slice(0, 10);
  });
}

const minutesSchema = z.number().int().min(0).max(1440);
export const workHoursControlSchema = z.object({
  id: z.string(),
  employeeId: z.string(),
  workDate: workHoursDateSchema,
  normalMinutes: minutesSchema,
  overtimeMinutes: minutesSchema,
  note: z.string(),
  version: z.number().int().positive(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const saveWorkHoursControlSchema = z.object({
  employeeId: z.string().trim().min(1).max(50),
  workDate: workHoursDateSchema,
  normalMinutes: minutesSchema,
  overtimeMinutes: minutesSchema,
  note: z.string().trim().min(1, "Catatan wajib diisi.").max(2000),
  expectedVersion: z.number().int().positive().nullable(),
}).strict().refine((value) => value.normalMinutes + value.overtimeMinutes <= 1440, {
  message: "Total jam kerja dalam satu hari maksimal 24 jam.",
});

export const deleteWorkHoursControlSchema = z.object({ expectedVersion: z.number().int().positive() }).strict();

export const monitoringHistoryEntrySchema = z.object({
  id: z.string(),
  planId: z.string(),
  reviewerId: z.string().nullable(),
  reviewerName: z.string(),
  reviewerRole: z.string().nullable(),
  sequence: z.number().int().positive(),
  workDate: workHoursDateSchema,
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  workedMinutes: minutesSchema.nullable(),
  status: z.string().nullable(),
  progress: z.number().min(0).max(100).nullable(),
  note: z.string().nullable(),
});

export const monitoringHistoryEnvelopeSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  data: z.object({ entries: z.array(monitoringHistoryEntrySchema) }),
});

export const workHoursMetadataSchema = z.object({
  weekStartDate: workHoursDateSchema,
  dates: z.array(workHoursDateSchema).length(7),
  defaultNormalMinutes: z.record(workHoursDateSchema, minutesSchema),
  employees: z.array(z.object({
    employeeId: z.string(),
    employeeName: z.string(),
    divisionId: z.number().int().nullable(),
    divisionName: z.string(),
    canManageHours: z.boolean(),
  })),
  units: z.array(z.object({ value: z.string(), label: z.string() })),
  controls: z.array(workHoursControlSchema),
  monitoring: z.array(monitoringHistoryEntrySchema).default([]),
  canManageControlHours: z.boolean(),
  storageAvailable: z.boolean(),
});

export const workHoursEnvelopeSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  data: workHoursMetadataSchema,
});

export type WorkHoursControl = z.infer<typeof workHoursControlSchema>;
export type SaveWorkHoursControl = z.infer<typeof saveWorkHoursControlSchema>;
export type WorkHoursMetadata = z.infer<typeof workHoursMetadataSchema>;
export type MonitoringHistoryEntry = z.infer<typeof monitoringHistoryEntrySchema>;
