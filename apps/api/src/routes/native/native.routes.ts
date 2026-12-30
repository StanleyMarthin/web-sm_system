import { ZodError } from "zod";
import { businessRole, permissionCodes, hasAnyPermission, type PermissionCode } from "@smsystem/permissions";
import { woApproveRequestSchema, woCreateRequestSchema, type WoRecord } from "@smsystem/contracts/wo";
import { countdownRevisionRequestSchema, countdownRevisionDecisionSchema } from "@smsystem/contracts/countdown";
import { createPrRequestSchema, type PrRecord, type PrItemRecord } from "@smsystem/contracts/pr";
import { createVendorRequestSchema, vendorStatusUpdateRequestSchema, type VendorRecord, type VendorDetailItem } from "@smsystem/contracts/vendor";
import { createWarehouseRequestSchema } from "@smsystem/contracts/warehouse";
import { errorResponse, withCors } from "@/http/response";
import type { AuthService } from "@/services/auth/auth.service";
import type { WebSession } from "@/services/auth/session.service";
import type { WoService } from "@/services/wo/wo.service";
import type { PrService } from "@/services/pr/pr.service";
import type { VendorService } from "@/services/vendor/vendor.service";
import type { WarehouseService } from "@/services/warehouse/warehouse.service";
import { sanitizeWoGridQuery } from "@/services/wo/query";
import { sanitizePrGridQuery } from "@/services/pr/query";
import { sanitizeVendorGridQuery } from "@/services/vendor/query";
import { sanitizeWarehouseGenericGridQuery, sanitizeWarehouseTransactionsQuery } from "@/services/warehouse/query";
import { canApproveStage, type ApprovalCoordinator, type ApprovalReference, type ApprovalRun } from "@/services/approval/approval.service";
import type { InventoryService } from "@/services/inventory/inventory.service";
import type { CountdownService } from "@/services/countdown/countdown.service";
import { handleWoUploadTicketRoute } from "@/routes/wo/wo.routes";
import { getApiEnv } from "@/config/env";
import { S3GalleryUploadTicketProvider } from "@/services/storage/r2-upload.service";
import { createUploadNonce, extensionForImageContentType, normalizeAllowedImageContentType,
  parseUploadContentLength, storeUploadTicket } from "@/security/upload-ticket";

export interface NativeCompatibilityServices {
  woService: WoService;
  prService: PrService;
  vendorService: VendorService;
  warehouseService: WarehouseService;
  approvalCoordinator?: () => Pick<ApprovalCoordinator, "start" | "startAfterCommit" | "findForSubject" | "decide" | "statusForSubject">;
  inventoryService?: () => InventoryService;
  countdownService?: () => CountdownService;
}

type Payload = Record<string, unknown>;

function nativeResult(request: Request, data: unknown, status = 200): Response {
  return withCors(request, Response.json({ success: true, message: "OK", data }, { status }));
}

function checkPermission(session: WebSession, ...permissions: PermissionCode[]): void {
  if (!hasAnyPermission(session.user.permissions, permissions)) throw new Error("FORBIDDEN");
}

function bindActor(session: WebSession, value: unknown): void {
  if (value !== undefined && value !== null && String(value).trim() !== session.user.employeeId) {
    throw new Error("ACTOR_MISMATCH");
  }
}

function requiredId(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 64) throw new Error("INVALID_REQUEST");
  return value.trim();
}

function ownRequests(session: WebSession): WebSession {
  return { ...session, user: { ...session.user, scope: { canViewAllUnits: false, canViewAssignedUnits: false,
    divisionIds: [], managedDivisionIds: [], unitIds: [] } } };
}

async function approvalAction(body: Payload, session: WebSession, services: NativeCompatibilityServices, reference: ApprovalReference): Promise<ApprovalRun> {
  const coordinator = services.approvalCoordinator?.();
  if (!coordinator) throw new Error("NATIVE_ACTION_UNAVAILABLE");
  if (body.action === "submit") return coordinator.start(reference, session.user);
  const run = await coordinator.findForSubject(reference, session.user);
  const notes = body.notes ?? body.rejectReason ?? null;
  if (notes !== null && (typeof notes !== "string" || notes.length > 1000)) throw new Error("INVALID_REQUEST");
  return coordinator.decide(run.runKey, session.user, body.action === "reject" ? "REJECTED" : "APPROVED", { notes });
}

function nativeApproval(run: ApprovalRun, actor:WebSession["user"]): Payload {
  return { reqId: run.subject.subjectId, runKey: run.runKey,
    accTracking: run.status === "TERMINAL" && run.finalDecision === "APPROVED" ? "APPROVED" : run.policy.stages[run.stageIndex]?.code,
    approvalStatus: run.status === "TERMINAL" ? run.finalDecision : "PENDING", approvalRuntimeStatus: run.status,approvalStages:run.policy.stages.map(stage=>stage.code),canSubmit:false,canApprove:run.status==="PENDING"&&canApproveStage(actor,run.policy.stages[run.stageIndex],run.makerId,run.policy.makerChecker) };
}

function nativeWo(row: WoRecord): Payload {
  const stages: Record<string, string> = {
    OPEN: "PENDING_KD_TARGET", SUBMITTED: "PENDING_KD_TARGET",
    PENDING_TARGET_KD_APPROVAL: "PENDING_KD_TARGET", PENDING_ADVISOR_APPROVAL: "PENDING_ADV",
    PENDING_KP_APPROVAL: "PENDING_KP", PENDING_PM_APPROVAL: "PENDING_MP",
  };
  return { ...row, reqId: row.woId, ownerName: row.customerName,
    toDivId: row.toDivisionId, toDivName: row.toDivisionName,
    fromDivId: row.fromDivisionId, fromDivName: row.fromDivisionName,
    currentStage: stages[row.status] ?? null, coreId: row.linkedCountdownId };
}

function nativePr(row: PrRecord, items?: PrItemRecord[]): Payload {
  return { ...row, reqId: row.prId, carName: row.unitName,
    ...(items ? { items: items.map(item => ({ ...item, id: item.itemId })) } : {}) };
}

function nativeWov(row: VendorRecord, items?: VendorDetailItem[]): Payload {
  return { ...row, reqId: row.wovId, carName: row.unitName,
    ...(items ? {items:items.map(item=>({...item,id:item.detailId}))} : {}) };
}

function nativeWarehouse(row:Payload):Payload{
 return {...row,id:row.transactionId,reqId:row.transactionId,requester:row.requesterName,division:row.divisionName};
}

async function nativeApprovalProjection(row: Payload, reference: ApprovalReference, session: WebSession, services: NativeCompatibilityServices): Promise<Payload> {
  const coordinator=services.approvalCoordinator?.();
  if(!coordinator)throw new Error("NATIVE_ACTION_UNAVAILABLE");
  try{
    const status=await coordinator.statusForSubject(reference,session.user);
    const stage=status.status==="TERMINAL"?status.decision:status.stageCode;
    return {...row,accTracking:stage,currentStage:stage,approvalStatus:reference.subjectType==="WAREHOUSE_REQUEST"?(status.status==="FINALIZING"?"FINALIZING":stage??"UNAVAILABLE"):status.status==="TERMINAL"?status.decision:"PENDING",approvalRuntimeStatus:status.status,
      approvalStages:status.approvalStages,canApprove:status.canApprove,canSubmit:false};
  }catch(error){
    if(error instanceof Error&&error.message==="APPROVAL_DOCUMENT_HAS_NO_ITEMS")return {...row,accTracking:"RUNTIME_MISSING",currentStage:null,approvalStatus:"UNAVAILABLE",approvalRuntimeStatus:"MISSING",approvalStages:[],canApprove:false,canSubmit:false};
    if(!(error instanceof Error)||!["APPROVAL_RUNTIME_MISSING","INVENTORY_LEGACY_REQUEST_REQUIRES_CANONICAL_DETAILS"].includes(error.message))throw error;
    if(reference.subjectType==="WAREHOUSE_REQUEST")return {...row,accTracking:"RUNTIME_MISSING",currentStage:null,approvalStatus:"UNAVAILABLE",approvalRuntimeStatus:"MISSING",approvalStages:[],canApprove:false,canSubmit:error.message==="APPROVAL_RUNTIME_MISSING"&&row.employeeId===session.user.employeeId&&session.user.permissions.includes(permissionCodes.warehouseRequest)};
    const recommendation=row.submittedBy===null;
    const role=businessRole(session.user.roleName),permission=reference.subjectType==="PR"?permissionCodes.prCreate:permissionCodes.vendorCreate;
    return {...row,accTracking:recommendation?"RECOMMENDATION":"RUNTIME_MISSING",currentStage:null,approvalStatus:recommendation?"RECOMMENDATION":"UNAVAILABLE",approvalRuntimeStatus:"MISSING",
      approvalStages:[],canApprove:false,canSubmit:recommendation&&["KD","KP"].includes(role??"")&&session.user.permissions.includes(permission)};
  }
}

async function nativeApprovalPage(requestedStage:string|null,page:number,limit:number,
  fetchPage:(page:number,limit:number)=>Promise<{rows:Payload[];hasNext:boolean}>,
  subjectType:"PR"|"WOV"|"WAREHOUSE_REQUEST",session:WebSession,services:NativeCompatibilityServices,onlyDecidable=false):Promise<Payload[]>{
  const filtered=onlyDecidable||requestedStage&&requestedStage!=="ALL",target=(page-1)*limit,result:Payload[]=[];
  let sourcePage=filtered?1:page;
  for(let scanned=0;scanned<500;scanned++,sourcePage++){
    const source=await fetchPage(sourcePage,filtered?100:limit);
    const projected=await Promise.all(source.rows.map(row=>nativeApprovalProjection(row,{subjectType,subjectId:requiredId(row.reqId)},session,services)));
    result.push(...projected.filter(row=>onlyDecidable?row.canApprove===true:!filtered||row.accTracking===requestedStage));
    if(!filtered)return result;
    if(result.length>=target+limit||!source.hasNext)return result.slice(target,target+limit);
  }
  throw new Error("NATIVE_APPROVAL_QUERY_LIMIT");
}

function legacyFilters(params: URLSearchParams, keys: string[]): URLSearchParams {
  const result = new URLSearchParams(params);
  const filters = keys.flatMap(field => {
    const value = params.get(field);
    return value && value !== "ALL" ? [{ field, operator: "eq", value }] : [];
  });
  for (const filter of filters) result.append("filter", `${filter.field}:eq:${filter.value}`);
  const view = params.get("view")?.toLowerCase();
  if (view && ["active", "all", "closed"].includes(view)) result.set("viewMode", view);
  return result;
}

async function handleWo(request: Request, url: URL, body: Payload, session: WebSession, services: NativeCompatibilityServices, authService: AuthService): Promise<Response> {
  const service = services.woService;
  const path = url.pathname.slice("/sm/wo".length);
  if (path === "/upload-ticket" && request.method === "GET") {
    const response = await handleWoUploadTicketRoute(request, authService);
    if (!response.ok) return response;
    const payload = await response.json() as { data: Payload };
    return nativeResult(request, { ...payload.data, upload_url: payload.data.uploadUrl, public_url: payload.data.publicUrl });
  }
  if (path === "/extensions") {
    if (request.method !== "POST") return errorResponse(request, "Gunakan POST untuk perubahan deadline atau jam kerja.", 405, "METHOD_NOT_ALLOWED");
    checkPermission(session, permissionCodes.woView);
    if (!["request-dl", "approve-dl", "reject-dl", "request-hours", "approve-hours", "reject-hours"].includes(String(body.action))) throw new Error("INVALID_REQUEST");
    const detail = await service.findDetail(session, requiredId(body.reqId));
    if (!detail) throw new Error("WO_NOT_FOUND");
    const linked = detail.linkedCountdowns;
    const selected = body.coreId === undefined ? linked.length === 1 ? linked[0]!.coreId : null : requiredId(body.coreId);
    if (!selected) throw new Error(linked.length ? "WO_COUNTDOWN_SELECTION_REQUIRED" : "COUNTDOWN_NOT_FOUND");
    if (!linked.some(row => row.coreId === selected)) throw new Error("COUNTDOWN_NOT_FOUND");
    const countdown = services.countdownService?.();
    if (!countdown) throw new Error("NATIVE_ACTION_UNAVAILABLE");
    const pending = await countdown.detail(session, selected);
    if (!pending) throw new Error("COUNTDOWN_NOT_FOUND");
    if (String(body.action).startsWith("request-")) {
      if (typeof body.requestedValue !== "string" || !body.requestedValue.trim()) throw new Error("INVALID_REQUEST");
      const hours = body.action === "request-hours" ? Number(body.requestedValue) : 0;
      if (body.action === "request-hours" && (!(hours > 0) || !Number.isFinite(hours))) throw new Error("INVALID_REQUEST");
      const result = await countdown.requestRevision(session, selected, countdownRevisionRequestSchema.parse({
        requestedHours: hours, requestedDeadline: body.action === "request-dl" ? body.requestedValue : pending.deadlineDate, reason: body.reason,
      }));
      return nativeResult(request, { ...result, coreId: selected, reqId: detail.ticket.woId, action: body.action });
    }
    const hours = pending.requestedExtensionHours, deadline = pending.requestedDeadline;
    if (String(body.action).endsWith("-hours") ? !(hours > 0) || deadline !== pending.deadlineDate : !deadline || hours !== 0) throw new Error("COUNTDOWN_REVISION_STATUS_INVALID");
    const result = await countdown.decideRevision(session, selected, countdownRevisionDecisionSchema.parse({
      isApproved: String(body.action).startsWith("approve-"), approvedHours: hours, approvedDeadline: deadline,
    }));
    return nativeResult(request, { ...result, coreId: selected, reqId: detail.ticket.woId, action: body.action });
  }
  if (request.method === "GET") {
    checkPermission(session, permissionCodes.woView);
    if (path) {
      const detail = await service.findDetail(session, requiredId(decodeURIComponent(path.slice(1))));
      if (!detail) throw new Error("WO_NOT_FOUND");
      return nativeResult(request, nativeWo(detail.ticket));
    }
    const result = await service.list(session, sanitizeWoGridQuery(legacyFilters(url.searchParams, ["status"])));
    return nativeResult(request, result.data.map(nativeWo));
  }
  if (request.method !== "POST" || path) throw new Error("NATIVE_ACTION_UNAVAILABLE");
  switch (body.action) {
    case "create": {
      checkPermission(session, permissionCodes.woCreate);
      const estimatedHours = body.targetHours ?? body.estimatedHours;
      const items = Array.isArray(body.items) && body.items.length ? body.items.map(item => {
        if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("INVALID_REQUEST");
        const value = item as Payload;
        return { ...value, estimatedHours: value.targetHours ?? value.estimatedHours };
      }) : [{ ...body, estimatedHours }];
      const input = woCreateRequestSchema.parse({ ...body, toDivisionId: Number(body.targetDivId ?? body.toDivisionId),
        requestDate: body.targetDate ?? body.requestDate, estimatedHours, items });
      const result = await service.create(session, input);
      const detail = await service.findDetail(session, result.woId);
      const ids = "woIds" in result && Array.isArray(result.woIds) ? result.woIds : [result.woId];
      return nativeResult(request, { ...(detail ? nativeWo(detail.ticket) : { reqId: result.woId }), ...result,
        woIds: ids, createdCount: ids.length }, 201);
    }
    case "approve": {
      checkPermission(session, permissionCodes.woApprove, permissionCodes.woApproveAdvisor, permissionCodes.woApprovePm);
      const result = await service.approve(session, requiredId(body.reqId), woApproveRequestSchema.parse(body));
      return nativeResult(request, { ...result, reqId: result.woId });
    }
    case "reject": {
      checkPermission(session, permissionCodes.woReject);
      const reason = typeof body.rejectReason === "string" ? body.rejectReason.trim() : "";
      if (!reason || reason.length > 1000) throw new Error("INVALID_REQUEST");
      const result = await service.reject(session, requiredId(body.reqId), reason);
      return nativeResult(request, { ...result, reqId: result.woId });
    }
    default: throw new Error("NATIVE_ACTION_UNAVAILABLE");
  }
}

async function handlePr(request: Request, url: URL, body: Payload, session: WebSession, services: NativeCompatibilityServices): Promise<Response> {
  const service = services.prService;
  const path = url.pathname.slice("/sm/pr".length);
  if (request.method === "GET") {
    checkPermission(session, permissionCodes.prView);
    if (path) {
      const detail = await service.findDetail(session, requiredId(decodeURIComponent(path.slice(1))));
      if (!detail) throw new Error("PR_NOT_FOUND");
      return nativeResult(request, await nativeApprovalProjection(nativePr(detail.header, detail.items),{subjectType:"PR",subjectId:detail.header.prId},session,services));
    }
    const query=sanitizePrGridQuery(legacyFilters(url.searchParams,["status"]));
    query.filters=query.filters.filter(filter=>filter.field!=="accTracking");
    return nativeResult(request,await nativeApprovalPage(url.searchParams.get("accTracking"),query.page,query.limit,async(page,limit)=>{
      const result=await service.list(session,{...query,page,limit});return{rows:result.data.map(row=>nativePr(row)),hasNext:result.meta.hasNext};
    },"PR",session,services));
  }
  if (request.method !== "POST" || path) throw new Error("NATIVE_ACTION_UNAVAILABLE");
  if (body.action === "create") {
    checkPermission(session, permissionCodes.prCreate);
    const input = createPrRequestSchema.parse({ ...body, panelId: body.masterPanelId ?? body.panelId });
    const result = await service.create(session, input);
    return nativeResult(request, { ...result, reqId: result.prId }, 201);
  }
  if (["submit", "approve", "reject"].includes(String(body.action))) {
    checkPermission(session, body.action === "submit" ? permissionCodes.prCreate : permissionCodes.prApprove);
    return nativeResult(request, nativeApproval(await approvalAction(body, session, services, { subjectType: "PR", subjectId: requiredId(body.reqId) }),session.user));
  }
  throw new Error("NATIVE_ACTION_UNAVAILABLE");
}

async function handleWov(request: Request, url: URL, body: Payload, session: WebSession, services: NativeCompatibilityServices): Promise<Response> {
  const service = services.vendorService;
  const path = url.pathname.slice("/sm/wov".length);
  if (request.method === "GET") {
    checkPermission(session, permissionCodes.vendorView);
    if (path === "/references") {
      if (!service.contextReferences) throw new Error("NATIVE_ACTION_UNAVAILABLE");
      const carId=requiredId(url.searchParams.get("carId")),rawPanel=url.searchParams.get("masterPanelId");
      const masterPanelId=rawPanel===null?undefined:Number(rawPanel);
      if(masterPanelId!==undefined&&(!/^\d+$/u.test(rawPanel!)||!Number.isSafeInteger(masterPanelId)||masterPanelId<=0))throw new Error("INVALID_REQUEST");
      return nativeResult(request,await service.contextReferences(session,{carId,masterPanelId}));
    }
    if (path) {
      const detail = await service.findDetail(session, requiredId(decodeURIComponent(path.slice(1))));
      if (!detail) throw new Error("VENDOR_NOT_FOUND");
      return nativeResult(request, await nativeApprovalProjection(nativeWov(detail.ticket,detail.items),{subjectType:"WOV",subjectId:detail.ticket.wovId},session,services));
    }
    const query=sanitizeVendorGridQuery(legacyFilters(url.searchParams,["status"]));
    query.filters=query.filters.filter(filter=>filter.field!=="accTracking");
    return nativeResult(request,await nativeApprovalPage(url.searchParams.get("accTracking"),query.page,query.limit,async(page,limit)=>{
      const result=await service.list(session,{...query,page,limit});return{rows:result.data.map(row=>nativeWov(row)),hasNext:result.meta.hasNext};
    },"WOV",session,services));
  }
  if (request.method !== "POST" || path) throw new Error("NATIVE_ACTION_UNAVAILABLE");
  if (body.action === "create") {
    checkPermission(session, permissionCodes.vendorCreate);
    const result = await service.create(session, createVendorRequestSchema.parse(body));
    return nativeResult(request, { ...result, reqId: result.wovId }, 201);
  }
  if (["submit", "approve", "reject"].includes(String(body.action))) {
    checkPermission(session, body.action === "submit" ? permissionCodes.vendorCreate : permissionCodes.vendorApprove);
    return nativeResult(request, nativeApproval(await approvalAction(body, session, services, { subjectType: "WOV", subjectId: requiredId(body.reqId) }),session.user));
  }
  if (body.action === "update-status") {
    checkPermission(session, permissionCodes.vendorUpdateStatus);
    if (body.qcStatus !== undefined || body.dateIn !== undefined || body.goodsConditionIn !== undefined) throw new Error("NATIVE_ACTION_UNAVAILABLE");
    const result = await service.updateStatus(session, requiredId(body.reqId), vendorStatusUpdateRequestSchema.parse(body));
    return nativeResult(request, { ...result, reqId: result.wovId });
  }
  throw new Error("NATIVE_ACTION_UNAVAILABLE");
}

async function handleWarehouse(request: Request, url: URL, body: Payload, session: WebSession, services: NativeCompatibilityServices): Promise<Response> {
  const service = services.warehouseService;
  const path = url.pathname.slice("/sm/warehouse".length);
  if (request.method === "GET") {
    if (path === "/upload-ticket") {
      checkPermission(session, permissionCodes.warehouseRequest);
      if (!url.searchParams.get("filename")?.trim()) throw new Error("INVALID_REQUEST");
      const contentType = normalizeAllowedImageContentType(url.searchParams.get("contentType") ?? "");
      const contentLength = parseUploadContentLength(url.searchParams.get("size"));
      const nonce = createUploadNonce();
      const objectKey = `warehouse-request/${session.user.employeeId}/${nonce}.${extensionForImageContentType(contentType)}`;
      const ticket = await new S3GalleryUploadTicketProvider(getApiEnv()).createTicket({ objectKey, contentType, contentLength });
      await storeUploadTicket({ nonce, employeeId: session.user.employeeId, objectKey });
      return nativeResult(request, { ...ticket, upload_url: ticket.uploadUrl, public_url: ticket.publicUrl });
    }
    if (path === "/canonical-workspace") {
      checkPermission(session, permissionCodes.inventoryView, permissionCodes.warehouseView,
        permissionCodes.warehouseRequestViewOwn, permissionCodes.warehouseRequest);
      const section = url.searchParams.get("section") ?? "requests";
      if (!["requests", "loans", "references", "balances"].includes(section)) throw new Error("INVALID_REQUEST");
      const offset = Number(url.searchParams.get("offset") ?? "0"), limit = Number(url.searchParams.get("limit") ?? "100");
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("INVALID_REQUEST");
      const consoleAccess = hasAnyPermission(session.user.permissions, [permissionCodes.inventoryView, permissionCodes.warehouseView]);
      if (!consoleAccess && section === "balances") throw new Error("FORBIDDEN");
      const inventory = services.inventoryService?.();
      if (!inventory) throw new Error("NATIVE_ACTION_UNAVAILABLE");
      const data = await inventory.read(section, session.user, !consoleAccess || url.searchParams.get("scope") === "own", { offset, limit });
      const response = nativeResult(request, data);
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    switch (path) {
      case "/logs":case "/my-items":case "/pending-approval":{
        const pending=path==="/pending-approval",own=path==="/my-items"||!session.user.permissions.includes(permissionCodes.warehouseView);
        if(pending)checkPermission(session,permissionCodes.warehouseApprove,permissionCodes.warehouseIssue);
        else checkPermission(session,permissionCodes.warehouseView,permissionCodes.warehouseRequestViewOwn,permissionCodes.warehouseRequest);
        const scoped=own&&!pending?ownRequests(session):session;
        const query=sanitizeWarehouseTransactionsQuery(legacyFilters(url.searchParams,["itemStatus","transactionType"]));
        const requestedStage=url.searchParams.get("approvalStatus")??query.filters.find(filter=>filter.field==="approvalStatus")?.value??null;
        const data=await nativeApprovalPage(requestedStage,query.page,query.limit,async(page,limit)=>{
          const result=await service.listTransactions(scoped,{...query,page,limit,filters:query.filters.filter(filter=>filter.field!=="approvalStatus")});
          return {rows:result.data.map(row=>nativeWarehouse({...row})),hasNext:result.meta?.hasNext??false};
        },"WAREHOUSE_REQUEST",session,services,pending);
        return nativeResult(request,{[path==="/logs"?"logs":"items"]:data});
      }
      case "/stock-card": {
        checkPermission(session, permissionCodes.warehouseStockCardView);
        const result = await service.listStockCard(session, sanitizeWarehouseGenericGridQuery(url.searchParams, "dateIn"));
        return nativeResult(request, { items: result.data });
      }
      case "/storage-locations": {
        checkPermission(session, permissionCodes.warehouseView, permissionCodes.warehouseRequest);
        const result = await service.listStorageLocations(session, sanitizeWarehouseGenericGridQuery(url.searchParams, "label"));
        return nativeResult(request, { items: result.data });
      }
      case "/items/search": {
        checkPermission(session, permissionCodes.warehouseView, permissionCodes.warehouseRequest);
        const params = new URLSearchParams(url.searchParams);
        params.set("search", params.get("q") ?? "");
        if (params.get("category")) params.append("filter", `itemCategory:eq:${params.get("category")}`);
        const result = await service.listItems(session, sanitizeWarehouseGenericGridQuery(params, "itemName"));
        return nativeResult(request, { items: result.data });
      }
      default: throw new Error("NATIVE_ACTION_UNAVAILABLE");
    }
  }
  if (["POST", "PUT"].includes(request.method) && !path && ["submit", "approve", "reject"].includes(String(body.action))) {
    if (typeof body.approved === "boolean" && body.approved !== (body.action === "approve")) throw new Error("INVALID_REQUEST");
    if(body.action==="submit")checkPermission(session,permissionCodes.warehouseRequest);
    else checkPermission(session,permissionCodes.warehouseApprove,permissionCodes.warehouseIssue);
    return nativeResult(request, nativeApproval(await approvalAction(body, session, services, { subjectType: "WAREHOUSE_REQUEST", subjectId: requiredId(body.logId ?? body.reqId) }),session.user));
  }
  if (request.method === "POST" && !path && body.action === "canonical-command") {
    const inventory = services.inventoryService?.();
    if (!inventory) throw new Error("NATIVE_ACTION_UNAVAILABLE");
    const result=await inventory.execute(body.command,session.user);
    if(body.command&&typeof body.command==="object"&&"action" in body.command&&body.command.action==="REQUEST"&&services.approvalCoordinator){
      const approvalStartError=await services.approvalCoordinator().startAfterCommit({subjectType:"WAREHOUSE_REQUEST",subjectId:result.id},session.user,result.version);
      return nativeResult(request,{...result,...(approvalStartError?{approvalStartError}:{})});
    }
    return nativeResult(request,result);
  }
  if (request.method === "POST" && !path && body.action === "create") {
    checkPermission(session, permissionCodes.warehouseRequest);
    bindActor(session, body.employeeId);
    const input = createWarehouseRequestSchema.parse({ ...body, jobName: body.jobdesc ?? body.jobName,
      divisionName: body.division ?? body.divisionName, requesterEmployeeId: session.user.employeeId });
    return nativeResult(request, await service.createRequest(session, input), 201);
  }
  throw new Error("NATIVE_ACTION_UNAVAILABLE");
}

export async function handleNativeCompatibilityRoute(request: Request, authService: AuthService, services: NativeCompatibilityServices): Promise<Response | null> {
  const url = new URL(request.url);
  const domain = /^\/sm\/(wo|pr|wov|warehouse)(?:\/|$)/u.exec(url.pathname)?.[1];
  if (!domain) return null;
  try {
    const session = await authService.getCurrentSession(request);
    if (!session) return errorResponse(request, "Sesi diperlukan.", 401, "UNAUTHORIZED");
    if (session.user.roleProfile?.mobileEnabled === false) throw new Error("FORBIDDEN");
    let body: Payload = {};
    if (request.method !== "GET" && request.method !== "HEAD") {
      const input: unknown = await request.json();
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("INVALID_REQUEST");
      body = input as Payload;
      body.operationKey ??= body.commandId ?? request.headers.get("Idempotency-Key") ?? undefined;
    }
    bindActor(session, url.searchParams.get("userId"));
    bindActor(session, body.userId);
    if (domain === "wo") return await handleWo(request, url, body, session, services, authService);
    if (domain === "pr") return await handlePr(request, url, body, session, services);
    if (domain === "wov") return await handleWov(request, url, body, session, services);
    return await handleWarehouse(request, url, body, session, services);
  } catch (error) {
    const code = error instanceof Error ? error.message : "INTERNAL_ERROR";
    if (error instanceof ZodError || error instanceof SyntaxError || code === "INVALID_REQUEST") return errorResponse(request, "Request tidak valid.", 400, "INVALID_REQUEST");
    if (code === "FORBIDDEN" || code === "ACTOR_MISMATCH" || code.endsWith("_FORBIDDEN")) return errorResponse(request, "Akses ditolak.", 403, code);
    if (code.endsWith("_NOT_FOUND")) return errorResponse(request, "Data tidak ditemukan.", 404, code);
    if(code==="APPROVAL_ACTOR_REVOKED")return errorResponse(request,"Kewenangan approval telah berubah.",403,code);
    if (code.startsWith("PR_WAREHOUSE_SOURCE_")) return errorResponse(request, "Asal permintaan gudang tidak sesuai atau sudah selesai. Periksa item, unit, dan divisi tujuan.", error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : 409, code);
    if (code === "WOV_COUNTDOWN_PARENT_MISMATCH") return errorResponse(request, "Pekerjaan Countdown tidak sesuai dengan unit atau panel item. Pilih kembali pekerjaan yang sesuai.", 409, code);
    if(code==="NATIVE_APPROVAL_QUERY_LIMIT")return errorResponse(request,"Persempit pencarian approval.",503,code);
    if (code === "NATIVE_ACTION_UNAVAILABLE") return errorResponse(request, "Aksi memerlukan alur transaksi canonical yang didukung.", 409, code);
    if (code === "WO_MASTER_PANEL_CREATE_DISABLED") return errorResponse(request, "Buat Master Panel melalui Pendataan terlebih dahulu, lalu pilih panel tersebut pada WO.", 400, code);
    if (["INVALID_UPLOAD_CONTENT_TYPE", "UPLOAD_SIZE_REQUIRED", "INVALID_UPLOAD_SIZE"].includes(code)) return errorResponse(request, "Pilih foto JPEG, PNG, atau WebP dengan ukuran file yang valid.", 400, code);
    if (code === "UPLOAD_TOO_LARGE") return errorResponse(request, "Ukuran foto maksimal 10 MB.", 413, code);
    if (code === "GALLERY_UPLOAD_NOT_CONFIGURED") return errorResponse(request, "Penyimpanan foto belum tersedia. Coba kembali setelah layanan siap.", 503, code);
    if (/^(WO_|COUNTDOWN_|APPROVAL_|INVALID_STATUS|IDEMPOTENCY_|OPERATION_|FINAL_APPROVAL_)/u.test(code)) return errorResponse(request, "Transaksi belum dapat diproses.", 409, code);
    if (error instanceof Error && "status" in error && typeof error.status === "number" && error.status >= 400 && error.status < 500) return errorResponse(request, "Transaksi belum dapat diproses.", error.status, code);
    return errorResponse(request, "Transaksi gagal diproses.", 500, "INTERNAL_ERROR");
  }
}
