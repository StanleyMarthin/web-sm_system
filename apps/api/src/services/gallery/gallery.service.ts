import {
  type CreateGalleryPhotoRequest,
  type GalleryActualStatus,
  type GalleryActualSummary,
  type GalleryPhotoRecord,
  type GalleryPhotoType,
  type GalleryQuery,
  type GalleryRecord,
  type UpdateGalleryPhotoRequest,
} from "@smsystem/contracts/gallery";
import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import { createHash } from "node:crypto";
import {
  HttpJobPlanRuntimeReadModel,
  type JobPlanRuntimeReadModel,
} from "@/services/job-plan/job-plan-runtime-read-model";
import { DefaultAuditService, type AuditService } from "@/services/audit/audit.service";
import { MySqlAuditRepository } from "@/repositories/audit/audit.repo";
import {
  MySqlGalleryRepository,
  type GalleryPlanContext,
  type GalleryRepository,
} from "@/repositories/gallery/gallery.repo";
import { getApiEnv } from "@/config/env";
import type { WebSession } from "@/services/auth/session.service";
import { S3GalleryUploadTicketProvider } from "@/services/storage/r2-upload.service";
import { fetchWithTimeout } from "@/http/fetch-with-timeout";
import {
  consumeUploadTicketForPublicUrl,
  createUploadNonce,
  extensionForGalleryMediaContentType,
  normalizeAllowedGalleryMediaContentType,
  storeUploadTicket,
  assertImageMagicBytes,
  parseGalleryMediaContentLength,
} from "@/security/upload-ticket";

const INDONESIAN_MONTHS = [
  "",
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

function buildMeta(page: number, limit: number, total: number) {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  };
}

const RUNTIME_ID_PREFIX = "runtime:";
// shortcut: single-date merge caps SQL rows at 5000; switch to DB-side union if a single date exceeds this.
const MERGE_LIMIT = 5000;
const PHOTO_KINDS = [
  ["before", "BEFORE"],
  ["process", "PROCESS"],
  ["after", "AFTER"],
] as const;

interface RuntimePhoto {
  photoType: GalleryPhotoType;
  photoUrl: string;
  caption?: string | null;
}

function runtimePhotos(item: JobPlanRuntimeReadItem): RuntimePhoto[] {
  const seen = new Set<string>();
  const result: RuntimePhoto[] = [];
  for (const [kind, photoType] of PHOTO_KINDS) {
    for (const photoUrl of item.photos?.[kind] ?? []) {
      const key = `${photoType}|${photoUrl}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ photoType, photoUrl, caption: item.photo_captions?.[photoUrl] ?? null });
    }
  }
  return result;
}

function isStartedRuntimeItem(item: JobPlanRuntimeReadItem): boolean {
  if (item.approval_state !== "APPROVED") return false;
  if (item.execution_state === "NOT_STARTED") return false;
  if (item.execution_state === "HOLD") {
    return (
      Boolean(item.actual_start || item.active_segment_started_at) ||
      (item.execution_segments?.length ?? 0) > 0 ||
      item.accumulated_work_minutes > 0 ||
      item.persisted_work_minutes > 0
    );
  }
  return true;
}

function runtimeStatus(item: JobPlanRuntimeReadItem): GalleryActualStatus {
  if (item.execution_status === "cancel") return "cancel";
  if (item.execution_state === "RUNNING") return "onprogress";
  if (item.execution_state === "HOLD") return "pending";
  if (item.execution_status === "done") return "done";
  if (item.execution_status === "onprogress") return "onprogress";
  return item.progress_percent === 100 ? "done" : "onprogress";
}

function pickLabel(primary: string | null | undefined, fallback: string | null | undefined): string {
  const cleanPrimary = primary?.trim();
  if (cleanPrimary && cleanPrimary !== "-") return cleanPrimary;
  const cleanFallback = fallback?.trim();
  if (cleanFallback && cleanFallback !== "-") return cleanFallback;
  return "-";
}

function runtimePhotoRecord(
  item: JobPlanRuntimeReadItem,
  photo: RuntimePhoto,
  uploaderName?: string | null,
): GalleryPhotoRecord {
  const hash = createHash("sha256").update(`${item.plan_id}|${photo.photoType}|${photo.photoUrl}`).digest("hex").slice(0, 24);
  const resolvedUploader = uploaderName && uploaderName !== "-" ? uploaderName : item.employee_name ?? null;
  return {
    photoId: `rt-${hash}`,
    actualId: `${RUNTIME_ID_PREFIX}${item.plan_id}`,
    photoType: photo.photoType,
    photoUrl: photo.photoUrl,
    caption: photo.caption ?? null,
    source: "RUNTIME",
    uploadedBy: null,
    uploadedByName: resolvedUploader,
    uploadedAt: "",
    canEdit: false,
    canDelete: false,
  };
}

function runtimeSummary(item: JobPlanRuntimeReadItem, context: GalleryPlanContext): GalleryActualSummary {
  return {
    actualId: `${RUNTIME_ID_PREFIX}${item.plan_id}`,
    planId: context.planId,
    countdownId: context.countdownId,
    workDate: item.task_date || context.workDate,
    carId: context.carId,
    unitName: pickLabel(context.unitName, item.unit_name ?? context.carId),
    divisionName: pickLabel(context.divisionName, item.division_name),
    panelName: pickLabel(context.panelName, item.panel_name),
    partName: context.partName || "-",
    jobName: pickLabel(context.jobName, item.countdown_name),
    jobDescription: pickLabel(context.jobDescription, item.jobdescription ?? item.note),
    employeeName: pickLabel(context.employeeName, item.employee_name),
    actualStatus: runtimeStatus(item),
    countdownStatus: context.countdownStatus || item.legacy_status || "PLAN",
    submittedToLedger: false,
    canUploadPhotos: false,
    recordSource: "RUNTIME",
  };
}

function countPhotos(photos: Array<{ photoType: GalleryPhotoType }>) {
  const count = (type: GalleryPhotoType) => photos.filter((photo) => photo.photoType === type).length;
  return {
    photoCount: photos.length,
    beforeCount: count("BEFORE"),
    processCount: count("PROCESS"),
    afterCount: count("AFTER"),
    defectCount: count("DEFECT"),
  };
}

function runtimeRecord(item: JobPlanRuntimeReadItem, context: GalleryPlanContext): GalleryRecord {
  const summary = runtimeSummary(item, context);
  return {
    ...summary,
    latestPhotoAt: null,
    customerName: context.customerName,
    divisionId: context.divisionId ?? item.division_id,
    panelId: context.panelId ?? item.panel_id,
    jobTypeId: context.jobTypeId,
    employeeId: context.employeeId ?? item.employee_id,
    progressPercent: item.progress_percent ?? 0,
    ...countPhotos(runtimePhotos(item)),
  };
}

function matchesGalleryQuery(row: GalleryRecord, query: GalleryQuery): boolean {
  if (query.unitId && row.carId !== query.unitId) return false;
  if (query.divisionId && String(row.divisionId ?? "") !== query.divisionId) return false;
  if (query.panelId && String(row.panelId ?? "") !== query.panelId) return false;
  if (query.status && row.actualStatus !== query.status.trim().toLowerCase()) return false;
  const contains = (value: string | null | undefined, needle: string) =>
    (value ?? "").toLowerCase().includes(needle.toLowerCase());
  if (query.part && !contains(row.partName, query.part)) return false;
  if (query.jobSearch && !contains(row.jobName, query.jobSearch) && !contains(row.jobDescription, query.jobSearch)) return false;
  if (query.search) {
    const fields = [row.carId, row.unitName, row.panelName, row.partName, row.jobName, row.jobDescription, row.employeeName];
    if (!fields.some((field) => contains(field, query.search))) return false;
  }
  return true;
}

function sortGalleryRows(rows: GalleryRecord[], sortBy: GalleryQuery["sortBy"], direction: GalleryQuery["sortDirection"]) {
  const factor = direction === "asc" ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = left[sortBy] ?? "";
    const b = right[sortBy] ?? "";
    const order = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
    return order * factor || left.unitName.localeCompare(right.unitName) || left.actualId.localeCompare(right.actualId);
  });
}

function mergeOptions(
  base: Array<{ value: string; label: string }>,
  extra: Array<{ value: string; label: string }>,
) {
  const byValue = new Map(base.map((option) => [option.value, option]));
  for (const option of extra) if (option.value && option.label && !byValue.has(option.value)) byValue.set(option.value, option);
  return [...byValue.values()].sort((left, right) => left.label.localeCompare(right.label));
}

function sanitizePath(value: string): string {
  return value
    .replaceAll("/", "-")
    .replaceAll(/[^\w\- ]/gu, "_")
    .trim();
}

function buildPhotoSuffix(photoType: GalleryPhotoType): string {
  switch (photoType) {
    case "BEFORE":
      return "bef";
    case "AFTER":
      return "aft";
    case "DEFECT":
      return "dft";
    default:
      return "pro";
  }
}

export interface GalleryUploadTicketProvider {
  createTicket(input: {
    objectKey: string;
    contentType: string;
    contentLength: number;
  }): Promise<{
    uploadUrl: string;
    publicUrl: string;
    objectKey: string;
  }>;
}

export interface GalleryService {
  listGallery(session: WebSession, query: GalleryQuery): Promise<{
    data: Awaited<ReturnType<GalleryRepository["listRows"]>>["rows"];
    meta: ReturnType<typeof buildMeta>;
    query: GalleryQuery;
    references: Awaited<ReturnType<GalleryRepository["listReferences"]>>;
  }>;
  getPhotos(session: WebSession, actualId: string): Promise<{
    actual: GalleryActualSummary;
    photos: GalleryPhotoRecord[];
  } | null>;
  createUploadTicket(
    session: WebSession,
    input: {
      actualId: string;
      photoType: GalleryPhotoType;
      filename: string;
      contentType: string;
      contentLength: number;
    },
  ): Promise<{
    uploadUrl: string;
    publicUrl: string;
    objectKey: string;
  }>;
  createPhoto(
    session: WebSession,
    input: CreateGalleryPhotoRequest,
  ): Promise<GalleryPhotoRecord>;
  uploadFile(session: WebSession, input: {
    actualId: string; photoType: GalleryPhotoType; filename: string; contentType: string; bytes: Uint8Array<ArrayBuffer>;
  }): Promise<{ publicUrl: string; objectKey: string }>;
  updatePhoto(
    session: WebSession,
    photoId: string,
    input: UpdateGalleryPhotoRequest,
  ): Promise<GalleryPhotoRecord>;
  deletePhoto(session: WebSession, photoId: string): Promise<{ photoId: string }>;
}

export class DefaultGalleryService implements GalleryService {
  constructor(
    private readonly repository: GalleryRepository = new MySqlGalleryRepository(),
    private readonly uploadTicketProvider: GalleryUploadTicketProvider =
      new S3GalleryUploadTicketProvider(getApiEnv()),
    private readonly auditService: AuditService = new DefaultAuditService(
      new MySqlAuditRepository(),
    ),
    private readonly runtime: JobPlanRuntimeReadModel = new HttpJobPlanRuntimeReadModel(),
  ) {}

  private async readRuntime<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch {
      throw new Error("GALLERY_RUNTIME_UNAVAILABLE");
    }
  }

  async listGallery(session: WebSession, query: GalleryQuery) {
    const scope = { employeeId: session.user.employeeId, scope: session.user.scope };
    const listRuntime = this.runtime.listByDate;
    if (!listRuntime) throw new Error("GALLERY_RUNTIME_UNAVAILABLE");

    const allRuntime = await this.readRuntime(() =>
      listRuntime.call(this.runtime, session.user.employeeId, query.date),
    );
    const started = new Map<string, JobPlanRuntimeReadItem>();
    for (const item of allRuntime) {
      if (item.task_date === query.date && isStartedRuntimeItem(item)) {
        started.set(item.plan_id, item);
      }
    }

    if (started.size === 0) {
      const [sqlResult, references] = await Promise.all([
        this.repository.listRows({ ...scope, query }),
        this.repository.listReferences({ ...scope, date: query.date }),
      ]);
      return {
        data: sqlResult.rows,
        meta: buildMeta(query.page, query.limit, sqlResult.total),
        query,
        references,
      };
    }

    const unfilteredQuery: GalleryQuery = {
      ...query,
      page: 1,
      limit: MERGE_LIMIT,
      search: "",
      unitId: null,
      divisionId: null,
      panelId: null,
      status: null,
      part: "",
      jobSearch: "",
    };

    const [sqlResult, references, materialized] = await Promise.all([
      this.repository.listRows({ ...scope, query: unfilteredQuery }),
      this.repository.listReferences({ ...scope, date: query.date }),
      this.repository.findActualIdsByPlanIds([...started.keys()]),
    ]);

    if (sqlResult.total > sqlResult.rows.length) {
      throw new Error("GALLERY_MERGE_LIMIT_EXCEEDED");
    }

    const primaryActualByPlan = new Map(materialized.map((entry) => [entry.planId, entry.actualId]));
    const runtimeOnlyPlanIds = [...started.keys()].filter((planId) => !primaryActualByPlan.has(planId));
    const primaryActualIdsInList = sqlResult.rows
      .filter((row) => !row.submittedToLedger && primaryActualByPlan.get(row.planId) === row.actualId)
      .map((row) => row.actualId);

    const [planContexts, sqlUrls] = await Promise.all([
      this.repository.listPlanContextsByPlanIds({ ...scope, planIds: runtimeOnlyPlanIds }),
      this.repository.listPhotoUrlsByActualIds(primaryActualIdsInList),
    ]);

    const contextByPlan = new Map(planContexts.map((context) => [context.planId, context]));
    const knownUrlsByActual = new Map<string, Set<string>>();
    for (const photo of sqlUrls) {
      if (!knownUrlsByActual.has(photo.actualId)) knownUrlsByActual.set(photo.actualId, new Set());
      knownUrlsByActual.get(photo.actualId)!.add(`${photo.photoType}|${photo.photoUrl}`);
    }

    const sqlRows = sqlResult.rows.map((row) => {
      const item = started.get(row.planId);
      if (!item || row.submittedToLedger || primaryActualByPlan.get(row.planId) !== row.actualId) {
        return row;
      }
      const known = knownUrlsByActual.get(row.actualId) ?? new Set<string>();
      const extra = runtimePhotos(item).filter((photo) => !known.has(`${photo.photoType}|${photo.photoUrl}`));
      if (extra.length === 0) return row;
      const extraCounts = countPhotos(extra);
      return {
        ...row,
        photoCount: row.photoCount + extraCounts.photoCount,
        beforeCount: row.beforeCount + extraCounts.beforeCount,
        processCount: row.processCount + extraCounts.processCount,
        afterCount: row.afterCount + extraCounts.afterCount,
        defectCount: row.defectCount + extraCounts.defectCount,
      };
    });

    const runtimeOnly: GalleryRecord[] = [];
    for (const planId of runtimeOnlyPlanIds) {
      const item = started.get(planId);
      const context = contextByPlan.get(planId);
      if (!item || !context) continue;
      runtimeOnly.push(runtimeRecord(item, context));
    }

    const filtered = [...sqlRows, ...runtimeOnly].filter((row) => matchesGalleryQuery(row, query));
    const sorted = sortGalleryRows(filtered, query.sortBy, query.sortDirection);
    const start = (query.page - 1) * query.limit;

    return {
      data: sorted.slice(start, start + query.limit),
      meta: buildMeta(query.page, query.limit, sorted.length),
      query,
      references: {
        ...references,
        units: mergeOptions(references.units, runtimeOnly.map((row) => ({ value: row.carId, label: row.unitName }))),
        divisions: mergeOptions(
          references.divisions,
          runtimeOnly.flatMap((row) =>
            row.divisionId === null || row.divisionName === "-"
              ? []
              : [{ value: String(row.divisionId), label: row.divisionName }],
          ),
        ),
        panels: mergeOptions(
          references.panels,
          runtimeOnly.flatMap((row) =>
            row.panelId === null || row.panelName === "-"
              ? []
              : [{ value: String(row.panelId), label: row.panelName }],
          ),
        ),
      },
    };
  }

  private async runtimeDetail(session: WebSession, planId: string, requireStarted: boolean) {
    const getByPlan = this.runtime.getByPlanId;
    if (!getByPlan) throw new Error("GALLERY_RUNTIME_UNAVAILABLE");
    const item = await this.readRuntime(() => getByPlan.call(this.runtime, session.user.employeeId, planId));
    if (!item || (requireStarted && !isStartedRuntimeItem(item))) return null;
    return item;
  }

  async getPhotos(session: WebSession, requestedId: string) {
    const scope = { employeeId: session.user.employeeId, scope: session.user.scope };
    let actualId = requestedId;
    if (requestedId.startsWith(RUNTIME_ID_PREFIX)) {
      const planId = requestedId.slice(RUNTIME_ID_PREFIX.length).trim();
      if (!planId) return null;
      const mapped = await this.repository.findActualIdsByPlanIds([planId]);
      if (mapped[0]) {
        actualId = mapped[0].actualId;
      } else {
        const [item, contexts] = await Promise.all([
          this.runtimeDetail(session, planId, true),
          this.repository.listPlanContextsByPlanIds({ ...scope, planIds: [planId] }),
        ]);
        const context = contexts[0];
        if (!item || !context) return null;
        return {
          actual: runtimeSummary(item, context),
          photos: runtimePhotos(item).map((photo) => runtimePhotoRecord(item, photo, context.employeeName)),
        };
      }
    }

    const actual = await this.repository.getActualContext({
      ...scope,
      actualId,
    });
    if (!actual) {
      return null;
    }

    const sqlPhotos = await this.repository.listPhotosByActualId({
      ...scope,
      actualId,
    });

    let extraRuntimePhotos: GalleryPhotoRecord[] = [];
    if (!actual.submittedToLedger) {
      const primary = await this.repository.findActualIdsByPlanIds([actual.planId]);
      const isPrimaryActual = !primary[0] || primary[0].actualId === actual.actualId;
      if (isPrimaryActual) {
        const item = await this.runtimeDetail(session, actual.planId, true);
        if (item) {
          const known = new Set(sqlPhotos.map((photo) => `${photo.photoType}|${photo.photoUrl}`));
          extraRuntimePhotos = runtimePhotos(item)
            .filter((photo) => !known.has(`${photo.photoType}|${photo.photoUrl}`))
            .map((photo) => runtimePhotoRecord(item, photo, actual.employeeName));
        }
      }
    }

    return {
      actual: {
        actualId: actual.actualId,
        planId: actual.planId,
        countdownId: actual.countdownId,
        workDate: actual.workDate,
        carId: actual.carId,
        unitName: actual.unitName,
        divisionName: actual.divisionName,
        panelName: actual.panelName,
        partName: actual.partName,
        jobName: actual.jobName,
        jobDescription: actual.jobDescription,
        employeeName: actual.employeeName,
        actualStatus: actual.actualStatus,
        countdownStatus: actual.countdownStatus,
        submittedToLedger: actual.submittedToLedger,
        canUploadPhotos: !actual.submittedToLedger,
        recordSource: "ACTUAL" as const,
      },
      photos: [...sqlPhotos, ...extraRuntimePhotos],
    };
  }

  async createUploadTicket(
    session: WebSession,
    input: {
      actualId: string;
      photoType: GalleryPhotoType;
      filename: string;
      contentType: string;
      contentLength: number;
    },
  ) {
    if (input.actualId.startsWith(RUNTIME_ID_PREFIX)) {
      throw new Error("RUNTIME_PHOTO_READ_ONLY");
    }
    const actual = await this.repository.getActualContext({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      actualId: input.actualId,
    });

    if (!actual) {
      throw new Error("ACTUAL_NOT_FOUND");
    }

    if (actual.submittedToLedger) {
      throw new Error("PHOTO_MUTATION_LOCKED");
    }

    const workDate = new Date(`${actual.workDate}T00:00:00`);
    const monthFolder = INDONESIAN_MONTHS[workDate.getUTCMonth() + 1] ?? "Unknown";
    const safeJob = sanitizePath(actual.jobName || actual.jobDescription || "Jobdesc");
    const safePanel = sanitizePath(actual.partName || actual.panelName || "Panel");
    const safeDivision = sanitizePath(actual.divisionName || "DIVISI");
    const safeUnit = sanitizePath(actual.unitName || actual.carId);
    const contentType = normalizeAllowedGalleryMediaContentType(input.contentType);
    const safeExtension = extensionForGalleryMediaContentType(contentType);
    const nonce = createUploadNonce();
    const suffix = buildPhotoSuffix(input.photoType);
    const objectKey =
      `${safeUnit}/${safeDivision}/${monthFolder}/${actual.workDate}/` +
      `${safeJob} ${safePanel}_${suffix}_${nonce}.${safeExtension}`;

    const ticket = await this.uploadTicketProvider.createTicket({
      objectKey,
      contentType,
      contentLength: input.contentLength,
    });

    await storeUploadTicket({
      nonce,
      employeeId: session.user.employeeId,
      objectKey,
    });

    return ticket;
  }

  async uploadFile(session: WebSession, input: {
    actualId: string; photoType: GalleryPhotoType; filename: string; contentType: string; bytes: Uint8Array<ArrayBuffer>;
  }) {
    const contentType = normalizeAllowedGalleryMediaContentType(input.contentType);
    const contentLength = parseGalleryMediaContentLength(String(input.bytes.byteLength), contentType);
    if (contentType === "video/mp4") {
      if (input.bytes.length < 12 || new TextDecoder().decode(input.bytes.subarray(4, 8)) !== "ftyp") throw new Error("INVALID_UPLOAD_CONTENT_TYPE");
    } else assertImageMagicBytes(contentType, input.bytes);
    const ticket = await this.createUploadTicket(session, { ...input, contentType, contentLength });
    try {
      const response = await fetchWithTimeout(ticket.uploadUrl, {
        method: "PUT", headers: { "Content-Type": contentType }, body: input.bytes,
        redirect: "error", timeoutMs: 30_000,
      });
      if (!response.ok) throw new Error("GALLERY_UPLOAD_FAILED");
    } catch {
      throw new Error("GALLERY_UPLOAD_FAILED");
    }
    return { publicUrl: ticket.publicUrl, objectKey: ticket.objectKey };
  }

  async createPhoto(session: WebSession, input: CreateGalleryPhotoRequest) {
    if (input.actualId.startsWith(RUNTIME_ID_PREFIX)) {
      throw new Error("RUNTIME_PHOTO_READ_ONLY");
    }
    const actual = await this.repository.getActualContext({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      actualId: input.actualId,
    });

    if (!actual) {
      throw new Error("ACTUAL_NOT_FOUND");
    }

    if (actual.submittedToLedger) {
      throw new Error("PHOTO_MUTATION_LOCKED");
    }

    const mediaUrl = new URL(input.photoUrl);
    const isGoogleDriveLink =
      mediaUrl.protocol === "https:" &&
      ["drive.google.com", "docs.google.com"].includes(mediaUrl.hostname.toLowerCase());
    if (!isGoogleDriveLink) {
      try {
        await consumeUploadTicketForPublicUrl({
          employeeId: session.user.employeeId,
          publicUrl: input.photoUrl,
        });
      } catch (error) {
        if (error instanceof Error && error.message === "INVALID_UPLOAD_TICKET") {
          throw new Error("INVALID_EXTERNAL_MEDIA_URL");
        }
        throw error;
      }
    }

    const photo = await this.repository.createPhoto({
      actualId: input.actualId,
      photoType: input.photoType,
      photoUrl: input.photoUrl,
      caption: input.caption ?? null,
      uploadedBy: session.user.employeeId,
      uploadedByName: session.user.fullName,
    });

    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "gallery.photo.create",
      module: "gallery",
      recordId: photo.photoId,
      newValue: input,
    });

    return photo;
  }

  async updatePhoto(
    session: WebSession,
    photoId: string,
    input: UpdateGalleryPhotoRequest,
  ) {
    const existing = await this.repository.findPhotoById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      photoId,
    });

    if (!existing) {
      throw new Error("PHOTO_NOT_FOUND");
    }

    if (existing.source !== "TEMP" || !existing.canEdit) {
      throw new Error("PHOTO_MUTATION_LOCKED");
    }

    const actual = await this.repository.getActualContext({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      actualId: existing.actualId,
    });
    if (!actual) throw new Error("ACTUAL_NOT_FOUND");
    if (actual.submittedToLedger) throw new Error("PHOTO_MUTATION_LOCKED");

    if (input.photoUrl) {
      await consumeUploadTicketForPublicUrl({
        employeeId: session.user.employeeId,
        publicUrl: input.photoUrl,
      });
    }

    const updated = await this.repository.updatePhoto(photoId, input);
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "gallery.photo.update",
      module: "gallery",
      recordId: updated.photoId,
      oldValue: existing,
      newValue: input,
    });

    return updated;
  }

  async deletePhoto(session: WebSession, photoId: string) {
    const existing = await this.repository.findPhotoById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      photoId,
    });

    if (!existing) {
      throw new Error("PHOTO_NOT_FOUND");
    }

    if (existing.source !== "TEMP" || !existing.canDelete) {
      throw new Error("PHOTO_MUTATION_LOCKED");
    }

    const actual = await this.repository.getActualContext({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      actualId: existing.actualId,
    });
    if (!actual) throw new Error("ACTUAL_NOT_FOUND");
    if (actual.submittedToLedger) throw new Error("PHOTO_MUTATION_LOCKED");

    await this.repository.deletePhoto(photoId);
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "gallery.photo.delete",
      module: "gallery",
      recordId: photoId,
      oldValue: existing,
    });

    return { photoId };
  }
}
