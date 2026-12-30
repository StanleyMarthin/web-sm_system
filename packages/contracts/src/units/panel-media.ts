import { z } from "zod";
import { galleryPhotoTypeSchema } from "../gallery/gallery";

export const panelMediaSourceSchema = z.enum(["CATALOG", "INITIAL", "JOBDESC", "VENDOR", "SPF"]);

export const panelMediaRecordSchema = z.object({
  id: z.string(),
  url: z.string().url().refine((value) => ["http:", "https:"].includes(new URL(value).protocol)),
  caption: z.string().nullable(),
  source: panelMediaSourceSchema,
  sourceId: z.string(),
  label: z.string(),
  date: z.string().nullable(),
  photoType: galleryPhotoTypeSchema.nullable(),
  processUrl: z.string().regex(/^\/(?!\/)/u).nullable(),
  canDownload: z.boolean(),
  mediaType: z.enum(["PHOTO", "VIDEO"]).default("PHOTO"),
});

export const panelMediaDestinationSchema = z.object({
  id: z.string(),
  source: panelMediaSourceSchema,
  sourceId: z.string(),
  label: z.string(),
  date: z.string().nullable(),
  processUrl: z.string().regex(/^\/(?!\/)/u).nullable(),
  canUpload: z.boolean(),
  reason: z.string().nullable(),
  jobName: z.string(),
  panelName: z.string(),
});

export const panelMediaCollectionSchema = z.object({
  unitId: z.string(),
  panelId: z.number().int().positive().nullable(),
  panelName: z.string(),
  media: z.array(panelMediaRecordSchema),
  destinations: z.array(panelMediaDestinationSchema),
  warnings: z.array(z.string()).default([]),
});

export const panelMediaCollectionEnvelopeSchema = z.object({
  success: z.boolean(),
  message: z.string(),
  data: panelMediaCollectionSchema,
});

export const createPanelMediaRequestSchema = z.object({
  source: z.enum(["INITIAL", "VENDOR"]),
  sourceId: z.string().trim().min(1).max(100),
  url: z.string().url().max(2048),
  caption: z.string().trim().max(255).nullable().optional(),
  mediaType: z.enum(["PHOTO", "VIDEO"]).default("PHOTO"),
});

export type PanelMediaSource = z.infer<typeof panelMediaSourceSchema>;
export type PanelMediaRecord = z.infer<typeof panelMediaRecordSchema>;
export type PanelMediaDestination = z.infer<typeof panelMediaDestinationSchema>;
export type PanelMediaCollection = z.infer<typeof panelMediaCollectionSchema>;
export type CreatePanelMediaRequest = z.infer<typeof createPanelMediaRequestSchema>;
