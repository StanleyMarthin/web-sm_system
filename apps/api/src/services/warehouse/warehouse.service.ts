import type {
  CreateWarehouseItem,
  CreateWarehouseStockCard,
  CreateWarehouseStockAdjustment,
  CreateWarehouseStockOpname,
  CreateWarehouseStorageLocation,
  CreateWarehouseRequest,
  WarehouseApproveRequest,
  WarehouseDashboardDivisionUsageRecord,
  WarehouseDashboardLateUserRecord,
  WarehouseDashboardLowStockRecord,
  WarehouseDashboardMaterialOutRecord,
  WarehouseDashboardSummary,
  WarehouseItemCategory,
  WarehouseItemRecord,
  WarehouseMutationResult,
  WarehouseRequestJobOption,
  WarehouseRequestStockCardOption,
  WarehouseReadyRequest,
  WarehouseRejectRequest,
  WarehouseIssueRequest,
  WarehouseReturnRequest,
  WarehouseStoreRequest,
  WarehouseStockAdjustmentMutationResult,
  WarehouseStockCardRecord,
  WarehouseStockOpnameMutationResult,
  WarehouseStorageLocationRecord,
  WarehouseMasterRecord,
  SaveWarehouseMaster,
  WarehouseTransactionQuery,
  WarehouseTransactionRecord,
  WarehouseTransactionsSummary,
  UpdateWarehouseItem,
  UpdateWarehouseStockCard,
  UpdateWarehouseStorageLocation,
} from "@smsystem/contracts/warehouse";
import { permissionCodes } from "@smsystem/permissions";
import { getApiEnv } from "@/config/env";
import type { AuditService } from "@/services/audit/audit.service";
import { DefaultAuditService } from "@/services/audit/audit.service";
import { MySqlAuditRepository } from "@/repositories/audit/audit.repo";
import {
  MySqlWarehouseRepository,
  type WarehouseRepository,
} from "@/repositories/warehouse/warehouse.repo";
import { S3GalleryUploadTicketProvider } from "@/services/storage/r2-upload.service";
import type { WebSession } from "@/services/auth/session.service";
import { TtlCache } from "@/lib/ttl-cache";
import { randomUUID } from "node:crypto";
import { ApprovalCoordinator } from "@/services/approval/approval.service";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import {
  notifyMobileEmployees,
  resolveEmployeeIdsByPermission,
} from "@/services/notifications/mobile-notification.service";
import {
  createUploadNonce,
  extensionForImageContentType,
  normalizeAllowedImageContentType,
  storeUploadTicket,
} from "@/security/upload-ticket";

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

function nextApprovalStage(
  itemCategory: WarehouseItemCategory,
  currentStage: WarehouseTransactionRecord["approvalStatus"],
): WarehouseTransactionRecord["approvalStatus"] {
  if (currentStage === "PENDING_KD") {
    if (itemCategory === "TOOLS" || itemCategory === "CONSUMABLE") {
      return "APPROVED";
    }

    return "PENDING_KEPALA_GUDANG";
  }

  if (currentStage === "PENDING_KEPALA_GUDANG") {
    if (itemCategory === "SPARE_PART" || itemCategory === "BAHAN") {
      return "PENDING_PPIC";
    }

    return "APPROVED";
  }

  if (currentStage === "PENDING_PPIC") {
    return "APPROVED";
  }

  return currentStage;
}

function sanitizePath(value: string): string {
  return value
    .replaceAll("/", "-")
    .replaceAll(/[^\w\- ]/gu, "_")
    .trim();
}

const warehouseNotification = (
  employeeIds: string[],
  title: string,
  body: string,
  data: Record<string, string>,
) => notifyMobileEmployees(employeeIds, { title, body, data }, "sm_warehouse");

const warehousePermissionNotification = async (
  permission: string,
  divisionId: number | undefined,
  title: string,
  body: string,
  data: Record<string, string>,
) => notifyMobileEmployees(
  await resolveEmployeeIdsByPermission(permission, divisionId),
  { title, body, data },
  "sm_warehouse",
);

export interface WarehouseNotifications {
  direct: typeof warehouseNotification;
  permission: typeof warehousePermissionNotification;
}

interface WarehouseListResult<T> {
  data: T[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
  query: WarehouseTransactionQuery;
}

interface WarehouseTransactionsResult extends WarehouseListResult<WarehouseTransactionRecord> {
  references: Awaited<ReturnType<WarehouseRepository["listTransactionReferences"]>>;
  summary: WarehouseTransactionsSummary;
}

export interface WarehouseUploadTicketProvider {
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

export interface WarehouseService {
  listWarehouses(session:WebSession,query:WarehouseTransactionQuery):Promise<WarehouseListResult<WarehouseMasterRecord>>;
  saveWarehouse(session:WebSession,input:SaveWarehouseMaster):Promise<WarehouseMasterRecord>;
  getDashboard(session: WebSession): Promise<{
    summary: WarehouseDashboardSummary;
    lateUsers: WarehouseDashboardLateUserRecord[];
    divisionsUsing: WarehouseDashboardDivisionUsageRecord[];
    materialsOut: WarehouseDashboardMaterialOutRecord[];
    lowStockAlerts: WarehouseDashboardLowStockRecord[];
  }>;
  listTransactions(
    session: WebSession,
    query: WarehouseTransactionQuery,
  ): Promise<WarehouseTransactionsResult>;
  listPendingApproval(session: WebSession): Promise<WarehouseTransactionRecord[]>;
  listRequestJobs(
    session: WebSession,
    query: { date: string; isOvertime: boolean; divisionId: number | null },
  ): Promise<WarehouseRequestJobOption[]>;
  listTransferStockCards(
    session: WebSession,
    query: { coreId: string; search: string },
  ): Promise<WarehouseRequestStockCardOption[]>;
  listRequestEmployees(
    session: WebSession,
    query: { divisionId: number | null },
  ): Promise<Array<{ value: string; label: string }>>;
  listRequestStockCards(
    session: WebSession,
    query: { coreId: string; search: string },
  ): Promise<WarehouseRequestStockCardOption[]>;
  listStockCard(
    session: WebSession,
    query: WarehouseTransactionQuery,
  ): Promise<WarehouseListResult<Awaited<ReturnType<WarehouseRepository["listStockCard"]>>["rows"][number]>>;
  listStockCardReferences(
    session: WebSession,
    query: { unitId: string | null; search: string },
  ): Promise<Awaited<ReturnType<WarehouseRepository["listStockCardReferences"]>>>;
  listItems(
    session: WebSession,
    query: WarehouseTransactionQuery,
  ): Promise<WarehouseListResult<Awaited<ReturnType<WarehouseRepository["listItems"]>>["rows"][number]>>;
  createItem(
    session: WebSession,
    input: CreateWarehouseItem,
  ): Promise<WarehouseItemRecord>;
  updateItem(
    session: WebSession,
    input: UpdateWarehouseItem,
  ): Promise<WarehouseItemRecord>;
  deleteItem(
    session: WebSession,
    itemId: string,
  ): Promise<WarehouseItemRecord>;
  listMaterialUsage(
    session: WebSession,
    query: WarehouseTransactionQuery,
  ): Promise<WarehouseListResult<Awaited<ReturnType<WarehouseRepository["listMaterialUsage"]>>["rows"][number]>>;
  listStorageLocations(
    session: WebSession,
    query: WarehouseTransactionQuery,
  ): Promise<WarehouseListResult<Awaited<ReturnType<WarehouseRepository["listStorageLocations"]>>["rows"][number]> & {references?: {warehouses:Array<{value:string;label:string}>}} >;
  listStockOpnames(
    session: WebSession,
    query: WarehouseTransactionQuery,
  ): Promise<WarehouseListResult<Awaited<ReturnType<WarehouseRepository["listStockOpnames"]>>["rows"][number]> & {
    references: Awaited<ReturnType<WarehouseRepository["listTransactionReferences"]>>;
  }>;
  listStockAdjustments(
    session: WebSession,
    query: WarehouseTransactionQuery,
  ): Promise<WarehouseListResult<Awaited<ReturnType<WarehouseRepository["listStockAdjustments"]>>["rows"][number]> & {
    references: Awaited<ReturnType<WarehouseRepository["listTransactionReferences"]>>;
  }>;
  createRequest(
    session: WebSession,
    input: CreateWarehouseRequest,
  ): Promise<WarehouseMutationResult>;
  createStockOpname(
    session: WebSession,
    input: CreateWarehouseStockOpname,
  ): Promise<WarehouseStockOpnameMutationResult>;
  createStockAdjustment(
    session: WebSession,
    input: CreateWarehouseStockAdjustment,
  ): Promise<WarehouseStockAdjustmentMutationResult>;
  createStockCard(
    session: WebSession,
    input: CreateWarehouseStockCard,
  ): Promise<WarehouseStockCardRecord>;
  updateStockCard(
    session: WebSession,
    input: UpdateWarehouseStockCard,
  ): Promise<WarehouseStockCardRecord>;
  deleteStockCard(
    session: WebSession,
    stockCardId: string,
  ): Promise<WarehouseStockCardRecord>;
  approve(
    session: WebSession,
    input: WarehouseApproveRequest,
  ): Promise<WarehouseMutationResult>;
  ready(
    session: WebSession,
    input: WarehouseReadyRequest,
  ): Promise<WarehouseMutationResult>;
  reject(
    session: WebSession,
    input: WarehouseRejectRequest,
  ): Promise<WarehouseMutationResult>;
  issue(
    session: WebSession,
    input: WarehouseIssueRequest,
  ): Promise<WarehouseMutationResult>;
  returnItem(
    session: WebSession,
    input: WarehouseReturnRequest,
  ): Promise<WarehouseMutationResult>;
  storeItem(
    session: WebSession,
    input: WarehouseStoreRequest,
  ): Promise<WarehouseMutationResult>;
  createStockCardUploadTicket(
    session: WebSession,
    input: { stockCardId: string; filename: string; contentType: string; contentLength: number },
  ): Promise<{ uploadUrl: string; publicUrl: string; objectKey: string }>;
  updateStockCardPhotos(
    session: WebSession,
    input: { stockCardId: string; photoUrls: string[] },
  ): Promise<{ stockCardId: string; photoUrls: string[] }>;
  createStorageLocation(
    session: WebSession,
    input: CreateWarehouseStorageLocation,
  ): Promise<WarehouseStorageLocationRecord>;
  updateStorageLocation(
    session: WebSession,
    input: UpdateWarehouseStorageLocation,
  ): Promise<WarehouseStorageLocationRecord>;
  deleteStorageLocation(
    session: WebSession,
    storageLocationId: number,
  ): Promise<WarehouseStorageLocationRecord>;
}

const WAREHOUSE_REFERENCE_CACHE_TTL_MS = 60_000;
const warehouseTransactionReferenceCache = new TtlCache<
  Awaited<ReturnType<WarehouseRepository["listTransactionReferences"]>>
>(WAREHOUSE_REFERENCE_CACHE_TTL_MS);

function warehouseScopeCacheKey(session: WebSession): string {
  return JSON.stringify({
    employeeId: session.user.employeeId,
    scope: session.user.scope,
  });
}

export class DefaultWarehouseService implements WarehouseService {
  constructor(
    private readonly repository: WarehouseRepository = new MySqlWarehouseRepository(),
    private readonly auditService: AuditService = new DefaultAuditService(
      new MySqlAuditRepository(),
    ),
    private readonly uploadTicketProvider: WarehouseUploadTicketProvider =
      new S3GalleryUploadTicketProvider(getApiEnv()),
    private readonly notifications: WarehouseNotifications = {direct:warehouseNotification,permission:warehousePermissionNotification},
  ) {}

  async getDashboard(session: WebSession) {
    return this.repository.getDashboard({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
    });
  }

  private getTransactionReferences(session: WebSession) {
    return warehouseTransactionReferenceCache.getOrCreate(
      warehouseScopeCacheKey(session),
      () =>
        this.repository.listTransactionReferences({
          employeeId: session.user.employeeId,
          scope: session.user.scope,
        }),
    );
  }

  async listTransactions(
    session: WebSession,
    query: WarehouseTransactionQuery,
  ): Promise<WarehouseTransactionsResult> {
    const [listResult, references] = await Promise.all([
      this.repository.listTransactions({
        employeeId: session.user.employeeId,
        scope: session.user.scope,
        query,
      }),
      this.getTransactionReferences(session),
    ]);

    return {
      data: listResult.rows,
      meta: buildMeta(query.page, query.limit, listResult.total),
      query,
      references,
      summary: listResult.summary,
    };
  }

  async listPendingApproval(session: WebSession) {
    return this.repository.listPendingApproval({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
    });
  }

  async listRequestJobs(
    session: WebSession,
    query: { date: string; isOvertime: boolean; divisionId: number | null },
  ) {
    return this.repository.listRequestJobs({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      ...query,
    });
  }

  async listRequestEmployees(
    session: WebSession,
    query: { divisionId: number | null },
  ) {
    return this.repository.listRequestEmployees({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      ...query,
    });
  }

  async listRequestStockCards(
    session: WebSession,
    query: { coreId: string; search: string },
  ) {
    return this.repository.listRequestStockCards({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      ...query,
    });
  }

  async listTransferStockCards(
    session: WebSession,
    query: { coreId: string; search: string },
  ) {
    const jobContext = await this.repository.findRequestJobByCoreId({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      coreId: query.coreId,
    });
    if (!jobContext) {
      return [];
    }

    return this.repository.listTransferStockCards({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      destinationCarId: jobContext.carId,
      search: query.search,
    });
  }

  async listStockCard(session: WebSession, query: WarehouseTransactionQuery) {
    const result = await this.repository.listStockCard({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      query,
    });

    return {
      data: result.rows,
      meta: buildMeta(query.page, query.limit, result.total),
      query,
    };
  }

  async listStockCardReferences(
    session: WebSession,
    query: { unitId: string | null; search: string },
  ) {
    return this.repository.listStockCardReferences({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      unitId: query.unitId,
      search: query.search,
    });
  }

  private async assertStockCardWriteScope(
    session: WebSession,
    input: Pick<CreateWarehouseStockCard, "carId">,
  ) {
    const unit = await this.repository.findStockCardUnitById(input.carId);
    if (!unit) {
      throw new Error("UNIT_NOT_FOUND");
    }

    const canAccessCar = await this.repository.canAccessCar({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      carId: input.carId,
    });
    if (!canAccessCar) {
      throw new Error("WAREHOUSE_SCOPE_DENIED");
    }
  }

  async createStockCard(
    session: WebSession,
    input: CreateWarehouseStockCard,
  ) {
    await this.assertStockCardWriteScope(session, input);
    const result = await this.repository.createStockCard(input);
    warehouseTransactionReferenceCache.clear();
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.stock-card.create",
      module: "warehouse",
      recordId: result.stockCardId,
      newValue: result,
    });
    return result;
  }

  async updateStockCard(
    session: WebSession,
    input: UpdateWarehouseStockCard,
  ) {
    const current = await this.repository.findStockCardById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      stockCardId: input.stockCardId,
    });
    if (!current) {
      throw new Error("WAREHOUSE_STOCK_CARD_SCOPE_DENIED");
    }

    await this.assertStockCardWriteScope(session, input);
    const result = await this.repository.updateStockCard(input);
    warehouseTransactionReferenceCache.clear();
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.stock-card.update",
      module: "warehouse",
      recordId: input.stockCardId,
      oldValue: current,
      newValue: result,
    });
    return result;
  }

  async deleteStockCard(
    session: WebSession,
    stockCardId: string,
  ) {
    const current = await this.repository.findStockCardById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      stockCardId,
    });
    if (!current) {
      throw new Error("WAREHOUSE_STOCK_CARD_SCOPE_DENIED");
    }

    const result = await this.repository.deleteStockCard(stockCardId);
    warehouseTransactionReferenceCache.clear();
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.stock-card.delete",
      module: "warehouse",
      recordId: stockCardId,
      oldValue: current,
      newValue: result,
    });
    return result;
  }

  async listItems(session: WebSession, query: WarehouseTransactionQuery) {
    const result = await this.repository.listItems({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      query,
    });

    return {
      data: result.rows,
      meta: buildMeta(query.page, query.limit, result.total),
      query,
    };
  }

  async createItem(session: WebSession, input: CreateWarehouseItem) {
    const result = await this.repository.createItem(input);
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.item.create",
      module: "warehouse",
      recordId: result.itemId,
      newValue: result,
    });
    return result;
  }

  async updateItem(session: WebSession, input: UpdateWarehouseItem) {
    const result = await this.repository.updateItem(input);
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.item.update",
      module: "warehouse",
      recordId: input.itemId,
      newValue: result,
    });
    return result;
  }

  async deleteItem(session: WebSession, itemId: string) {
    const result = await this.repository.deactivateItem(itemId);
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.item.delete",
      module: "warehouse",
      recordId: itemId,
      newValue: result,
    });
    return result;
  }

  async listMaterialUsage(session: WebSession, query: WarehouseTransactionQuery) {
    const result = await this.repository.listMaterialUsage({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      query,
    });

    return {
      data: result.rows,
      meta: buildMeta(query.page, query.limit, result.total),
      query,
    };
  }

  async listWarehouses(session:WebSession,query:WarehouseTransactionQuery){
    if(!session.user.permissions.includes(permissionCodes.warehouseView))throw new Error("FORBIDDEN");
    if(!this.repository.listWarehouses)throw new Error("WAREHOUSE_MASTER_UNAVAILABLE");
    const result=await this.repository.listWarehouses({employeeId:session.user.employeeId,scope:session.user.scope,query});
    return {data:result.rows,meta:buildMeta(query.page,query.limit,result.total),query};
  }

  async saveWarehouse(session:WebSession,input:SaveWarehouseMaster){
    if(!session.user.permissions.includes(permissionCodes.warehouseLocationManage))throw new Error("FORBIDDEN");
    if(!this.repository.saveWarehouse)throw new Error("WAREHOUSE_MASTER_UNAVAILABLE");
    const result=await this.repository.saveWarehouse(input,session.user.employeeId);
    warehouseTransactionReferenceCache.clear();
    return result;
  }

  async listStorageLocations(session: WebSession, query: WarehouseTransactionQuery) {
    const result = await this.repository.listStorageLocations({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      query,
    });

    return {
      data: result.rows,
      meta: buildMeta(query.page, query.limit, result.total),
      query,
      references: result.references,
    };
  }

  async listStockOpnames(session: WebSession, query: WarehouseTransactionQuery) {
    const [result, references] = await Promise.all([
      this.repository.listStockOpnames({
        employeeId: session.user.employeeId,
        scope: session.user.scope,
        query,
      }),
      this.getTransactionReferences(session),
    ]);

    return {
      data: result.rows,
      meta: buildMeta(query.page, query.limit, result.total),
      query,
      references,
    };
  }

  async listStockAdjustments(session: WebSession, query: WarehouseTransactionQuery) {
    const [result, references] = await Promise.all([
      this.repository.listStockAdjustments({
        employeeId: session.user.employeeId,
        scope: session.user.scope,
        query,
      }),
      this.getTransactionReferences(session),
    ]);

    return {
      data: result.rows,
      meta: buildMeta(query.page, query.limit, result.total),
      query,
      references,
    };
  }

  async createRequest(
    session: WebSession,
    input: CreateWarehouseRequest,
  ): Promise<WarehouseMutationResult> {
    const isTransferPart = input.transactionType === "TRANSFER_PART";
    let transferSourceCarId: string | null = null;
    let transferSourceUnitName: string | null = null;
    const requestedEmployeeId = input.requesterEmployeeId?.trim() || session.user.employeeId;
    const requester = await this.repository.findRequestEmployeeById(requestedEmployeeId);
    if (!requester) {
      throw new Error("WAREHOUSE_REQUESTER_NOT_FOUND");
    }

    const requestedDivisionId = input.divisionId ?? session.user.divisionId;
    const effectiveDivisionId = requestedDivisionId ?? requester.divisionId;
    const requestedDivisionName = input.divisionName?.trim() || requester.divisionName || null;
    const canOverrideDivision =
      effectiveDivisionId === null ||
      effectiveDivisionId === session.user.divisionId ||
      session.user.scope.canViewAllUnits ||
      session.user.scope.managedDivisionIds.includes(effectiveDivisionId) ||
      session.user.scope.divisionIds.includes(effectiveDivisionId);

    if (!canOverrideDivision) {
      throw new Error("WAREHOUSE_DIVISION_SCOPE_DENIED");
    }

    if (effectiveDivisionId !== null && requester.divisionId !== null && requester.divisionId !== effectiveDivisionId) {
      throw new Error("WAREHOUSE_REQUESTER_DIVISION_MISMATCH");
    }

    const divisionId = effectiveDivisionId;
    if (divisionId === null) {
      throw new Error("MISSING_DIVISION");
    }

    const jobContext = input.coreId
      ? await this.repository.findRequestJobByCoreId({
          employeeId: session.user.employeeId,
          scope: session.user.scope,
          coreId: input.coreId,
        })
      : null;
    if (input.coreId && !jobContext) {
      throw new Error("WAREHOUSE_SCOPE_DENIED");
    }
    if (!input.coreId && !(this.repository instanceof MySqlWarehouseRepository)) {
      throw new Error("WAREHOUSE_JOB_REQUIRED");
    }

    if (
      jobContext && effectiveDivisionId !== null &&
      jobContext?.divisionId !== null &&
      jobContext?.divisionId !== effectiveDivisionId
    ) {
      throw new Error("WAREHOUSE_JOB_DIVISION_MISMATCH");
    }

    if (isTransferPart) {
      if (input.itemCategory !== "SPARE_PART") {
        throw new Error("WAREHOUSE_TRANSFER_CATEGORY_INVALID");
      }
      if (!input.stockCardId) {
        throw new Error("WAREHOUSE_STOCK_CARD_REQUIRED");
      }
      const transferSource = await this.repository.findTransferStockCardById({
        employeeId: session.user.employeeId,
        scope: session.user.scope,
        stockCardId: input.stockCardId,
        destinationCarId: jobContext?.carId ?? "",
      });
      if (!transferSource) {
        throw new Error("WAREHOUSE_TRANSFER_SOURCE_NOT_FOUND");
      }
      transferSourceCarId = transferSource.carId;
      transferSourceUnitName = transferSource.unitName;
      input = {
        ...input,
        itemMasterId: transferSource.itemMasterId ?? input.itemMasterId,
        itemName: input.itemName?.trim() || transferSource.partName,
        uom: input.uom?.trim() || transferSource.uom,
      };
    }

    const resolvedInput: CreateWarehouseRequest = jobContext
      ? {
          ...input,
          carId: jobContext.carId,
          unitName: jobContext.unitName,
          panelName: jobContext.panelName,
          jobName: jobContext.jobName,
          targetSearchDate: input.targetSearchDate ?? jobContext.targetSearchDate,
          deadlineDate: input.deadlineDate ?? jobContext.deadlineDate,
        }
      : input;

    const canAccessCar = await this.repository.canAccessCar({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      carId: resolvedInput.carId,
    });
    if (!canAccessCar) {
      throw new Error("WAREHOUSE_SCOPE_DENIED");
    }

    if (input.stockCardId && !isTransferPart) {
      const canUseStockCard = await this.repository.canUseStockCardForCore({
        employeeId: session.user.employeeId,
        scope: session.user.scope,
        coreId: input.coreId ?? "",
        stockCardId: input.stockCardId,
      });
      if (!canUseStockCard) {
        throw new Error("WAREHOUSE_STOCK_CARD_SCOPE_DENIED");
      }
    }

    const resolvedDivisionName =
      requestedDivisionName ||
      (await this.repository.findDivisionNameById(divisionId)) ||
      session.user.divisionName ||
      "-";
    const resolvedRequesterName = requester.fullName;

    if (this.repository instanceof MySqlWarehouseRepository) {
      if (requester.employeeId !== session.user.employeeId) throw new Error("INVENTORY_REQUEST_MAKER_REQUIRED");
      if (!resolvedInput.itemMasterId) throw new Error("INVENTORY_CANONICAL_ITEM_REQUIRED");
      if(!input.operationKey)throw new Error("WAREHOUSE_COMMAND_IDENTITY_REQUIRED");
      const inventory=new DefaultInventoryService();
      const result = await inventory.execute({ action:"REQUEST",operationKey:input.operationKey,businessEventKey:input.businessEventKey??`legacy-request:${session.user.employeeId}:${input.operationKey}`,carId:resolvedInput.carId,...(resolvedInput.notes==null?{}:{notes:resolvedInput.notes}),...(resolvedInput.photoUrls===undefined?{}:{photoUrls:resolvedInput.photoUrls}),...(resolvedInput.itemCondition===undefined?{}:{itemCondition:resolvedInput.itemCondition}),items:[{itemId:resolvedInput.itemMasterId,quantity:String(resolvedInput.qty),purpose:resolvedInput.transactionType==="PEMINJAMAN"?"LOAN":resolvedInput.transactionType==="PENYIMPANAN"?"STORE":resolvedInput.itemCategory==="BAHAN"||resolvedInput.itemCategory==="CONSUMABLE"?"MATERIAL":"INSTALL",countdownId:resolvedInput.coreId ?? null,returnDeadlineAt:resolvedInput.deadlineDate?`${resolvedInput.deadlineDate}T23:59:59+07:00`:null}]},session.user);
      const approvalStartError=await new ApprovalCoordinator(inventory.approvalAdapters()).startAfterCommit({subjectType:"WAREHOUSE_REQUEST",subjectId:result.id},session.user,result.version);
      return {transactionId:result.id,approvalStatus:"PENDING_KD",itemStatus:"OPEN",transactionType:resolvedInput.transactionType,...(approvalStartError?{approvalStartError}:{})};
    }

    const result = await this.repository.createRequest(
      {
        actorId: session.user.employeeId,
        actorName: session.user.fullName,
        requesterEmployeeId: requester.employeeId,
        requesterName: resolvedRequesterName,
        divisionId,
        divisionName: resolvedDivisionName,
        sourceCarId: transferSourceCarId,
        sourceUnitName: transferSourceUnitName,
      },
      resolvedInput,
    );

    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.request.create",
      module: "warehouse",
      recordId: result.transactionId,
      newValue: resolvedInput,
    });

    const notificationData = {
      logId: result.transactionId,
      approvalStatus: result.approvalStatus,
      itemStatus: result.itemStatus,
      module: "warehouse",
    };
    if (result.approvalStatus === "APPROVED") {
      await this.notifications.permission(
        permissionCodes.warehouseReady,
        undefined,
        "Permintaan Tools Baru",
        `${resolvedRequesterName} meminta ${resolvedInput.itemName}. Tidak perlu approval dan langsung masuk antrean gudang untuk disiapkan.`,
        notificationData,
      );
    } else {
      await this.notifications.permission(
        permissionCodes.warehouseApprove,
        divisionId,
        "Permintaan Gudang Baru",
        `${resolvedRequesterName} mengajukan ${resolvedInput.itemName}. Menunggu persetujuan KD Divisi.`,
        notificationData,
      );
    }

    return result;
  }

  async createStockOpname(
    session: WebSession,
    input: CreateWarehouseStockOpname,
  ): Promise<WarehouseStockOpnameMutationResult> {
    const divisionId = session.user.divisionId;
    if (divisionId === null) {
      throw new Error("MISSING_DIVISION");
    }

    if (input.carId) {
      const canAccessCar = await this.repository.canAccessCar({
        employeeId: session.user.employeeId,
        scope: session.user.scope,
        carId: input.carId,
      });
      if (!canAccessCar) {
        throw new Error("WAREHOUSE_SCOPE_DENIED");
      }
    }

    const result = await this.repository.createStockOpname(
      {
        actorId: session.user.employeeId,
        actorName: session.user.fullName,
        divisionId,
        divisionName: session.user.divisionName,
      },
      input,
    );

    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.stock-opname.create",
      module: "warehouse",
      recordId: result.opnameId,
      newValue: input,
    });

    return result;
  }

  async createStockAdjustment(
    session: WebSession,
    input: CreateWarehouseStockAdjustment,
  ): Promise<WarehouseStockAdjustmentMutationResult> {
    const divisionId = session.user.divisionId;
    if (divisionId === null) {
      throw new Error("MISSING_DIVISION");
    }

    if (input.carId) {
      const canAccessCar = await this.repository.canAccessCar({
        employeeId: session.user.employeeId,
        scope: session.user.scope,
        carId: input.carId,
      });
      if (!canAccessCar) {
        throw new Error("WAREHOUSE_SCOPE_DENIED");
      }
    }

    const result = await this.repository.createStockAdjustment(
      {
        actorId: session.user.employeeId,
        actorName: session.user.fullName,
        divisionId,
        divisionName: session.user.divisionName,
      },
      input,
    );

    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.stock-adjustment.create",
      module: "warehouse",
      recordId: result.adjustmentId,
      newValue: input,
    });

    return result;
  }

  async approve(
    session: WebSession,
    input: WarehouseApproveRequest,
  ): Promise<WarehouseMutationResult> {
    const detail = await this.repository.findTransactionById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      transactionId: input.transactionId,
    });
    if (!detail) {
      throw new Error("WAREHOUSE_TRANSACTION_NOT_FOUND");
    }

    if (
      detail.approvalStatus === "APPROVED" ||
      detail.approvalStatus === "REJECTED"
    ) {
      throw new Error("WAREHOUSE_INVALID_APPROVAL_STATE");
    }

    const nextStage = nextApprovalStage(detail.itemCategory, detail.approvalStatus);
    const result = await this.repository.updateApprovalStatus(
      input.transactionId,
      nextStage,
      input.notes,
    );

    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.approve",
      module: "warehouse",
      recordId: input.transactionId,
      oldValue: {
        approvalStatus: detail.approvalStatus,
        itemStatus: detail.itemStatus,
      },
      newValue: result,
    });

    const notificationData = {
      logId: input.transactionId,
      approvalStatus: nextStage,
      module: "warehouse",
    };
    if (nextStage === "APPROVED") {
      await this.notifications.direct(
        [detail.employeeId],
        "Permintaan Gudang Disetujui",
        `Permintaan ${detail.itemName} pada request ${input.transactionId} sudah disetujui dan diteruskan ke gudang untuk disiapkan.`,
        notificationData,
      );
      if (detail.transactionType !== "PENYIMPANAN") {
        await this.notifications.permission(
          permissionCodes.warehouseReady,
          undefined,
          "Permintaan Gudang Disetujui",
          `Permintaan ${detail.itemName} pada request ${input.transactionId} sudah disetujui dan diteruskan ke gudang untuk disiapkan.`,
          notificationData,
        );
      }
    } else {
      await this.notifications.permission(
        permissionCodes.warehouseApprove,
        nextStage === "PENDING_KD" ? detail.divisionId ?? undefined : undefined,
        "Permintaan Gudang Lanjut Proses",
        `Permintaan ${detail.itemName} pada request ${input.transactionId} lanjut ke tahap ${nextStage === "PENDING_KEPALA_GUDANG" ? "Kepala Gudang" : "PPIC"}.`,
        notificationData,
      );
    }

    return result;
  }

  async reject(
    session: WebSession,
    input: WarehouseRejectRequest,
  ): Promise<WarehouseMutationResult> {
    const detail = await this.repository.findTransactionById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      transactionId: input.transactionId,
    });
    if (!detail) {
      throw new Error("WAREHOUSE_TRANSACTION_NOT_FOUND");
    }

    if (
      detail.approvalStatus === "APPROVED" ||
      detail.approvalStatus === "REJECTED"
    ) {
      throw new Error("WAREHOUSE_INVALID_APPROVAL_STATE");
    }

    const result = await this.repository.reject(input.transactionId, input.notes);
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.reject",
      module: "warehouse",
      recordId: input.transactionId,
      oldValue: {
        approvalStatus: detail.approvalStatus,
      },
      newValue: result,
    });

    await this.notifications.direct(
      [detail.employeeId],
      "Permintaan Gudang Ditolak",
      `Permintaan ${detail.itemName} pada request ${input.transactionId} ditolak.`,
      { logId: input.transactionId, approvalStatus: "REJECTED", module: "warehouse" },
    );

    return result;
  }

  async ready(
    session: WebSession,
    input: WarehouseReadyRequest,
  ): Promise<WarehouseMutationResult> {
    const detail = await this.repository.findTransactionById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      transactionId: input.transactionId,
    });
    if (!detail) {
      throw new Error("WAREHOUSE_TRANSACTION_NOT_FOUND");
    }

    if (detail.approvalStatus !== "APPROVED" || detail.itemStatus !== "OPEN") {
      throw new Error("WAREHOUSE_INVALID_READY_STATE");
    }

    const result = await this.repository.markReady(input.transactionId, input.notes);
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.ready",
      module: "warehouse",
      recordId: input.transactionId,
      oldValue: {
        itemStatus: detail.itemStatus,
        approvalStatus: detail.approvalStatus,
      },
      newValue: result,
    });

    await this.notifications.direct(
      [detail.employeeId],
      "Barang Siap Diambil",
      `Barang ${detail.itemName} pada request ${input.transactionId} sudah siap diambil di gudang.`,
      { logId: input.transactionId, itemStatus: "READY", module: "warehouse" },
    );

    return result;
  }

  async issue(
    session: WebSession,
    input: WarehouseIssueRequest,
  ): Promise<WarehouseMutationResult> {
    const detail = await this.repository.findTransactionById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      transactionId: input.transactionId,
    });
    if (!detail) {
      throw new Error("WAREHOUSE_TRANSACTION_NOT_FOUND");
    }

    if (detail.approvalStatus !== "APPROVED") {
      throw new Error("WAREHOUSE_NOT_APPROVED");
    }

    if (detail.itemStatus !== "READY") {
      throw new Error("WAREHOUSE_INVALID_ISSUE_STATE");
    }

    const result = await this.repository.issue(input.transactionId, {
      ...input,
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
    });
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.issue",
      module: "warehouse",
      recordId: input.transactionId,
      oldValue: {
        itemStatus: detail.itemStatus,
      },
      newValue: result,
    });

    await this.notifications.direct(
      [detail.employeeId],
      "Barang Sudah Diambil",
      `Barang ${detail.itemName} pada request ${input.transactionId} sudah tercatat keluar dari gudang.`,
      { logId: input.transactionId, itemStatus: "RELEASED", module: "warehouse" },
    );

    return result;
  }

  async returnItem(
    session: WebSession,
    input: WarehouseReturnRequest,
  ): Promise<WarehouseMutationResult> {
    const detail = await this.repository.findTransactionById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      transactionId: input.transactionId,
    });
    if (!detail) {
      throw new Error("WAREHOUSE_TRANSACTION_NOT_FOUND");
    }

    if (detail.itemStatus !== "RELEASED") {
      throw new Error("WAREHOUSE_INVALID_RETURN_STATE");
    }

    const result = await this.repository.markReturned(input.transactionId, {
      notes: input.notes,
      actualReturnDate: input.actualReturnDate,
      qtyReturned: input.qtyReturned,
      itemCondition: input.itemCondition,
    });
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.return",
      module: "warehouse",
      recordId: input.transactionId,
      oldValue: {
        itemStatus: detail.itemStatus,
        transactionType: detail.transactionType,
      },
      newValue: result,
    });

    await this.notifications.direct(
      [detail.employeeId],
      "Barang Dikembalikan",
      `Barang ${detail.itemName} pada request ${input.transactionId} sudah dikonfirmasi kembali ke gudang.`,
      { logId: input.transactionId, itemStatus: "RETURNED", module: "warehouse" },
    );

    return result;
  }

  async storeItem(
    session: WebSession,
    input: WarehouseStoreRequest,
  ): Promise<WarehouseMutationResult> {
    const detail = await this.repository.findTransactionById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      transactionId: input.transactionId,
    });
    if (!detail) {
      throw new Error("WAREHOUSE_TRANSACTION_NOT_FOUND");
    }

    if (detail.itemStatus !== "RETURNED") {
      throw new Error("WAREHOUSE_INVALID_STORE_STATE");
    }

    const result = await this.repository.markStored(input.transactionId, {
      notes: input.notes,
      storageLocationId: input.storageLocationId,
      locationDetail: input.locationDetail,
    });
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.store",
      module: "warehouse",
      recordId: input.transactionId,
      oldValue: {
        itemStatus: detail.itemStatus,
        storageLocationId: detail.storageLocationId,
      },
      newValue: result,
    });

    await this.notifications.direct(
      [detail.employeeId],
      "Barang Disimpan",
      `Barang ${detail.itemName} pada request ${input.transactionId} sudah disimpan kembali di gudang.`,
      { logId: input.transactionId, itemStatus: "STORED", module: "warehouse" },
    );

    return result;
  }

  async createStockCardUploadTicket(
    session: WebSession,
    input: { stockCardId: string; filename: string; contentType: string; contentLength: number },
  ) {
    const stockCard = await this.repository.findStockCardById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      stockCardId: input.stockCardId,
    });
    if (!stockCard) {
      throw new Error("WAREHOUSE_STOCK_CARD_SCOPE_DENIED");
    }

    const contentType = normalizeAllowedImageContentType(input.contentType);
    const extension = extensionForImageContentType(contentType);
    const nonce = createUploadNonce();
    const safeStockCardId = sanitizePath(input.stockCardId);
    const objectKey = [
      "warehouse",
      "stock-card",
      safeStockCardId,
      `${nonce}.${extension}`,
    ].join("/");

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

  async updateStockCardPhotos(
    session: WebSession,
    input: { stockCardId: string; photoUrls: string[] },
  ) {
    const stockCard = await this.repository.findStockCardById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      stockCardId: input.stockCardId,
    });
    if (!stockCard) {
      throw new Error("WAREHOUSE_STOCK_CARD_SCOPE_DENIED");
    }

    const result = await this.repository.updateStockCardPhotos(
      input.stockCardId,
      input.photoUrls,
    );
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.stock-card.photos",
      module: "warehouse",
      recordId: input.stockCardId,
      newValue: result,
    });
    return result;
  }

  async createStorageLocation(
    session: WebSession,
    input: CreateWarehouseStorageLocation,
  ) {
    const result = await this.repository.createStorageLocation(input);
    warehouseTransactionReferenceCache.clear();
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.location.create",
      module: "warehouse",
      recordId: String(result.storageLocationId),
      newValue: result,
    });
    return result;
  }

  async updateStorageLocation(
    session: WebSession,
    input: UpdateWarehouseStorageLocation,
  ) {
    const result = await this.repository.updateStorageLocation(input);
    warehouseTransactionReferenceCache.clear();
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.location.update",
      module: "warehouse",
      recordId: String(input.storageLocationId),
      newValue: result,
    });
    return result;
  }

  async deleteStorageLocation(
    session: WebSession,
    storageLocationId: number,
  ) {
    const result = await this.repository.deactivateStorageLocation(storageLocationId);
    warehouseTransactionReferenceCache.clear();
    await this.auditService.log({
      actorId: session.user.employeeId,
      actorName: session.user.fullName,
      action: "warehouse.location.delete",
      module: "warehouse",
      recordId: String(storageLocationId),
      newValue: result,
    });
    return result;
  }
}
