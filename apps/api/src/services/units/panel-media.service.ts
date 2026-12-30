import { unitSurveyScope } from "./unit-survey-scope";
import type { CreatePanelMediaRequest, PanelMediaCollection, PanelMediaDestination, PanelMediaSource } from "@smsystem/contracts/panel-media";
import { panelMediaRecordSchema } from "@smsystem/contracts/panel-media";
import { hasAnyPermission, hasPermission, permissionCodes } from "@smsystem/permissions";
import { getApiEnv } from "@/config/env";
import { fetchWithTimeout } from "@/http/fetch-with-timeout";
import { MySqlPanelMediaRepository, type PanelMediaRepository, type PanelMediaScope, type PanelMediaSourceRows } from "@/repositories/units/panel-media.repo";
import { MySqlAuditRepository } from "@/repositories/audit/audit.repo";
import { assertImageMagicBytes, consumeUploadTicketForPublicUrl, createUploadNonce, extensionForGalleryMediaContentType, normalizeAllowedGalleryMediaContentType, parseGalleryMediaContentLength, storeUploadTicket } from "@/security/upload-ticket";
import { DefaultAuditService, type AuditService } from "@/services/audit/audit.service";
import type { WebSession } from "@/services/auth/session.service";
import type { GalleryUploadTicketProvider } from "@/services/gallery/gallery.service";
import { S3GalleryUploadTicketProvider } from "@/services/storage/r2-upload.service";

const vendorWritePermissions = [permissionCodes.vendorCreate, permissionCodes.vendorUpdateStatus, permissionCodes.vendorReceive];
export interface PanelMediaService {
  getCollection(session: WebSession, unitId: string, panelId: number): Promise<PanelMediaCollection | null>;
  getVendorCollection(session: WebSession, wovId: string): Promise<PanelMediaCollection | null>;
  createVendorDocument(session: WebSession, wovId: string, input: CreatePanelMediaRequest): Promise<{ id: string }>;
  uploadVendorFile(session: WebSession, wovId: string, input: { filename: string; contentType: string; bytes: Uint8Array<ArrayBuffer> }): Promise<{ publicUrl: string; objectKey: string }>;
  create(session: WebSession, unitId: string, panelId: number, input: CreatePanelMediaRequest): Promise<{ id: string }>;
  uploadFile(session: WebSession, unitId: string, panelId: number, input: { source: "INITIAL" | "VENDOR"; sourceId: string; filename: string; contentType: string; bytes: Uint8Array<ArrayBuffer> }): Promise<{ publicUrl: string; objectKey: string }>;
}

export class DefaultPanelMediaService implements PanelMediaService {
  constructor(
    private readonly repository: PanelMediaRepository = new MySqlPanelMediaRepository(),
    private readonly tickets: GalleryUploadTicketProvider = new S3GalleryUploadTicketProvider(getApiEnv()),
    private readonly audit: AuditService = new DefaultAuditService(new MySqlAuditRepository()),
    private readonly uploadTicketStore: Pick<typeof import("@/security/upload-ticket"), "storeUploadTicket" | "consumeUploadTicketForPublicUrl"> = { storeUploadTicket, consumeUploadTicketForPublicUrl },
    private readonly put: typeof fetchWithTimeout = fetchWithTimeout,
  ) {}

  private canUpload(session: WebSession, source: PanelMediaSource) {
    if (source === "CATALOG") return false;
    const permissions = session.user.permissions;
    if (source === "INITIAL") return hasAnyPermission(permissions, [permissionCodes.unitPanelManage, permissionCodes.unitCatalogManage, permissionCodes.unitCatalogSurvey]);
    if (source === "JOBDESC") return hasPermission(permissions, permissionCodes.galleryPhotoManage);
    if (source === "VENDOR") return hasPermission(permissions, permissionCodes.vendorView) && hasAnyPermission(permissions, vendorWritePermissions);
    return hasPermission(permissions, permissionCodes.spfAdmin);
  }

  async getCollection(session: WebSession, unitId: string, panelId: number): Promise<PanelMediaCollection | null> {
    const context = await this.repository.findPanel(unitId, panelId, session.user.employeeId, unitSurveyScope(session));
    if (!context) return null;
    const params = { ...context, employeeId: session.user.employeeId, scope: session.user.scope };
    const permissions = session.user.permissions;
    const warnings: string[] = [];
    const sources: PanelMediaSourceRows[] = [await this.repository.listInitial(params)];
    const optionalSource = async (source: string, read: () => Promise<PanelMediaSourceRows>) => {
      try { sources.push(await read()); }
      catch (error) {
        const code = (error as { code?: string }).code;
        if (!["ER_NO_SUCH_TABLE", "ER_BAD_FIELD_ERROR", "ER_TABLEACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR"].includes(code ?? "")) throw error;
        warnings.push(`Dokumentasi ${source} belum dapat dimuat. Coba lagi atau hubungi MIS.`);
      }
    };
    if (hasAnyPermission(permissions, [permissionCodes.unitCatalogView, permissionCodes.unitCatalogSurvey, permissionCodes.unitCatalogManage]) && this.repository.listCatalog) await optionalSource("catalog", () => this.repository.listCatalog!(params));
    if (hasPermission(permissions, permissionCodes.galleryView)) await optionalSource("pengerjaan", () => this.repository.listJobs(params));
    if (hasPermission(permissions, permissionCodes.vendorView)) await optionalSource("vendor", () => this.repository.listVendor(params));
    if (hasAnyPermission(permissions, [permissionCodes.spfAdmin, permissionCodes.spfApprove, permissionCodes.spfPublish])) await optionalSource("SPF", () => this.repository.listSpf(params));
    const canDownload = hasPermission(permissions, permissionCodes.galleryDownload);
    const seen = new Set<string>();
    const media = sources.flatMap((source) => source.media).filter((photo) => {
      const valid = panelMediaRecordSchema.safeParse(photo);
      if (!valid.success) { warnings.push("Ada tautan foto yang tidak valid dan belum dapat ditampilkan."); return false; }
      const key = `${photo.source}:${photo.sourceId}:${photo.photoType ?? ""}:${photo.url}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map((photo) => ({ ...photo, canDownload })).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
    const destinations = sources.flatMap((source) => source.destinations).map((destination) => ({
      ...destination,
      canUpload: destination.canUpload && this.canUpload(session, destination.source),
      reason: destination.reason || (this.canUpload(session, destination.source) ? null : "Tidak memiliki izin unggah untuk proses ini."),
    }));
    return { ...context, media, destinations, warnings: [...new Set(warnings)] };
  }

  async getVendorCollection(session: WebSession, wovId: string) {
    if (!hasPermission(session.user.permissions, permissionCodes.vendorView)) throw new Error("FORBIDDEN");
    const panel = await this.repository.findVendorPanel(wovId, session.user.employeeId, session.user.scope);
    if (!panel) return null;
    const source = await this.repository.listVendor({ ...panel, employeeId: session.user.employeeId, scope: session.user.scope, vendorId: wovId });
    const warnings: string[] = [];
    const collection = { ...panel, warnings,
      media: source.media.filter(photo => {
        if (photo.sourceId !== wovId) return false;
        if (panelMediaRecordSchema.safeParse(photo).success) return true;
        warnings.push("Ada tautan dokumentasi WOV yang tidak valid dan belum dapat ditampilkan.");
        return false;
      }).map(photo => ({ ...photo, canDownload: hasPermission(session.user.permissions, permissionCodes.galleryDownload) })),
      destinations: source.destinations.filter(destination => destination.sourceId === wovId).map(destination => ({ ...destination, canUpload: destination.canUpload && this.canUpload(session, "VENDOR") })),
    };
    return collection.destinations.length ? collection : null;
  }

  private async destination(session: WebSession, unitId: string, panelId: number, source: "INITIAL" | "VENDOR", sourceId: string): Promise<PanelMediaDestination> {
    if (!this.canUpload(session, source)) throw new Error("FORBIDDEN");
    const context = await this.repository.findPanel(unitId, panelId, session.user.employeeId, source === "INITIAL" ? unitSurveyScope(session) : session.user.scope);
    if (!context) throw new Error("PANEL_MEDIA_NOT_FOUND");
    const params: PanelMediaScope = { ...context, employeeId: session.user.employeeId, scope: session.user.scope };
    const rows = source === "INITIAL" ? await this.repository.listInitial(params) : await this.repository.listVendor(params);
    const destination = rows.destinations.find((item) => item.source === source && item.sourceId === sourceId);
    if (!destination) throw new Error("PANEL_MEDIA_NOT_FOUND");
    if (!destination.canUpload) throw new Error("PANEL_MEDIA_NOT_READY");
    return destination;
  }

  async create(session: WebSession, unitId: string, panelId: number, input: CreatePanelMediaRequest) {
    await this.destination(session, unitId, panelId, input.source, input.sourceId);
    const url = new URL(input.url);
    if (url.protocol !== "https:") throw new Error("INVALID_EXTERNAL_MEDIA_URL");
    const isDrive = ["drive.google.com", "docs.google.com"].includes(url.hostname.toLowerCase());
    if (!isDrive && input.source === "INITIAL") await this.uploadTicketStore.consumeUploadTicketForPublicUrl({ employeeId: session.user.employeeId, publicUrl: input.url });
    const context = { unitId, panelId, panelName: "", url: input.url, caption: input.caption ?? null };
    const result = input.source === "INITIAL"
      ? await this.repository.createInitial(context)
      : await this.repository.createVendor({ ...context, sourceId: input.sourceId, mediaType: input.mediaType, employeeId: session.user.employeeId });
    if (input.source === "INITIAL") await this.audit.log({ actorId: session.user.employeeId, actorName: session.user.fullName, action: "unit.panel.media.create", module: "units", recordId: result.id, newValue: { ...input, unitId, panelId } });
    return result;
  }

  async uploadFile(session: WebSession, unitId: string, panelId: number, input: { source: "INITIAL" | "VENDOR"; sourceId: string; filename: string; contentType: string; bytes: Uint8Array<ArrayBuffer> }) {
    await this.destination(session, unitId, panelId, input.source, input.sourceId);
    return this.uploadBytes(session, `panel-media/${encodeURIComponent(unitId)}/${panelId}/${input.source.toLowerCase()}/${encodeURIComponent(input.sourceId)}`, input);
  }

  async createVendorDocument(session: WebSession, wovId: string, input: CreatePanelMediaRequest) {
    if (input.source !== "VENDOR" || input.sourceId !== wovId) throw new Error("PANEL_MEDIA_NOT_FOUND");
    const collection = await this.getVendorCollection(session, wovId);
    if (!collection) throw new Error("PANEL_MEDIA_NOT_FOUND");
    if (!collection.destinations.some(destination => destination.canUpload)) throw new Error("FORBIDDEN");
    return this.repository.createVendor({ unitId: collection.unitId, panelId: collection.panelId, panelName: collection.panelName,
      sourceId: wovId, url: input.url, caption: input.caption ?? null, mediaType: input.mediaType, employeeId: session.user.employeeId });
  }

  async uploadVendorFile(session: WebSession, wovId: string, input: { filename: string; contentType: string; bytes: Uint8Array<ArrayBuffer> }) {
    const collection = await this.getVendorCollection(session, wovId);
    if (!collection) throw new Error("PANEL_MEDIA_NOT_FOUND");
    if (!collection.destinations.some(destination => destination.canUpload)) throw new Error("FORBIDDEN");
    return this.uploadBytes(session, `vendor-media/${encodeURIComponent(wovId)}`, input);
  }

  private async uploadBytes(session: WebSession, prefix: string, input: { contentType: string; bytes: Uint8Array<ArrayBuffer> }) {
    const contentType = normalizeAllowedGalleryMediaContentType(input.contentType);
    const contentLength = parseGalleryMediaContentLength(String(input.bytes.byteLength), contentType);
    if (contentType === "video/mp4") {
      if (input.bytes.length < 12 || new TextDecoder().decode(input.bytes.subarray(4, 8)) !== "ftyp") throw new Error("INVALID_UPLOAD_CONTENT_TYPE");
    } else assertImageMagicBytes(contentType, input.bytes);
    const nonce = createUploadNonce();
    const objectKey = `${prefix}/${nonce}.${extensionForGalleryMediaContentType(contentType)}`;
    const ticket = await this.tickets.createTicket({ objectKey, contentType, contentLength });
    await this.uploadTicketStore.storeUploadTicket({ nonce, employeeId: session.user.employeeId, objectKey });
    try {
      const response = await this.put(ticket.uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: input.bytes, redirect: "error", timeoutMs: 30_000 });
      if (!response.ok) throw new Error("GALLERY_UPLOAD_FAILED");
    } catch { throw new Error("GALLERY_UPLOAD_FAILED"); }
    return { publicUrl: ticket.publicUrl, objectKey: ticket.objectKey };
  }
}
