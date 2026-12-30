import {
  saveWarehouseMasterSchema,
  createWarehouseStockCardSchema,
  createWarehouseStorageLocationSchema,
  createWarehouseStockAdjustmentSchema,
  createWarehouseStockOpnameSchema,
  createWarehouseItemSchema,
  createWarehouseRequestSchema,
  updateWarehouseItemSchema,
  warehouseItemLifecycleSchema,
  updateWarehouseStockCardSchema,
  updateWarehouseStorageLocationSchema,
  warehouseApproveRequestSchema,
  warehouseIssueRequestSchema,
  warehouseReadyRequestSchema,
  warehouseRejectRequestSchema,
  warehouseReturnRequestSchema,
  warehouseStockCardPhotoUpdateSchema,
  warehouseStoreRequestSchema,
} from "@smsystem/contracts/warehouse";
import { permissionCodes } from "@smsystem/permissions";
import { parseJsonBody } from "@/http/request";
import { errorResponse, withCors } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import { requirePermission } from "@/middleware/permission.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import type { WarehouseService } from "@/services/warehouse/warehouse.service";
import type { WebSession } from "@/services/auth/session.service";
import {
  sanitizeWarehouseGenericGridQuery,
  sanitizeWarehouseTransactionsQuery,
} from "@/services/warehouse/query";
import { applyDefaultDivisionIdFilter } from "@/services/grid/division-default";
import { parseUploadContentLength } from "@/security/upload-ticket";
import { InventoryItemLifecycleService, ItemLifecycleError } from "@/services/inventory/inventory-item-lifecycle.service";

function withShortSharedCache(response: Response): Response {
  response.headers.set("Cache-Control", "s-maxage=60, stale-while-revalidate=300");
  return response;
}

async function requireWarehouseSession(
  request: Request,
  authService: AuthService,
  permission: string,
) {
  const sessionResult = await requireSession(request, authService);
  if ("response" in sessionResult) {
    return sessionResult;
  }

  const permissionResult = requirePermission(
    request,
    sessionResult.session,
    permission,
  );
  if ("response" in permissionResult) {
    return permissionResult;
  }

  return {
    session: sessionResult.session,
  };
}

function mapWarehouseError(request: Request, error: unknown): Response {
  if (error instanceof Error) {
    if(error.message==="FORBIDDEN")return errorResponse(request,"Anda tidak memiliki akses untuk mengubah gudang.",403,"FORBIDDEN");
    if(error instanceof ItemLifecycleError){
      const messages:Record<string,string>={ITEM_NOT_FOUND:"Barang tidak ditemukan.",ITEM_CANONICAL_NOT_FOUND:"Barang tujuan tidak ditemukan.",ITEM_DOCUMENT_CHANGED:"Data barang sudah berubah. Muat ulang lalu coba kembali.",ITEM_NOT_PROVISIONAL:"Hanya barang sementara yang aktif dapat diverifikasi atau diarahkan.",ITEM_UOM_REQUIRED:"Isi satuan barang sebelum verifikasi.",ITEM_CANONICAL_NOT_VERIFIED:"Pilih barang tujuan yang aktif dan sudah diverifikasi.",ITEM_REDIRECT_CYCLE:"Barang tidak dapat diarahkan ke dirinya sendiri.",ITEM_REDIRECT_HAS_DEPENDENTS:"Barang ini sudah menjadi tujuan SKU lain. Verifikasi kembali identitasnya sebelum digunakan.",ITEM_REDIRECT_INCOMPATIBLE:"Kategori, satuan, dan cara pelacakan kedua barang harus sama.",ITEM_REDIRECT_STOCK_REQUIRES_RECONCILIATION:"Barang masih memiliki stok atau fisik aktif. Selesaikan rekonsiliasi sebelum mengarahkan SKU.",ITEM_REDIRECT_OUTSTANDING_DEMAND:"Masih ada permintaan, reservasi, pinjaman, atau pesanan berjalan. Selesaikan terlebih dahulu.",ITEM_LIFECYCLE_FORBIDDEN:"Anda tidak memiliki akses untuk memverifikasi barang."};
      return errorResponse(request,messages[error.message]??"Perubahan identitas barang belum dapat diproses.",error.status,error.message);
    }
    if(["WAREHOUSE_ITEM_CHANGED","WAREHOUSE_ITEM_IDENTITY_IN_USE","WAREHOUSE_ITEM_REDIRECTED"].includes(error.message))return errorResponse(request,error.message==="WAREHOUSE_ITEM_CHANGED"?"Data barang sudah berubah. Muat ulang lalu coba kembali.":error.message==="WAREHOUSE_ITEM_REDIRECTED"?"Barang sudah diarahkan ke SKU lain. Gunakan barang tujuan.":"Kategori, satuan, atau cara pelacakan tidak dapat diubah setelah barang digunakan.",409,error.message);
    if(error.message==="INVENTORY_UOM_NOT_CONFIGURED")return errorResponse(request,"Satuan barang belum terdaftar atau tidak aktif. Pilih satuan aktif pada Katalog Gudang sebelum menyimpan atau memverifikasi barang.",409,error.message);
    if (error.message.startsWith("INVENTORY_")) {
      return errorResponse(request,"Aksi ini memerlukan detail dan workflow Inventory. Buka workspace Warehouse untuk melanjutkan.",409,error.message);
    }
    if (error.message === "WAREHOUSE_TRANSACTION_NOT_FOUND") {
      return errorResponse(
        request,
        "Transaksi warehouse tidak ditemukan.",
        404,
        "WAREHOUSE_TRANSACTION_NOT_FOUND",
      );
    }

    if (error.message === "INVALID_UPLOAD_CONTENT_TYPE") {
      return errorResponse(
        request,
        "Tipe file upload tidak diizinkan.",
        400,
        "INVALID_UPLOAD_CONTENT_TYPE",
      );
    }

    if (
      error.message === "UPLOAD_SIZE_REQUIRED" ||
      error.message === "INVALID_UPLOAD_SIZE"
    ) {
      return errorResponse(
        request,
        "Ukuran file upload tidak valid.",
        400,
        error.message,
      );
    }

    if (error.message === "UPLOAD_TOO_LARGE") {
      return errorResponse(
        request,
        "Ukuran file maksimal 10MB.",
        413,
        "UPLOAD_TOO_LARGE",
      );
    }

    if (error.message === "MISSING_DIVISION") {
      return errorResponse(
        request,
        "Divisi user aktif belum tersedia untuk transaksi warehouse.",
        400,
        "MISSING_DIVISION",
      );
    }

    if (error.message === "WAREHOUSE_SCOPE_DENIED") {
      return errorResponse(
        request,
        "Unit di luar scope warehouse user aktif.",
        403,
        "WAREHOUSE_SCOPE_DENIED",
      );
    }

    if (error.message === "WAREHOUSE_STOCK_CARD_SCOPE_DENIED") {
      return errorResponse(
        request,
        "Stock card di luar scope warehouse user aktif.",
        403,
        "WAREHOUSE_STOCK_CARD_SCOPE_DENIED",
      );
    }

    if (error.message === "WAREHOUSE_DIVISION_SCOPE_DENIED") {
      return errorResponse(
        request,
        "Divisi yang dipilih di luar scope user aktif.",
        403,
        "WAREHOUSE_DIVISION_SCOPE_DENIED",
      );
    }

    if (error.message === "WAREHOUSE_REQUESTER_NOT_FOUND") {
      return errorResponse(
        request,
        "Anggota divisi yang dipilih tidak ditemukan.",
        404,
        "WAREHOUSE_REQUESTER_NOT_FOUND",
      );
    }

    if (error.message === "WAREHOUSE_REQUESTER_DIVISION_MISMATCH") {
      return errorResponse(
        request,
        "PIC yang dipilih tidak berada pada divisi yang dipilih.",
        400,
        "WAREHOUSE_REQUESTER_DIVISION_MISMATCH",
      );
    }

    if (error.message === "WAREHOUSE_JOB_DIVISION_MISMATCH") {
      return errorResponse(
        request,
        "Jobdesc yang dipilih tidak berada pada divisi pengaju.",
        400,
        "WAREHOUSE_JOB_DIVISION_MISMATCH",
      );
    }

    if (error.message === "WAREHOUSE_STOCK_CARD_REQUIRED") {
      return errorResponse(
        request,
        "Pilih barang dari kartu stok sebelum mengirim pengajuan.",
        400,
        "WAREHOUSE_STOCK_CARD_REQUIRED",
      );
    }

    if (error.message === "WAREHOUSE_JOB_REQUIRED") {
      return errorResponse(
        request,
        "Pilih pekerjaan aktif sebelum mengirim pengajuan gudang.",
        400,
        "WAREHOUSE_JOB_REQUIRED",
      );
    }

    if (error.message === "WAREHOUSE_STOCK_CARD_SCOPE_DENIED") {
      return errorResponse(
        request,
        "Barang tidak sesuai dengan kartu stok unit pada pekerjaan yang dipilih.",
        403,
        "WAREHOUSE_STOCK_CARD_SCOPE_DENIED",
      );
    }

    if (error.message === "WAREHOUSE_TRANSFER_SOURCE_NOT_FOUND") {
      return errorResponse(
        request,
        "Part donor tidak ditemukan atau di luar scope unit yang bisa diakses.",
        404,
        "WAREHOUSE_TRANSFER_SOURCE_NOT_FOUND",
      );
    }

    if (error.message === "WAREHOUSE_TRANSFER_CATEGORY_INVALID") {
      return errorResponse(
        request,
        "Transfer donor hanya bisa dipakai untuk spare part.",
        400,
        "WAREHOUSE_TRANSFER_CATEGORY_INVALID",
      );
    }

    if (error.message === "WAREHOUSE_STOCK_CARD_NOT_FOUND") {
      return errorResponse(
        request,
        "Kartu stok tidak ditemukan.",
        404,
        "WAREHOUSE_STOCK_CARD_NOT_FOUND",
      );
    }

    if (error.message === "WAREHOUSE_ITEM_NOT_FOUND") {
      return errorResponse(
        request,
        "Master barang tidak ditemukan.",
        404,
        "WAREHOUSE_ITEM_NOT_FOUND",
      );
    }

    if (error.message === "UNIT_NOT_FOUND") {
      return errorResponse(
        request,
        "Unit tidak ditemukan.",
        404,
        "UNIT_NOT_FOUND",
      );
    }

    if (error.message === "WAREHOUSE_MASTER_PANEL_NOT_FOUND") {
      return errorResponse(
        request,
        "Panel/part tidak ditemukan pada unit yang dipilih.",
        404,
        "WAREHOUSE_MASTER_PANEL_NOT_FOUND",
      );
    }

    if (error.message === "WAREHOUSE_STOCK_CARD_IN_USE") {
      return errorResponse(
        request,
        "Kartu stok sudah dipakai transaksi atau opname, tidak bisa dihapus.",
        409,
        "WAREHOUSE_STOCK_CARD_IN_USE",
      );
    }

    if (error.message === "WAREHOUSE_LOCATION_NOT_FOUND") {
      return errorResponse(
        request,
        "Lokasi gudang tidak ditemukan.",
        404,
        "WAREHOUSE_LOCATION_NOT_FOUND",
      );
    }
    if(error.message==="WAREHOUSE_MASTER_NOT_ACTIVE")return errorResponse(request,"Pilih gudang yang aktif. Muat ulang daftar gudang lalu coba kembali.",409,"WAREHOUSE_MASTER_NOT_ACTIVE");
    if(error.message==="WAREHOUSE_LOCATION_STOCK_PRESENT")return errorResponse(request,"Gudang lokasi belum dapat diganti karena masih berisi stok atau barang fisik. Pindahkan barang melalui transaksi gudang terlebih dahulu.",409,"WAREHOUSE_LOCATION_STOCK_PRESENT");
    const masterMessages:Record<string,string>={WAREHOUSE_ITEM_CODE_EXISTS:"Kode barang sudah dipakai. Cari barang yang sudah ada atau gunakan kode lain.",WAREHOUSE_MASTER_NOT_FOUND:"Gudang tidak ditemukan. Muat ulang daftar gudang.",WAREHOUSE_MASTER_CHANGED:"Data gudang sudah berubah. Muat ulang sebelum menyimpan kembali.",WAREHOUSE_MASTER_CODE_EXISTS:"Kode gudang sudah dipakai. Gunakan kode lain.",WAREHOUSE_MASTER_OCCUPIED:"Gudang masih berisi stok atau barang fisik. Pindahkan barang melalui transaksi gudang sebelum mengganti jenis atau menonaktifkannya.",WAREHOUSE_MASTER_ACTIVE_LOCATIONS:"Masih ada lokasi aktif pada gudang ini. Nonaktifkan lokasi yang sudah kosong terlebih dahulu.",WAREHOUSE_LOCATION_CHANGED:"Lokasi sudah berubah. Muat ulang sebelum menyimpan kembali.",OPERATION_CONFLICT:"Identitas transaksi sudah dipakai untuk perubahan lain. Muat ulang formulir."};
    if(masterMessages[error.message])return errorResponse(request,masterMessages[error.message],error.message==="WAREHOUSE_MASTER_NOT_FOUND"?404:409,error.message);
    if(error.message==="WAREHOUSE_MASTER_UNAVAILABLE")return errorResponse(request,"Layanan master gudang belum tersedia. Coba kembali beberapa saat lagi.",503,error.message);

    if (
      error.message === "WAREHOUSE_INVALID_APPROVAL_STATE" ||
      error.message === "WAREHOUSE_INVALID_READY_STATE" ||
      error.message === "WAREHOUSE_NOT_APPROVED" ||
      error.message === "WAREHOUSE_INVALID_ISSUE_STATE" ||
      error.message === "WAREHOUSE_INVALID_RETURN_STATE" ||
      error.message === "WAREHOUSE_INVALID_STORE_STATE"
    ) {
      return errorResponse(
        request,
        "State transaksi warehouse tidak valid untuk aksi ini.",
        409,
        error.message,
      );
    }
  }

  return errorResponse(
    request,
    "Terjadi kesalahan internal pada modul warehouse.",
    500,
    "WAREHOUSE_FAILED",
  );
}

export async function handleWarehouseTransactionsRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseView,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const query = applyDefaultDivisionIdFilter(
      sessionResult.session,
      sanitizeWarehouseTransactionsQuery(new URL(request.url).searchParams),
    );
    const result = await warehouseService.listTransactions(sessionResult.session, query);
    return withCors(
      request,
      Response.json({
        success: true,
        message: "Warehouse transactions ready",
        data: result.data,
        meta: result.meta,
        references: result.references,
        query: result.query,
        summary: result.summary,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export async function handleWarehousePendingApprovalRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseApprove,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const rows = await warehouseService.listPendingApproval(sessionResult.session);
    return withCors(
      request,
      Response.json({
        success: true,
        message: "Warehouse pending approvals ready",
        data: rows,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export async function handleWarehouseDashboardRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseView,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const result = await warehouseService.getDashboard(sessionResult.session);
    return withCors(
      request,
      Response.json({
        success: true,
        message: "Warehouse dashboard ready",
        data: result,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export async function handleWarehouseRequestReferencesRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseRequest,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  const url = new URL(request.url);
  const date = url.searchParams.get("date")?.trim() ?? "";
  const isOvertime = url.searchParams.get("isOvertime") === "1";
  const coreId = url.searchParams.get("coreId")?.trim() ?? "";
  const search = url.searchParams.get("search")?.trim() ?? "";
  const transactionType = url.searchParams.get("transactionType")?.trim() ?? "PENGAMBILAN";
  const divisionIdRaw = url.searchParams.get("divisionId")?.trim() ?? "";
  const divisionId =
    /^\d+$/u.test(divisionIdRaw) && Number(divisionIdRaw) > 0
      ? Number(divisionIdRaw)
      : null;
  const resolvedDate =
    /^\d{4}-\d{2}-\d{2}$/u.test(date) ? date : new Date().toISOString().slice(0, 10);

  try {
    const [jobs, stockCards, employees] = await Promise.all([
      warehouseService.listRequestJobs(sessionResult.session, {
        date: resolvedDate,
        isOvertime,
        divisionId,
      }),
      coreId
        ? transactionType === "TRANSFER_PART"
          ? warehouseService.listTransferStockCards(sessionResult.session, {
              coreId,
              search,
            })
          : warehouseService.listRequestStockCards(sessionResult.session, {
              coreId,
              search,
            })
        : Promise.resolve([]),
      warehouseService.listRequestEmployees(sessionResult.session, {
        divisionId,
      }),
    ]);

    return withCors(
      request,
      withShortSharedCache(
        Response.json({
          success: true,
          message: "Referensi pengajuan warehouse siap",
          data: {
            jobs,
            stockCards,
            employees,
          },
        }),
      ),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

async function handleWarehouseGridRoute(
  request: Request,
  authService: AuthService,
  permission: string,
  fallbackSortBy: string,
  loader: (
    session: WebSession,
    query: ReturnType<typeof sanitizeWarehouseGenericGridQuery>,
  ) => Promise<{
    data: unknown[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    query: ReturnType<typeof sanitizeWarehouseGenericGridQuery>;
    references?: unknown;
  }>,
  cacheResponse = false,
  defaultToday = false,
) {
  const sessionResult = await requireWarehouseSession(request, authService, permission);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const searchParams = new URL(request.url).searchParams;
    if (defaultToday && !searchParams.has("dateFrom")) {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
      searchParams.set("dateFrom", today);
      searchParams.set("dateTo", today);
    }
    const query = applyDefaultDivisionIdFilter(
      sessionResult.session,
      sanitizeWarehouseGenericGridQuery(
        searchParams,
        fallbackSortBy,
      ),
    );
    const result = await loader(sessionResult.session, query);
    const response = Response.json({
      success: true,
      message: "Warehouse grid ready",
      data: result.data,
      meta: result.meta,
      query: result.query,
      ...(result.references?{references:result.references}:{}),
    });
    return withCors(
      request,
      cacheResponse ? withShortSharedCache(response) : response,
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export function handleWarehouseStockCardRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseGridRoute(
    request,
    authService,
    permissionCodes.warehouseStockCardView,
    "dateIn",
    warehouseService.listStockCard.bind(warehouseService),
  );
}

export async function handleWarehouseStockCardReferencesRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseStockCardView,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const url = new URL(request.url);
    const unitId = url.searchParams.get("unitId")?.trim() || null;
    const search = url.searchParams.get("search")?.trim() ?? "";
    const result = await warehouseService.listStockCardReferences(
      sessionResult.session,
      { unitId, search },
    );
    return withCors(
      request,
      withShortSharedCache(
        Response.json({
          success: true,
          message: "Referensi stock card siap",
          data: result,
        }),
      ),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export function handleWarehouseItemsRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseGridRoute(
    request,
    authService,
    permissionCodes.warehouseView,
    "itemName",
    warehouseService.listItems.bind(warehouseService),
  );
}

export function handleWarehouseItemCreateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseStockCardManage,
    createWarehouseItemSchema,
    warehouseService.createItem.bind(warehouseService),
    "Master barang berhasil ditambahkan.",
  );
}

export function handleWarehouseItemUpdateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
  lifecycle: Pick<InventoryItemLifecycleService,"execute">={execute:(input,actor)=>new InventoryItemLifecycleService().execute(input,actor)},
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseStockCardManage,
    updateWarehouseItemSchema.or(warehouseItemLifecycleSchema),
    (session,input)=>"action" in input?lifecycle.execute(input,session.user):warehouseService.updateItem(session,input),
    "Master barang berhasil diperbarui.",
  );
}

export async function handleWarehouseItemDeleteRoute(
  request: Request,
  itemId: string,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseStockCardManage,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const result = await warehouseService.deleteItem(sessionResult.session, itemId);
    return withCors(
      request,
      Response.json({
        success: true,
        message: "Master barang berhasil dinonaktifkan.",
        data: result,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export function handleWarehouseMaterialUsageRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseGridRoute(
    request,
    authService,
    permissionCodes.warehouseView,
    "usageDate",
    warehouseService.listMaterialUsage.bind(warehouseService),
    false,
    true,
  );
}

export function handleWarehouseStorageLocationsRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseGridRoute(
    request,
    authService,
    permissionCodes.warehouseView,
    "label",
    warehouseService.listStorageLocations.bind(warehouseService),
    true,
  );
}

export function handleWarehouseMastersRoute(request:Request,authService:AuthService,warehouseService:WarehouseService){
  return handleWarehouseGridRoute(request,authService,permissionCodes.warehouseView,"warehouseName",warehouseService.listWarehouses.bind(warehouseService));
}

export function handleWarehouseMasterSaveRoute(request:Request,authService:AuthService,warehouseService:WarehouseService){
  return handleWarehouseMutationRoute(request,authService,permissionCodes.warehouseLocationManage,saveWarehouseMasterSchema,warehouseService.saveWarehouse.bind(warehouseService),"Data gudang berhasil disimpan.");
}

async function handleWarehouseGridWithReferencesRoute(
  request: Request,
  authService: AuthService,
  permission: string,
  fallbackSortBy: string,
  loader: (
    session: WebSession,
    query: ReturnType<typeof sanitizeWarehouseGenericGridQuery>,
  ) => Promise<{
    data: unknown[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    query: ReturnType<typeof sanitizeWarehouseGenericGridQuery>;
    references: unknown;
  }>,
) {
  const sessionResult = await requireWarehouseSession(request, authService, permission);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const query = applyDefaultDivisionIdFilter(
      sessionResult.session,
      sanitizeWarehouseGenericGridQuery(
        new URL(request.url).searchParams,
        fallbackSortBy,
      ),
    );
    const result = await loader(sessionResult.session, query);
    return withCors(
      request,
      Response.json({
        success: true,
        message: "Warehouse grid ready",
        data: result.data,
        meta: result.meta,
        query: result.query,
        references: result.references,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export function handleWarehouseStockOpnameRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseGridWithReferencesRoute(
    request,
    authService,
    permissionCodes.warehouseStockOpnameView,
    "countedAt",
    warehouseService.listStockOpnames.bind(warehouseService),
  );
}

export function handleWarehouseStockAdjustmentRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseGridWithReferencesRoute(
    request,
    authService,
    permissionCodes.warehouseStockAdjustmentView,
    "createdAt",
    warehouseService.listStockAdjustments.bind(warehouseService),
  );
}

async function handleWarehouseMutationRoute<T>(
  request: Request,
  authService: AuthService,
  permission: string,
  schema: Parameters<typeof parseJsonBody<T>>[1],
  runner: (session: WebSession, data: T) => Promise<unknown>,
  message: string,
) {
  const sessionResult = await requireWarehouseSession(request, authService, permission);
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  const bodyResult = await parseJsonBody(request, schema);
  if (!bodyResult.success) {
    return withCors(request, bodyResult.response);
  }

  try {
    const result = await runner(sessionResult.session, bodyResult.data);
    return withCors(
      request,
      Response.json({
        success: true,
        message,
        data: result,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export function handleWarehouseRequestCreateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseRequest,
    createWarehouseRequestSchema,
    warehouseService.createRequest.bind(warehouseService),
    "Warehouse request berhasil dibuat.",
  );
}

export function handleWarehouseApproveRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseApprove,
    warehouseApproveRequestSchema,
    warehouseService.approve.bind(warehouseService),
    "Approval warehouse berhasil diproses.",
  );
}

export function handleWarehouseRejectRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseApprove,
    warehouseRejectRequestSchema,
    warehouseService.reject.bind(warehouseService),
    "Request warehouse berhasil ditolak.",
  );
}

export function handleWarehouseReadyRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseReady,
    warehouseReadyRequestSchema,
    warehouseService.ready.bind(warehouseService),
    "Barang warehouse berhasil ditandai siap.",
  );
}

export function handleWarehouseIssueRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseIssue,
    warehouseIssueRequestSchema,
    warehouseService.issue.bind(warehouseService),
    "Barang warehouse berhasil ditandai keluar.",
  );
}

export function handleWarehouseReturnRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseReturn,
    warehouseReturnRequestSchema,
    warehouseService.returnItem.bind(warehouseService),
    "Barang warehouse berhasil dikembalikan.",
  );
}

export function handleWarehouseStoreRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseReturn,
    warehouseStoreRequestSchema,
    warehouseService.storeItem.bind(warehouseService),
    "Barang warehouse berhasil ditandai tersimpan kembali.",
  );
}

export async function handleWarehouseStockCardUploadTicketRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseStockCardManage,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const url = new URL(request.url);
    const stockCardId = url.searchParams.get("stockCardId")?.trim() ?? "";
    const filename = url.searchParams.get("filename")?.trim() ?? "";
    const contentType = url.searchParams.get("contentType")?.trim() ?? "image/jpeg";

    if (!stockCardId || !filename) {
      return errorResponse(
        request,
        "stockCardId dan filename wajib diisi.",
        400,
        "MISSING_UPLOAD_TICKET_PARAM",
      );
    }

    const contentLength = parseUploadContentLength(
      url.searchParams.get("size") ?? url.searchParams.get("contentLength"),
    );

    const ticket = await warehouseService.createStockCardUploadTicket(
      sessionResult.session,
      {
        stockCardId,
        filename,
        contentType,
        contentLength,
      },
    );

    return withCors(
      request,
      Response.json({
        success: true,
        message: "Warehouse upload ticket ready",
        data: ticket,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export function handleWarehouseStockCardPhotosRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseStockCardManage,
    warehouseStockCardPhotoUpdateSchema,
    warehouseService.updateStockCardPhotos.bind(warehouseService),
    "Foto stock card berhasil diperbarui.",
  );
}

export function handleWarehouseStockCardCreateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseStockCardManage,
    createWarehouseStockCardSchema,
    warehouseService.createStockCard.bind(warehouseService),
    "Stock card berhasil ditambahkan.",
  );
}

export function handleWarehouseStockCardUpdateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseStockCardManage,
    updateWarehouseStockCardSchema,
    warehouseService.updateStockCard.bind(warehouseService),
    "Stock card berhasil diperbarui.",
  );
}

export async function handleWarehouseStockCardDeleteRoute(
  request: Request,
  stockCardId: string,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseStockCardManage,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const result = await warehouseService.deleteStockCard(
      sessionResult.session,
      stockCardId,
    );
    return withCors(
      request,
      Response.json({
        success: true,
        message: "Stock card berhasil dihapus.",
        data: result,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export function handleWarehouseStorageLocationCreateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseLocationManage,
    createWarehouseStorageLocationSchema,
    warehouseService.createStorageLocation.bind(warehouseService),
    "Lokasi gudang berhasil ditambahkan.",
  );
}

export function handleWarehouseStorageLocationUpdateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseLocationManage,
    updateWarehouseStorageLocationSchema,
    warehouseService.updateStorageLocation.bind(warehouseService),
    "Lokasi gudang berhasil diperbarui.",
  );
}

export async function handleWarehouseStorageLocationDeleteRoute(
  request: Request,
  storageLocationId: number,
  authService: AuthService,
  warehouseService: WarehouseService,
): Promise<Response> {
  const sessionResult = await requireWarehouseSession(
    request,
    authService,
    permissionCodes.warehouseLocationManage,
  );
  if ("response" in sessionResult) {
    return sessionResult.response;
  }

  try {
    const result = await warehouseService.deleteStorageLocation(
      sessionResult.session,
      storageLocationId,
    );
    return withCors(
      request,
      Response.json({
        success: true,
        message: "Lokasi gudang berhasil dinonaktifkan.",
        data: result,
      }),
    );
  } catch (error) {
    return mapWarehouseError(request, error);
  }
}

export function handleWarehouseStockOpnameCreateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseStockOpnameCreate,
    createWarehouseStockOpnameSchema,
    warehouseService.createStockOpname.bind(warehouseService),
    "Stock opname berhasil disimpan.",
  );
}

export function handleWarehouseStockAdjustmentCreateRoute(
  request: Request,
  authService: AuthService,
  warehouseService: WarehouseService,
) {
  return handleWarehouseMutationRoute(
    request,
    authService,
    permissionCodes.warehouseStockAdjustmentCreate,
    createWarehouseStockAdjustmentSchema,
    warehouseService.createStockAdjustment.bind(warehouseService),
    "Penyesuaian stok berhasil disimpan.",
  );
}
