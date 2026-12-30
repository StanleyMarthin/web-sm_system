"use client";

import {formatDecimalQuantity} from "@/shared/format/quantity";

import Image from "next/image";
import type {
  CreateWarehouseItem,
  CreateWarehouseRequest,
  CreateWarehouseStorageLocation,
  CreateWarehouseStockCard,
  UpdateWarehouseItem,
  UpdateWarehouseStockCard,
  UpdateWarehouseStorageLocation,
  WarehouseDashboardDivisionUsageRecord,
  WarehouseDashboardLateUserRecord,
  WarehouseDashboardLowStockRecord,
  WarehouseDashboardMaterialOutRecord,
  WarehouseDashboardSummary,
  WarehouseItemRecord,
  WarehouseMaterialUsageRecord,
  WarehouseRequestEmployeeOption,
  WarehouseRequestJobOption,
  WarehouseRequestStockCardOption,
  WarehouseStockAdjustmentRecord,
  WarehouseStockCardPanelReference,
  WarehouseStockCardRecord,
  WarehouseStockCardUnitReference,
  WarehouseStockOpnameRecord,
  WarehouseStorageLocationRecord,
  WarehouseTab,
  WarehouseTransactionQuery,
  WarehouseTransactionRecord,
  WarehouseTransactionsSummary,
} from "@smsystem/contracts/warehouse";
import type { GridQueryState } from "@smsystem/contracts/grid";
import {
  AlertTriangle,
  Boxes,
  CheckCheck,
  ClipboardList,
  Download,
  Image as ImageIcon,
  LoaderCircle,
  MapPinned,
  PackagePlus,
  Pencil,
  RefreshCcw,
  Trash2,
  Upload,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { CompactDateInput, CompactDateRangeInput, SearchableSelect } from "@/shared/ui/compact";
import { WorkspaceDialog } from "@/shared/ui/workspace-dialog";
import { type WarehouseSectionId } from "@/modules/warehouse/config/workspace";
import {
  approveWarehouseRequest,
  createWarehouseStockCard,
  createWarehouseItem,
  createWarehouseRequest,
  createWarehouseStorageLocation,
  deleteWarehouseStockCard,
  deleteWarehouseItem,
  fetchWarehouseRequestReferencesClient,
  fetchWarehouseStockCardReferencesClient,
  fetchWarehouseStorageLocationsClient,
  issueWarehouseRequest,
  readyWarehouseRequest,
  requestWarehouseStockCardUploadTicket,
  returnWarehouseRequest,
  storeWarehouseRequest,
  updateWarehouseStockCard,
  updateWarehouseItem,
  updateWarehouseItemLifecycle,
  updateWarehouseStockCardPhotos,
  updateWarehouseStorageLocation,
  deleteWarehouseStorageLocation,
  rejectWarehouseRequest,
} from "@/shared/api/warehouse/warehouse";
import { WarehouseReturnForm, type ReturnFormValues } from "./forms/warehouse-return-form";
import { WarehouseStoreForm, type StoreFormValues } from "./forms/warehouse-store-form";
import { WarehouseLocationForm, type LocationFormValues } from "./forms/warehouse-location-form";
import { WarehouseRequestForm, type RequestFormValues } from "./forms/warehouse-request-form";
import { WarehouseStockCardForm, type StockCardFormValues } from "./forms/warehouse-stock-card-form";
import { WarehouseItemForm, type WarehouseItemFormValues } from "./forms/warehouse-item-form";
import { WarehouseItemLifecycleDialog } from "./forms/warehouse-item-lifecycle-dialog";
import { WarehouseMasterDialog } from "./warehouse-master-dialog";
import { createCommandIntent } from "@/shared/api/command-intent";
import { SmartDataGrid } from "@/shared/datagrid/smart-data-grid";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import type {
  SmartDataGridColumn,
  SmartDataGridFilterDefinition,
  SmartDataGridRow,
} from "@/shared/datagrid/types";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { useSweetAlert } from "@/shared/ui/sweet-alert";

interface WarehouseShellProps {
  mode: "requester" | "console";
  activeTab: WarehouseTab;
  activeSection: WarehouseSectionId;
  canRequest: boolean;
  canApprove: boolean;
  canReady: boolean;
  canIssue: boolean;
  canReturn: boolean;
  canManageStockCard: boolean;
  canManageLocation: boolean;
  canCreateOpname: boolean;
  canCreateAdjustment: boolean;
  currentUserDivisionId?: string | null;
  currentUserDivisionName?: string | null;
  currentUserFullName?: string | null;
  canChooseRequestDivision?: boolean;
  dashboard?: {
    summary: WarehouseDashboardSummary;
    lateUsers: WarehouseDashboardLateUserRecord[];
    divisionsUsing: WarehouseDashboardDivisionUsageRecord[];
    materialsOut: WarehouseDashboardMaterialOutRecord[];
    lowStockAlerts: WarehouseDashboardLowStockRecord[];
  } | null;
  transactions?: {
    rows: WarehouseTransactionRecord[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    state: WarehouseTransactionQuery;
    references: {
      units: Array<{ value: string; label: string }>;
      divisions: Array<{ value: string; label: string }>;
      itemCategories: Array<{ value: string; label: string }>;
      itemStatuses: Array<{ value: string; label: string }>;
      approvalStatuses: Array<{ value: string; label: string }>;
      transactionTypes: Array<{ value: string; label: string }>;
    };
    summary: WarehouseTransactionsSummary;
    pendingApprovals: WarehouseTransactionRecord[];
  };
  requestReferences?: {
    jobs: WarehouseRequestJobOption[];
    stockCards: WarehouseRequestStockCardOption[];
    employees: WarehouseRequestEmployeeOption[];
  } | null;
  locationOptions?: WarehouseStorageLocationRecord[];
  stockCard?: {
    rows: WarehouseStockCardRecord[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    state: GridQueryState;
  };
  stockCardReferences?: {
    units: WarehouseStockCardUnitReference[];
    panels: WarehouseStockCardPanelReference[];
  };
  items?: {
    rows: WarehouseItemRecord[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    state: GridQueryState;
  };
  usage?: {
    rows: WarehouseMaterialUsageRecord[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    state: WarehouseTransactionQuery;
  };
  locations?: {
    rows: WarehouseStorageLocationRecord[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    state: GridQueryState;
    references?: { warehouses: Array<{ value: string; label: string }> };
  };
  stockOpnames?: {
    rows: WarehouseStockOpnameRecord[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    state: GridQueryState;
  };
  stockAdjustments?: {
    rows: WarehouseStockAdjustmentRecord[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
    state: GridQueryState;
  };
}

interface ReturnModalState {
  transactionId: string;
  itemName: string;
  qtyReturned: string;
}

interface StoreModalState {
  transactionId: string;
  itemName: string;
}

interface LocationModalState {
  isOpen: boolean;
  initialValues: LocationFormValues | null;
}

interface StockCardModalState {
  isOpen: boolean;
  initialValues: StockCardFormValues | null;
}

interface ItemModalState {
  isOpen: boolean;
  initialValues: WarehouseItemFormValues | null;
}

const darkSelectStyle = {
  backgroundColor: "var(--card)",
  color: "var(--card-foreground)",
} as const;





function buildStorageLocationDetail(location: WarehouseStorageLocationRecord): string {
  const segments: string[] = [];

  if (location.zone) {
    segments.push(location.zone);
  }

  if (location.rack) {
    segments.push(`Rak ${location.rack}`);
  }

  if (location.shelf) {
    segments.push(`Shelf ${location.shelf}`);
  }

  return segments.join(" · ");
}

function getTransactionDate(state: WarehouseTransactionQuery) {
  return state.dateFrom ?? new Date().toISOString().slice(0, 10);
}

function addDaysIso(baseDate: string, days: number): string {
  const date = new Date(`${baseDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function isActiveWarehouseTransaction(row: WarehouseTransactionRecord) {
  if (row.approvalStatus.startsWith("PENDING")) {
    return true;
  }

  return (
    row.approvalStatus === "APPROVED" &&
    ["OPEN", "READY", "RELEASED", "RETURNED"].includes(row.itemStatus)
  );
}

function buildGridFilters(
  references: NonNullable<WarehouseShellProps["transactions"]>["references"],
): SmartDataGridFilterDefinition[] {
  return [
    { field: "itemCategory", label: "Kategori", options: references.itemCategories },
    { field: "itemStatus", label: "Status", options: references.itemStatuses },
    { field: "approvalStatus", label: "Persetujuan", options: references.approvalStatuses },
    { field: "divisionId", label: "Divisi", options: references.divisions },
    { field: "transactionType", label: "Jenis", options: references.transactionTypes },
  ];
}

function optionalText(value?: string | null): string | null {
  const nextValue = value?.trim() ?? "";
  return nextValue ? nextValue : null;
}

function buildWarehouseItemPayload(
  data: WarehouseItemFormValues,
): CreateWarehouseItem {
  return {
    itemCode: optionalText(data.itemCode),
    partNumber:optionalText(data.partNumber),trackingPolicy:data.trackingPolicy,qcRequired:data.qcRequired,returnRequired:data.returnRequired,
    brandName:optionalText(data.brandName),specification:optionalText(data.specification),
    itemName: data.itemName.trim(),
    itemCategory: data.itemCategory,
    uom: optionalText(data.uom),
    description: optionalText(data.description),
    isActive: data.isActive,
  };
}

function itemToFormValues(row: WarehouseItemRecord): WarehouseItemFormValues {
  return {
    itemId: row.itemId,
    itemCode: row.itemCode ?? "",
    itemName: row.itemName,
    itemCategory:row.itemCategory,
    partNumber:row.partNumber??"",trackingPolicy:row.trackingPolicy??"QUANTITY",qcRequired:row.qcRequired??false,returnRequired:row.returnRequired??false,documentVersion:row.documentVersion,
    brandName:row.brandName??"",specification:row.specification??"",
    uom: row.uom ?? "",
    description: row.description ?? "",
    isActive: row.isActive,
  };
}

function buildStockCardPayload(
  data: StockCardFormValues,
  photoUrls: string[],
): CreateWarehouseStockCard {
  const partName = optionalText(data.partName);
  const usesPart = data.usePart;
  const rootPanelId = data.parentPanelId ? Number(data.parentPanelId) : null;
  const selectedPartId = data.panelId ? Number(data.panelId) : null;

  return {
    carId: data.carId.trim(),
    unitName: null,
    panelId: selectedPartId ?? (usesPart ? null : rootPanelId),
    parentPanelId: usesPart ? rootPanelId : null,
    panelName: optionalText(data.panelName),
    panelCategory: optionalText(data.panelCategory),
    partCode: optionalText(data.partCode),
    panelSection: data.panelSection.trim(),
    partName: partName ?? data.panelName.trim(),
    conditionType: data.conditionType,
    qty: Number(data.qty),
    uom: data.uom.trim(),
    storageLocationId: data.storageLocationId ? Number(data.storageLocationId) : null,
    locationDetail: optionalText(data.locationDetail),
    dateIn: optionalText(data.dateIn),
    dateOut: optionalText(data.dateOut),
    takenByName: null,
    status: data.status,
    isLabeled: false,
    photoUrls,
  };
}

function getStockCardPanelId(row: WarehouseStockCardRecord): string {
  const panelId = row.partCode?.match(/^MP-(\d+)$/u)?.[1] ?? "";
  return panelId;
}

function stockCardToFormValues(row: WarehouseStockCardRecord): StockCardFormValues {
  return {
    stockCardId: row.stockCardId,
    carId: row.carId ?? "",
    panelId: row.masterPanelId ? String(row.masterPanelId) : getStockCardPanelId(row),
    parentPanelId: row.parentPanelId
      ? String(row.parentPanelId)
      : row.masterPanelId
        ? String(row.masterPanelId)
        : "",
    panelName: row.panelName ?? row.partName,
    panelCategory: row.panelCategory ?? "",
    partCode: row.partCode ?? "",
    panelSection: row.panelSection ?? "",
    usePart: Boolean(row.masterPanelId && row.parentPanelId !== null),
    partName: row.masterPanelId && row.parentPanelId === null ? "" : row.partName,
    conditionType: row.conditionType,
    qty: row.qty,
    uom: row.uom,
    storageLocationId: row.storageLocationId ? String(row.storageLocationId) : "",
    locationDetail: row.locationDetail ?? "",
    dateIn: row.dateIn ?? "",
    dateOut: row.dateOut ?? "",
    takenByName: row.takenByName ?? "",
    status: row.status,
    isLabeled: row.isLabeled,
  };
}

function SummaryBlock({
  label,
  value,
}: {
  label: string;
  value: number | string;
}) {
  return (
    <div className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-2">
      <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/30">{label}</p>
      <p className="mt-1 font-mono text-[13px] font-semibold text-foreground dark:text-foreground">{value}</p>
    </div>
  );
}

function Sheet({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card">
      <div className="flex items-start justify-between gap-3 border-b border-border dark:border-white/[0.05] px-3 py-2">
        <h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/30">{title}</h3>
        {action}
      </div>
      <div className="px-3 py-3">{children}</div>
    </section>
  );
}

function TableList({
  columns,
  rows,
  emptyMessage,
}: {
  columns: string[];
  rows: Array<React.ReactNode[]>;
  emptyMessage: string;
}) {
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground dark:text-foreground/35">{emptyMessage}</p>;
  }

  return <SmsAgGrid<{ id: string; cells: React.ReactNode[] }>
    rowData={rows.map((cells, index) => ({ id: String(index), cells }))}
    columnDefs={columns.map((label, index) => ({ colId: String(index), headerName: label, flex: 1, minWidth: 130,
      cellRenderer: (params: { data?: { cells: React.ReactNode[] } }) => params.data?.cells[index] ?? null, sortable: false, filter: false, autoHeight: true, wrapText: true }))}
    getRowId={params => params.data.id}
    rowHeight={52}
    heightClassName="h-64"
  />;
}

function ModalFrame({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return <WorkspaceDialog title={title} onClose={onClose}>{children}</WorkspaceDialog>;
}

const stockCardStatusOptions = ["IN_STORAGE", "RETRIEVED", "INSTALLED", "LOST"].map((value) => ({
  value,
  label: humanizeCodeLabel(value),
}));

const stockCardColumns: SmartDataGridColumn[] = [
  {
    key: "photoPreview",
    label: "Foto",
    widthClassName: "w-20",
    renderCell: (value, row) => {
      const photoUrls = Array.isArray((row as unknown as { photoUrls?: unknown }).photoUrls)
        ? ((row as unknown as { photoUrls?: string[] }).photoUrls ?? [])
        : [];
      const firstPhoto = photoUrls[0];
      if (!firstPhoto) {
        return (
          <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-dashed border-border dark:border-white/[0.08] bg-white/[0.02] text-muted-foreground dark:text-foreground/25">
            <ImageIcon className="h-4 w-4" />
          </div>
        );
      }

      return (
        <img
          src={firstPhoto}
          alt={String(row.partName ?? "Foto barang")}
          className="h-12 w-12 rounded-lg border border-border dark:border-white/[0.06] object-cover"
        />
      );
    },
  },
  { key: "unitName", label: "Unit" },
  { key: "panelSection", label: "Panel / Part" },
  { key: "partCode", label: "Kode", kind: "mono" },
  { key: "partName", label: "Barang" },
  {
    key: "panelCategory",
    label: "Kategori",
    renderCell: (value, row) => {
      const label = value ? String(value) : row.itemCategory ? humanizeCodeLabel(row.itemCategory) : "-";
      return label === "-"
        ? <span className="text-muted-foreground dark:text-foreground/35">-</span>
        : <span>{label}</span>;
    },
  },
  { key: "qty", label: "Qty", kind: "number", align: "right" },
  { key: "locationLabel", label: "Lokasi", filterKey: "storageLocationId" },
  { key: "status", label: "Status", kind: "status", filterKey: "status", filterOptions: stockCardStatusOptions },
];

const locationColumns: SmartDataGridColumn[] = [
  { key: "label", label: "Lokasi", kind: "mono" },
  { key: "warehouseName", label: "Gudang" },
  { key: "locationType", label: "Tipe", kind: "status", filterKey: "locationType", filterOptions: [
    { value: "GUDANG", label: "Gudang" },
    { value: "WORKSHOP", label: "Workshop" },
    { value: "UNIT", label: "Unit" },
  ] },
  { key: "zone", label: "Zona" },
  { key: "rack", label: "Rak" },
  { key: "shelf", label: "Shelf" },
  { key: "itemCount", label: "Isi", kind: "number", align: "right" },
  { key: "isActive", label: "Aktif", kind: "status", filterKey: "isActive", filterOptions: [
    { value: "1", label: "Aktif" },
    { value: "0", label: "Tidak Aktif" },
  ] },
];

const itemColumns: SmartDataGridColumn[] = [
  {key:"verificationStatus",label:"Identitas",renderCell:(_,row)=><span>{row.verificationStatus==="REDIRECTED"?`Dialihkan ke ${row.canonicalItemName??"SKU terverifikasi"}`:row.verificationStatus==="VERIFIED"?"Terverifikasi":"Sementara"}</span>},
  {key:"partNumber",label:"Part number",kind:"mono"},
  { key: "itemCode", label: "Kode", kind: "mono" },
  { key: "itemName", label: "Barang" },
  { key: "itemCategory", label: "Kategori", kind: "status" },
  { key: "uom", label: "Satuan" },
  { key: "usageCount", label: "Dipakai", kind: "number", align: "right" },
];

const usageColumns: SmartDataGridColumn[] = [
  { key: "usageDate", label: "Tanggal", kind: "mono" },
  { key: "divisionName", label: "Divisi" },
  { key: "itemName", label: "Bahan" },
  { key: "qty", label: "Qty", kind: "number", align: "right",renderCell:(_,row)=>formatDecimalQuantity(String(row.quantityExact??row.qty)) },
  { key: "uom", label: "Satuan" },
];

const opnameColumns: SmartDataGridColumn[] = [
  { key: "opnameNo", label: "No. Opname", kind: "mono" },
  { key: "unitName", label: "Unit" },
  { key: "itemName", label: "Barang" },
  { key: "varianceQty", label: "Selisih", kind: "number", align: "right" },
  { key: "findingStatus", label: "Hasil", kind: "status" },
];

const adjustmentColumns: SmartDataGridColumn[] = [
  { key: "adjustmentNo", label: "No. Penyesuaian", kind: "mono" },
  { key: "unitName", label: "Unit" },
  { key: "itemName", label: "Barang" },
  { key: "adjustmentQty", label: "Selisih", kind: "number", align: "right" },
  { key: "adjustmentReason", label: "Alasan", kind: "status" },
];

export function WarehouseShell({
  activeTab,
  activeSection,
  canRequest,
  canApprove,
  canReady,
  canIssue,
  canReturn,
  canManageStockCard,
  canManageLocation,
  dashboard,
  transactions,
  requestReferences,
  locationOptions,
  stockCard,
  stockCardReferences,
  items,
  usage,
  locations,
  stockOpnames,
  stockAdjustments,
  currentUserDivisionId = null,
  currentUserDivisionName = null,
  currentUserFullName = null,
  canChooseRequestDivision = false,
}: WarehouseShellProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const sweetAlert = useSweetAlert();
  const [isRefreshing, startRefresh] = useTransition();
  const [isRequestDialogOpen, setIsRequestDialogOpen] = useState(false);
  const [requestJobs, setRequestJobs] = useState<WarehouseRequestJobOption[]>(requestReferences?.jobs ?? []);
  const [requestStockCards, setRequestStockCards] = useState<WarehouseRequestStockCardOption[]>([]);
  const [requestEmployees, setRequestEmployees] = useState<WarehouseRequestEmployeeOption[]>(
    requestReferences?.employees ?? [],
  );
  const [isLoadingRequestRefs, setIsLoadingRequestRefs] = useState(false);
  const [isSubmittingRequest, setIsSubmittingRequest] = useState(false);
  const requestIntents = useRef(new Map<string,{operationKey:string;complete:boolean}>());
  const [returnModal, setReturnModal] = useState<ReturnModalState | null>(null);
  const [storeModal, setStoreModal] = useState<StoreModalState | null>(null);
  const [storeLocationOptions, setStoreLocationOptions] = useState<WarehouseStorageLocationRecord[]>([]);
  const [isLoadingStoreLocations, setIsLoadingStoreLocations] = useState(false);
  const [photoTarget, setPhotoTarget] = useState<WarehouseStockCardRecord | null>(null);
  const [photoUrlsDraft, setPhotoUrlsDraft] = useState<string[]>([]);
  const [selectedPhotoUrl, setSelectedPhotoUrl] = useState<string | null>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [stockCardModal, setStockCardModal] = useState<StockCardModalState>({
    isOpen: false,
    initialValues: null,
  });
  const [stockCardPanelOptions, setStockCardPanelOptions] = useState<WarehouseStockCardPanelReference[]>(
    stockCardReferences?.panels ?? [],
  );
  const [isSavingStockCard, setIsSavingStockCard] = useState(false);
  const [itemModal, setItemModal] = useState<ItemModalState>({
    isOpen: false,
    initialValues: null,
  });
  const [isSavingItem, setIsSavingItem] = useState(false);
  const [redirectItem,setRedirectItem]=useState<WarehouseItemRecord|null>(null);
  const itemLifecycleIntent=useRef(createCommandIntent());
  const [locationModal, setLocationModal] = useState<LocationModalState>({ isOpen: false, initialValues: null });
  const [isSavingLocation, setIsSavingLocation] = useState(false);
  const [isWarehouseMasterOpen,setIsWarehouseMasterOpen]=useState(false);

  const isOverview = activeTab === "transactions" && activeSection === "overview";
  const isTransactions = activeTab === "transactions" && activeSection !== "overview";
  const transactionDate =
    transactions ? getTransactionDate(transactions.state) : new Date().toISOString().slice(0, 10);
  const transactionDateEnd = transactions?.state.dateTo ?? transactionDate;
  const usageDate = usage?.state.dateFrom ?? new Date().toISOString().slice(0, 10);
  const usageDateEnd = usage?.state.dateTo ?? usageDate;
  const usageSpan = searchParams.get("span") === "weekly" ? "weekly" : "daily";
  const stockCategoryFilter = useMemo(() => {
    const filters = searchParams.getAll("filter");
    const itemCategoryFilter = filters.find((filter) => filter.startsWith("itemCategory:eq:"));
    return itemCategoryFilter?.split(":").at(-1) ?? "";
  }, [searchParams]);
  const prepareRows = useMemo(
    () =>
      (transactions?.rows ?? []).filter(
        (row) => row.approvalStatus === "APPROVED" && row.itemStatus === "OPEN",
      ),
    [transactions],
  );
  const returnedRows = useMemo(
    () => (transactions?.rows ?? []).filter((row) => row.itemStatus === "RETURNED"),
    [transactions],
  );
  const activeTransactionRows = useMemo(
    () => (transactions?.rows ?? []).filter(isActiveWarehouseTransaction),
    [transactions],
  );
  const defaultStoreLocationOptions = useMemo(
    () => (locationOptions ?? []).filter((row) => row.isActive),
    [locationOptions],
  );
  const effectiveStoreLocationOptions =
    storeLocationOptions.length > 0 ? storeLocationOptions : defaultStoreLocationOptions;
  const requestStockCardOptions = useMemo(
    () =>
      requestStockCards.map((stockCard) => ({
        stockCardId: stockCard.stockCardId,
        partName: stockCard.partName,
        partCode: stockCard.partCode ?? "",
        qty: stockCard.qty,
        uom: stockCard.uom,
        unitName: stockCard.unitName,
      })),
    [requestStockCards],
  );


  useEffect(() => {
    let alive = true;
    queueMicrotask(() => {
      if (!alive) return;
      if (!photoTarget) {
        setPhotoUrlsDraft([]);
        setSelectedPhotoUrl(null);
        return;
      }

      setPhotoUrlsDraft(photoTarget.photoUrls);
      setSelectedPhotoUrl(photoTarget.photoUrls[0] ?? null);
    });

    return () => {
      alive = false;
    };
  }, [photoTarget]);

  useEffect(() => {
    setStockCardPanelOptions(stockCardReferences?.panels ?? []);
  }, [stockCardReferences]);

  async function ensureStoreLocationOptions() {
    if (effectiveStoreLocationOptions.length > 0) {
      return effectiveStoreLocationOptions;
    }

    setIsLoadingStoreLocations(true);
    const result = await fetchWarehouseStorageLocationsClient({
      page: "1",
      limit: "100",
      sortBy: "label",
      sortDirection: "asc",
    });
    setIsLoadingStoreLocations(false);

    if (!result.payload) {
      sweetAlert.notifyError(
        "Lokasi belum terbaca",
        "Daftar lokasi penyimpanan belum berhasil dimuat dari server.",
      );
      return [];
    }

    const nextOptions = result.payload.data.filter((row) => row.isActive);
    setStoreLocationOptions(nextOptions);
    return nextOptions;
  }

  async function loadStockCardPanels(unitId: string) {
    if (!unitId) {
      setStockCardPanelOptions([]);
      return [];
    }

    const response = await fetchWarehouseStockCardReferencesClient({
      unitId,
    });
    if (!response.payload) {
      sweetAlert.notifyError("Referensi panel belum terbaca", "Daftar panel unit belum berhasil dimuat.");
      return [];
    }

    setStockCardPanelOptions(response.payload.data.panels);
    return response.payload.data.panels;
  }

  async function openStoreModal(input: { transactionId: string; itemName: string }) {
    const options = await ensureStoreLocationOptions();
    if (options.length === 0) {
      sweetAlert.notifyError(
        "Lokasi belum tersedia",
        "Belum ada lokasi aktif yang bisa dipakai untuk simpan kembali.",
      );
      return;
    }

    setStoreModal({
      transactionId: input.transactionId,
      itemName: input.itemName,
    });
  }

  function updateSearch(mutator: (params: URLSearchParams) => void) {
    const params = new URLSearchParams(searchParams.toString());
    mutator(params);
    params.delete("page");
    startRefresh(() => {
      router.push(`/warehouse?${params.toString()}`);
    });
  }

  function setTransactionDateRange(start: string, end: string) {
    updateSearch((params) => {
      params.set("section", "stock-movements");
      params.set("tab", "transactions");
      params.set("dateFrom", start);
      params.set("dateTo", end || start);
    });
  }

  function setUsageDateRange(start: string, end: string) {
    updateSearch((params) => {
      params.set("tab", "usage");
      params.set("dateFrom", start);
      params.set("dateTo", end || start);
      params.set("span", start === end ? "daily" : "weekly");
    });
  }

  function setUsageSpan(span: "daily" | "weekly") {
    setUsageDateRange(usageDate, span === "weekly" ? addDaysIso(usageDate, 6) : usageDate);
  }

  function setStockCategory(value: string) {
    updateSearch((params) => {
      params.set("section", "stock-card");
      params.set("tab", "stock-card");
      const nextFilters = params
        .getAll("filter")
        .filter((filter) => !filter.startsWith("itemCategory:eq:"));
      params.delete("filter");
      for (const filter of nextFilters) {
        params.append("filter", filter);
      }
      if (value) {
        params.append("filter", `itemCategory:eq:${value}`);
      }
    });
  }

  async function refreshRequestReferences(input?: {
    divisionId?: string;
    coreId?: string;
    date?: string;
    isOvertime?: boolean;
    transactionType?: "PEMINJAMAN" | "PENGAMBILAN" | "TRANSFER_PART";
  }) {
    const nextDivisionId = input?.divisionId ?? "";
    const nextCoreId = input?.coreId ?? "";
    const nextDate = input?.date ?? transactionDate;
    const nextIsOvertime = input?.isOvertime ?? false;
    const nextTransactionType = input?.transactionType ?? "PEMINJAMAN";

    setIsLoadingRequestRefs(true);
    const response = await fetchWarehouseRequestReferencesClient({
      date: nextDate,
      isOvertime: nextIsOvertime ? "1" : "0",
      divisionId: nextDivisionId || undefined,
      coreId: nextCoreId || undefined,
      transactionType: nextTransactionType,
    });
    if (!response.payload) {
      sweetAlert.notifyError("Referensi belum terbaca", "Pekerjaan gudang untuk tanggal ini belum bisa dimuat.");
      setIsLoadingRequestRefs(false);
      return;
    }
    setRequestJobs(response.payload.data.jobs);
    setRequestEmployees(response.payload.data.employees);
    setRequestStockCards(response.payload.data.stockCards);
    setIsLoadingRequestRefs(false);
  }

  async function handleOpenRequestDialog() {
    setRequestStockCards([]);
    setRequestEmployees(requestReferences?.employees ?? []);
    setIsRequestDialogOpen(true);
    await refreshRequestReferences({
      divisionId: currentUserDivisionId ?? "",
      coreId: "",
      date: transactionDate,
      isOvertime: false,
      transactionType: "PEMINJAMAN",
    });
  }


  async function submitRequest(data: RequestFormValues) {
    if (!data.requesterEmployeeId.trim()) {
      sweetAlert.notifyError("PIC belum dipilih", "Pilih anggota divisi yang mengajukan lebih dulu.");
      return;
    }

    const selectedJob = requestJobs.find((job) => job.coreId === data.coreId);
    if (!selectedJob) {
      sweetAlert.notifyError("Pekerjaan belum dipilih", "Pilih pekerjaan aktif lebih dulu.");
      return;
    }

    const selectedDivision =
      transactions?.references.divisions.find((division) => division.value === data.divisionId) ??
      (data.divisionId && currentUserDivisionId === data.divisionId
        ? {
            value: data.divisionId,
            label: currentUserDivisionName ?? data.divisionId,
          }
        : null);

    if (!selectedDivision) {
      sweetAlert.notifyError("Divisi belum dipilih", "Pilih divisi pengaju lebih dulu.");
      return;
    }

    if (data.items.length === 0) {
      return;
    }

    setIsSubmittingRequest(true);
    let submittedCount = 0;
    let approvalPendingCount=0;

    for (const item of data.items) {
      const payload = {
        carId: selectedJob.carId ?? null,
        coreId: selectedJob.coreId,
        unitName: selectedJob.unitName,
        panelName: selectedJob.panelName,
        jobName: selectedJob.jobName,
        divisionId: Number(selectedDivision.value),
        divisionName: selectedDivision.label,
        requesterEmployeeId: data.requesterEmployeeId.trim(),
        stockCardId: item.stockCardId ?? null,
        itemCategory: data.itemCategory,
        transactionType:
          data.itemCategory === "SPARE_PART"
            ? data.transactionType
            : data.itemCategory === "BAHAN"
              ? "PENGAMBILAN"
              : data.itemCategory === "TOOLS"
                ? "PEMINJAMAN"
                : data.transactionType,
        itemMasterId: item.itemMasterId ?? null,
        itemAliasUsed: item.itemName,
        itemName: item.itemName,
        qty: Number(item.qty),
        uom: item.uom,
        targetSearchDate: selectedJob.taskDate,
        deadlineDate: selectedJob.deadlineDate ?? null,
        notes: [
          data.notes?.trim() || null,
          data.installToUnit ? "[INSTALL_TO_UNIT]" : null,
        ]
          .filter(Boolean)
          .join("\n") || null,
      };
      const fingerprint=JSON.stringify(payload);
      let intent=requestIntents.current.get(fingerprint);
      if(!intent){intent={operationKey:crypto.randomUUID(),complete:false};requestIntents.current.set(fingerprint,intent);}
      if(intent.complete){submittedCount++;continue;}
      const result=await createWarehouseRequest({...payload,operationKey:intent.operationKey,businessEventKey:`wh-request:${intent.operationKey}`});

      if (!result.success) {
        setIsSubmittingRequest(false);
        sweetAlert.notifyError(
          "Pengajuan gagal",
          submittedCount > 0
            ? `${submittedCount} item sudah masuk. Gagal di ${item.itemName}: ${result.message}`
            : result.message,
        );
        return;
      }

      if(result.result?.approvalStartError)approvalPendingCount++;
      intent.complete=true;
      submittedCount += 1;
    }

    requestIntents.current.clear();
    setIsSubmittingRequest(false);
    if(approvalPendingCount)sweetAlert.notifyWarning("Permintaan tersimpan",`${approvalPendingCount} item belum masuk alur persetujuan. Pilih permintaan untuk mencoba lagi atau hubungi admin untuk memeriksa approver.`);
    else sweetAlert.notifySuccess(submittedCount>1?"Pengajuan dikirim":"Permintaan dikirim",`${submittedCount} item berhasil diajukan ke gudang.`);
    setIsRequestDialogOpen(false);
    router.refresh();
  }

  async function handleApprove(transactionId: string) {
    const confirmed = await sweetAlert.confirm({
      title: "Setujui permintaan ini?",
      description: "Permintaan akan lanjut ke tahap berikutnya sesuai alur gudang.",
      confirmLabel: "Setujui",
    });
    if (!confirmed) {
      return;
    }
    const result = await approveWarehouseRequest({ transactionId, notes: null });
    if (!result.success) {
      sweetAlert.notifyError("Approval gagal", result.message);
      return;
    }
    sweetAlert.notifySuccess("Approval diproses");
    router.refresh();
  }

  async function handleReject(transactionId: string) {
    const confirmed = await sweetAlert.confirm({
      title: "Tolak permintaan ini?",
      description: "Permintaan akan berhenti di antrean gudang.",
      tone: "warning",
      confirmLabel: "Tolak",
    });
    if (!confirmed) {
      return;
    }
    const result = await rejectWarehouseRequest({ transactionId, notes: null });
    if (!result.success) {
      sweetAlert.notifyError("Penolakan gagal", result.message);
      return;
    }
    sweetAlert.notifySuccess("Permintaan ditolak");
    router.refresh();
  }

  async function handleReady(transactionId: string) {
    const result = await readyWarehouseRequest({ transactionId, notes: null });
    if (!result.success) {
      sweetAlert.notifyError("Belum bisa ditandai siap", result.message);
      return;
    }
    sweetAlert.notifySuccess("Barang siap diambil");
    router.refresh();
  }

  async function handleIssue(transactionId: string) {
    const result = await issueWarehouseRequest({
      transactionId,
      notes: null,
      actualReleaseDate: transactionDate,
    });
    if (!result.success) {
      sweetAlert.notifyError("Belum bisa ditandai diambil", result.message);
      return;
    }
    sweetAlert.notifySuccess("Barang sudah diambil");
    router.refresh();
  }

  async function submitReturn(data: ReturnFormValues) {
    if (!returnModal) {
      return;
    }

    const result = await returnWarehouseRequest({
      transactionId: returnModal.transactionId,
      notes: data.notes?.trim() || null,
      actualReturnDate: transactionDate,
      qtyReturned: Number(data.qtyReturned),
      itemCondition: data.itemCondition || null,
    });

    if (!result.success) {
      sweetAlert.notifyError("Pengembalian gagal", result.message);
      return;
    }

    sweetAlert.notifySuccess("Barang diterima kembali");
    setReturnModal(null);
    router.refresh();
  }

  async function submitStore(data: StoreFormValues) {
    if (!storeModal) {
      return;
    }

    const result = await storeWarehouseRequest({
      transactionId: storeModal.transactionId,
      storageLocationId: data.storageLocationId ? Number(data.storageLocationId) : null,
      locationDetail: data.locationDetail?.trim() || null,
      notes: data.notes?.trim() || null,
    });

    if (!result.success) {
      sweetAlert.notifyError("Simpan kembali gagal", result.message);
      return;
    }

    sweetAlert.notifySuccess("Barang tersimpan kembali");
    setStoreModal(null);
    router.refresh();
  }

  async function uploadStockPhoto(file: File) {
    if (!photoTarget) {
      return;
    }

    setIsUploadingPhoto(true);
    const ticketResult = await requestWarehouseStockCardUploadTicket({
      stockCardId: photoTarget.stockCardId,
      filename: file.name,
      contentType: file.type || "image/jpeg",
      size: file.size,
    });
    if (!ticketResult.success) {
      setIsUploadingPhoto(false);
      sweetAlert.notifyError("Upload belum siap", ticketResult.message);
      return;
    }

    const uploadResponse = await fetch(ticketResult.result.uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": file.type || "image/jpeg",
      },
      body: file,
    });
    if (!uploadResponse.ok) {
      setIsUploadingPhoto(false);
      sweetAlert.notifyError("Upload gagal", "Foto belum berhasil dikirim ke penyimpanan.");
      return;
    }

    const nextPhotoUrls = [...photoUrlsDraft, ticketResult.result.publicUrl];
    const result = await updateWarehouseStockCardPhotos({
      stockCardId: photoTarget.stockCardId,
      photoUrls: nextPhotoUrls,
    });
    setIsUploadingPhoto(false);

    if (!result.success) {
      sweetAlert.notifyError("Foto belum tersimpan", result.message);
      return;
    }

    setPhotoUrlsDraft(result.result.photoUrls);
    setSelectedPhotoUrl(result.result.photoUrls.at(-1) ?? null);
    sweetAlert.notifySuccess("Foto ditambahkan");
    router.refresh();
  }

  async function deletePhoto(photoUrl: string) {
    if (!photoTarget) {
      return;
    }
    const confirmed = await sweetAlert.confirm({
      title: "Hapus foto ini?",
      description: "Foto akan dilepas dari stock card yang sedang dibuka.",
      confirmLabel: "Hapus",
    });
    if (!confirmed) {
      return;
    }

    const result = await updateWarehouseStockCardPhotos({
      stockCardId: photoTarget.stockCardId,
      photoUrls: photoUrlsDraft.filter((item) => item !== photoUrl),
    });
    if (!result.success) {
      sweetAlert.notifyError("Foto belum terhapus", result.message);
      return;
    }

    setPhotoUrlsDraft(result.result.photoUrls);
    setSelectedPhotoUrl(result.result.photoUrls[0] ?? null);
    sweetAlert.notifySuccess("Foto dihapus");
    router.refresh();
  }

  function openCreateStockCardDialog() {
    setStockCardModal({ isOpen: true, initialValues: null });
  }

  function openEditStockCardDialog(row: WarehouseStockCardRecord) {
    if (row.carId) {
      void loadStockCardPanels(row.carId);
    }
    setStockCardModal({
      isOpen: true,
      initialValues: stockCardToFormValues(row),
    });
  }

  async function submitStockCard(data: StockCardFormValues) {
    const currentRow = stockCard?.rows.find((row) => row.stockCardId === data.stockCardId) ?? null;
    if (data.stockCardId !== null && !currentRow) {
      sweetAlert.notifyError("Stock card belum tersimpan", "Data stock card sudah berubah. Muat ulang lalu coba lagi.");
      return;
    }
    const payload = buildStockCardPayload(data, currentRow?.photoUrls ?? []);
    setIsSavingStockCard(true);
    const result =
      data.stockCardId === null
        ? await createWarehouseStockCard(payload)
        : await updateWarehouseStockCard({
            stockCardId: data.stockCardId,
            ...payload,
          } as UpdateWarehouseStockCard);
    setIsSavingStockCard(false);

    if (!result.success) {
      sweetAlert.notifyError("Stock card belum tersimpan", result.message);
      return;
    }

    setStockCardModal({ isOpen: false, initialValues: null });
    sweetAlert.notifySuccess(data.stockCardId === null ? "Stock card ditambahkan" : "Stock card diperbarui");
    router.refresh();
  }

  async function handleDeleteStockCard(row: WarehouseStockCardRecord) {
    const confirmed = await sweetAlert.confirm({
      title: "Hapus stock card ini?",
      description: "Stock card yang sudah dipakai transaksi atau opname tidak bisa dihapus.",
      tone: "warning",
      confirmLabel: "Hapus",
    });
    if (!confirmed) {
      return;
    }

    const result = await deleteWarehouseStockCard(row.stockCardId);
    if (!result.success) {
      sweetAlert.notifyError("Stock card belum terhapus", result.message);
      return;
    }

    sweetAlert.notifySuccess("Stock card dihapus");
    router.refresh();
  }

  function openCreateItemDialog() {
    setItemModal({ isOpen: true, initialValues: null });
  }

  function openEditItemDialog(row: WarehouseItemRecord) {
    setItemModal({ isOpen: true, initialValues: itemToFormValues(row) });
  }

  async function submitItem(data: WarehouseItemFormValues) {
    const payload = buildWarehouseItemPayload(data);
    setIsSavingItem(true);
    const result =
      data.itemId === null
        ? await createWarehouseItem(payload)
        : await updateWarehouseItem({
            itemId: data.itemId,
            expectedVersion:data.documentVersion,
            ...payload,
          } as UpdateWarehouseItem);
    setIsSavingItem(false);

    if (!result.success) {
      sweetAlert.notifyError("Master barang belum tersimpan", result.message);
      return;
    }

    setItemModal({ isOpen: false, initialValues: null });
    sweetAlert.notifySuccess(data.itemId === null ? "Master barang ditambahkan" : "Master barang diperbarui");
    router.refresh();
  }

  async function verifyItem(row:WarehouseItemRecord){
    if(!await sweetAlert.confirm({title:"Verifikasi identitas barang?",description:`Pastikan nama, satuan, dan cara pelacakan ${row.itemName} sudah benar.`,confirmLabel:"Verifikasi",tone:"warning"}))return;
    const payload={action:"VERIFY" as const,itemId:row.itemId,expectedVersion:row.documentVersion??1};
    const key=itemLifecycleIntent.current.key(payload);
    try{
      const result=await updateWarehouseItemLifecycle({...payload,operationKey:key,businessEventKey:`item:${key}`});
      if(!result.success){sweetAlert.notifyError("Barang belum terverifikasi",result.message);return;}
      itemLifecycleIntent.current.reset();sweetAlert.notifySuccess("Identitas barang diverifikasi");router.refresh();
    }catch{sweetAlert.notifyError("Hasil belum dapat dipastikan","Coba kembali untuk memeriksa hasil verifikasi.");}
  }

  async function handleDeleteItem(row: WarehouseItemRecord) {
    const confirmed = await sweetAlert.confirm({
      title: "Nonaktifkan barang ini?",
      description: "Data tidak dihapus permanen agar histori transaksi tetap aman.",
      tone: "warning",
      confirmLabel: "Nonaktifkan",
    });
    if (!confirmed) {
      return;
    }

    const result = await deleteWarehouseItem(row.itemId);
    if (!result.success) {
      sweetAlert.notifyError("Master barang belum dinonaktifkan", result.message);
      return;
    }

    sweetAlert.notifySuccess("Master barang dinonaktifkan");
    router.refresh();
  }

  function openCreateLocationDialog() {
    setLocationModal({ isOpen: true, initialValues: null });
  }

  function openEditLocationDialog(row: WarehouseStorageLocationRecord) {
    setLocationModal({
      isOpen: true,
      initialValues: {
        storageLocationId: row.storageLocationId,
        warehouseId: row.warehouseId ?? null,
        warehouseName: row.warehouseName ?? null,
        locationType: row.locationType,
        zone: row.zone ?? "",
        rack: row.rack ?? "",
        shelf: row.shelf ?? "",
        label: row.label,
        isActive: row.isActive,
      },
    });
  }

  async function submitLocation(data: LocationFormValues) {
    setIsSavingLocation(true);
    const current=locations?.rows.find(row=>row.storageLocationId===data.storageLocationId);
    const payload = {
      locationType: data.locationType,
      ...(data.storageLocationId===null||data.warehouseId!==(current?.warehouseId??null)?{warehouseId:data.warehouseId??null}:{}),
      zone: data.zone?.trim() || null,
      rack: data.rack?.trim() || null,
      shelf: data.shelf?.trim() || null,
      label: data.label.trim(),
      isActive: data.isActive,
    };
    const result =
      data.storageLocationId === null
        ? await createWarehouseStorageLocation(payload as CreateWarehouseStorageLocation)
        : await updateWarehouseStorageLocation({
            storageLocationId: data.storageLocationId,
            ...payload,
          } as UpdateWarehouseStorageLocation);
    setIsSavingLocation(false);

    if (!result.success) {
      sweetAlert.notifyError("Lokasi belum tersimpan", result.message);
      return;
    }

    setLocationModal({ isOpen: false, initialValues: null });
    sweetAlert.notifySuccess(
      data.storageLocationId === null ? "Lokasi ditambahkan" : "Lokasi diperbarui",
    );
    router.refresh();
  }

  async function handleDeleteLocation(row: WarehouseStorageLocationRecord) {
    const confirmed = await sweetAlert.confirm({
      title: "Nonaktifkan lokasi ini?",
      description: "Lokasi tidak akan dipakai lagi untuk penyimpanan baru.",
      confirmLabel: "Nonaktifkan",
    });
    if (!confirmed) {
      return;
    }

    const result = await deleteWarehouseStorageLocation(row.storageLocationId);
    if (!result.success) {
      sweetAlert.notifyError("Lokasi belum bisa dinonaktifkan", result.message);
      return;
    }

    sweetAlert.notifySuccess("Lokasi dinonaktifkan");
    router.refresh();
  }

  const transactionColumns: SmartDataGridColumn[] = [
    { key: "requestDate", label: "Tanggal", kind: "mono" },
    { key: "requesterName", label: "Peminta" },
    { key: "divisionName", label: "Divisi", filterKey: "divisionId", filterOptions: transactions?.references?.divisions },
    { key: "unitName", label: "Unit", filterKey: "unitId", filterOptions: transactions?.references?.units },
    { key: "sourceUnitName", label: "Asal donor" },
    { key: "itemName", label: "Barang" },
    { key: "qty", label: "Qty", kind: "number", align: "right" },
    { key: "locationLabel", label: "Lokasi" },
    { key: "deadlineDate", label: "Target", kind: "mono" },
    { key: "itemStatus", label: "Status", kind: "status", filterKey: "itemStatus", filterOptions: transactions?.references?.itemStatuses },
    { key: "approvalStatus", label: "Persetujuan", kind: "status", filterKey: "approvalStatus", filterOptions: transactions?.references?.approvalStatuses },
    {
      key: "actions",
      label: "Aksi",
      align: "right",
      renderCell: (_, row) => {
        const itemStatus = String(row.itemStatus ?? "");
        const approvalStatus = String(row.approvalStatus ?? "");
        const transactionId = String(row.transactionId ?? "");
        const itemName = String(row.itemName ?? "Barang");

        return (
          <div className="flex flex-wrap justify-end gap-2">
            {canApprove && approvalStatus.startsWith("PENDING") ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleApprove(transactionId)}
                  className="border border-primary/40 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-app-accent-ink"
                >
                  Setujui
                </button>
                <button
                  type="button"
                  onClick={() => void handleReject(transactionId)}
                  className="border border-destructive/35 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-destructive"
                >
                  Tolak
                </button>
              </>
            ) : null}
            {canReady && approvalStatus === "APPROVED" && itemStatus === "OPEN" ? (
              <button
                type="button"
                onClick={() => void handleReady(transactionId)}
                className="border border-success/35 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-success"
              >
                Siap diambil
              </button>
            ) : null}
            {canIssue && itemStatus === "READY" ? (
              <button
                type="button"
                onClick={() => void handleIssue(transactionId)}
                className="border border-border dark:border-white/[0.08] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-foreground dark:text-foreground/70"
              >
                Sudah diambil
              </button>
            ) : null}
            {canReturn && itemStatus === "RELEASED" ? (
              <button
                type="button"
                onClick={() =>
                 setReturnModal({
                  transactionId: String(row.transactionId),
                  itemName: String(row.itemName),
                  qtyReturned: String(row.qty),
                })
                }
                className="border border-border dark:border-white/[0.08] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-foreground dark:text-foreground/70"
              >
                Dikembalikan
              </button>
            ) : null}
            {canReturn && itemStatus === "RETURNED" ? (
              <button
                type="button"
                onClick={() => void openStoreModal({ transactionId, itemName })}
                className="border border-primary/40 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-app-accent-ink"
              >
                Tersimpan kembali
              </button>
            ) : null}
          </div>
        );
      },
    },
  ];

  const stockCardRowsWithActions = useMemo(
    () =>
      (stockCard?.rows ?? []).map((row) => ({
        ...row,
        actions: row.stockCardId,
      })),
    [stockCard],
  );

  const stockCardColumnsWithActions: SmartDataGridColumn[] = [
    ...stockCardColumns,
    {
      key: "actions",
      label: "Aksi",
      align: "right",
      renderCell: (_, row) => {
        const actualRow = (stockCard?.rows ?? []).find(
          (item) => item.stockCardId === String(row.stockCardId ?? ""),
        );
        if (!actualRow) {
          return null;
        }

        return (
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setPhotoTarget(actualRow)}
              className="border border-border dark:border-white/[0.08] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-foreground dark:text-foreground/70"
            >
              Foto
            </button>
            {canManageStockCard ? (
              <>
                <button
                  type="button"
                  onClick={() => openEditStockCardDialog(actualRow)}
                  className="border border-border dark:border-white/[0.08] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-foreground dark:text-foreground/70"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteStockCard(actualRow)}
                  className="border border-destructive/35 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-destructive"
                >
                  Hapus
                </button>
              </>
            ) : null}
          </div>
        );
      },
    },
  ];

  const itemRowsWithActions = useMemo(
    () =>
      (items?.rows ?? []).map((row) => ({
        ...row,
        actions: row.itemId,
      })),
    [items],
  );

  const itemColumnsWithActions: SmartDataGridColumn[] = [
    ...itemColumns,
    {
      key: "actions",
      label: "Aksi",
      align: "right",
      renderCell: (_, row) => {
        const actualRow = (items?.rows ?? []).find(
          (item) => item.itemId === String(row.itemId ?? ""),
        );
        const editable = actualRow?.verificationStatus!=="REDIRECTED";
        if (!actualRow || !canManageStockCard || !editable) {
          return null;
        }

        const actions=[{value:"edit",label:"Edit barang"},
          ...(actualRow.isActive&&actualRow.verificationStatus!=="VERIFIED"?[{value:"verify",label:"Verifikasi identitas"},{value:"redirect",label:"Gunakan SKU yang sudah ada"}]:[]),
          ...(actualRow.isActive?[{value:"deactivate",label:"Nonaktifkan barang"}]:[])];
        return <SearchableSelect ariaLabel={`Tindakan untuk ${actualRow.itemName}`} value="" placeholder="Pilih tindakan" className="min-h-11 w-full" options={actions} onChange={action=>{
          if(action==="edit")openEditItemDialog(actualRow);
          if(action==="verify")void verifyItem(actualRow);
          if(action==="redirect")setRedirectItem(actualRow);
          if(action==="deactivate")void handleDeleteItem(actualRow);
        }}/>;
      },
    },
  ];

  const locationRowsWithActions = useMemo(
    () =>
      (locations?.rows ?? []).map((row) => ({
        ...row,
        actions: row.storageLocationId,
      })),
    [locations],
  );

  const locationColumnsWithActions: SmartDataGridColumn[] = [
    ...locationColumns,
    {
      key: "actions",
      label: "Aksi",
      align: "right",
      renderCell: (_, row) => {
        const actualRow = (locations?.rows ?? []).find(
          (item) => item.storageLocationId === Number(row.storageLocationId),
        );
        if (!actualRow || !canManageLocation) {
          return null;
        }

        return (
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => openEditLocationDialog(actualRow)}
              className="border border-border dark:border-white/[0.08] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-foreground dark:text-foreground/70"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteLocation(actualRow)}
              className="border border-destructive/35 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-destructive"
            >
              Nonaktifkan
            </button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      {sweetAlert.alertElement}

      {isOverview && dashboard ? (
        <>
          <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-1.5">
                <p className="text-[10px] uppercase tracking-[0.16em] text-app-accent-ink/80">
                  Dashboard gudang
                </p>
                <h2 className="text-lg font-semibold text-foreground dark:text-foreground">Ringkasan pergerakan material</h2>
              </div>
              <button
                type="button"
                onClick={() => startRefresh(() => router.refresh())}
                className="inline-flex h-8 items-center gap-2 border border-border dark:border-white/[0.08] bg-transparent px-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/55"
              >
                <RefreshCcw className="h-3.5 w-3.5" />
                {isRefreshing ? "Memuat" : "Refresh"}
              </button>
            </div>
          </section>

          <section className="grid gap-3 lg:grid-cols-5">
            <SummaryBlock label="Menunggu persetujuan" value={dashboard.summary.pendingApproval} />
            <SummaryBlock label="Belum disiapkan" value={dashboard.summary.notPrepared} />
            <SummaryBlock label="Belum diambil" value={dashboard.summary.notPickedUp} />
            <SummaryBlock label="Sedang digunakan" value={dashboard.summary.inUse} />
            <SummaryBlock label="Terlambat" value={dashboard.summary.overdueNotReturned} />
          </section>

          <section className="grid gap-4 xl:grid-cols-2">
            <Sheet
              title="Keterlambatan pengembalian"
              action={<span className="text-[11px] text-muted-foreground dark:text-foreground/35">{dashboard.lateUsers.length} user</span>}
            >
              <TableList
                columns={["User", "Divisi", "Barang", "Terlambat"]}
                rows={dashboard.lateUsers.map((row) => [
                  <div key={`${row.transactionId}-user`}>
                    <p className="text-foreground dark:text-foreground">{row.requesterName}</p>
                    <p className="text-xs text-muted-foreground dark:text-foreground/35">{row.unitName}</p>
                  </div>,
                  row.divisionName,
                  row.itemName,
                  <span key={`${row.transactionId}-days`} className="text-app-accent-ink">
                    {row.daysOverdue} hari
                  </span>,
                ])}
                emptyMessage="Belum ada barang yang terlambat pada scope aktif."
              />
            </Sheet>

            <Sheet
              title="Pemakaian aktif per divisi"
              action={<span className="text-[11px] text-muted-foreground dark:text-foreground/35">{dashboard.divisionsUsing.length} divisi</span>}
            >
              <TableList
                columns={["Divisi", "Barang aktif", "Total qty"]}
                rows={dashboard.divisionsUsing.map((row) => [
                  row.divisionName,
                  row.itemCount,
                  row.totalQty,
                ])}
                emptyMessage="Belum ada barang yang sedang dipakai."
              />
            </Sheet>

            <Sheet
              title="Bahan keluar terbaru"
              action={<span className="text-[11px] text-muted-foreground dark:text-foreground/35">{dashboard.materialsOut.length} transaksi</span>}
            >
              <TableList
                columns={["Tanggal", "Divisi", "Bahan", "Qty"]}
                rows={dashboard.materialsOut.map((row) => [
                  row.usageDate,
                  row.divisionName,
                  row.itemName,
                  `${row.qty} ${row.uom}`,
                ])}
                emptyMessage="Belum ada catatan bahan keluar."
              />
            </Sheet>

            <Sheet
              title="Alert stok menipis"
              action={<span className="text-[11px] text-muted-foreground dark:text-foreground/35">{dashboard.lowStockAlerts.length} alert</span>}
            >
              <TableList
                columns={["Barang", "Kategori", "Sisa", "Alert"]}
                rows={dashboard.lowStockAlerts.map((row) => [
                  row.itemName,
                  row.itemCategory ? humanizeCodeLabel(row.itemCategory) : "-",
                  `${row.qtyAvailable} ${row.uom}`,
                  <span
                    key={`${row.itemName}-alert`}
                    className={row.alertLevel === "CRITICAL" ? "text-destructive" : "text-app-accent-ink"}
                  >
                    {row.alertLevel === "CRITICAL" ? "Hampir habis" : "Menipis"}
                  </span>,
                ])}
                emptyMessage="Belum ada stok yang masuk alert."
              />
            </Sheet>
          </section>
        </>
      ) : null}

      {isTransactions && transactions ? (
        <>
          <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-4">
                <div className="space-y-1">
                  <p className="text-[10px] uppercase tracking-[0.16em] text-app-accent-ink/80">
                    Gudang
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-foreground dark:text-foreground">Transaksi material</h2>
                </div>

                <div className="flex flex-wrap items-end gap-3 border border-border dark:border-white/[0.05] bg-muted dark:bg-background px-3 py-3">
                  <div className="space-y-1">
                    <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground dark:text-foreground/35">Rentang tanggal</p>
                    <CompactDateRangeInput
                      from={transactionDate}
                      to={transactionDateEnd}
                      onChange={(range) => setTransactionDateRange(range.from, range.to)}
                      className="w-64"
                    />
                  </div>
                  <div className="min-w-[120px] border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-2">
                    <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/30">Total antrean</p>
                    <p className="mt-1 font-mono text-[12px] font-semibold text-foreground dark:text-foreground">{transactions.meta.total} transaksi</p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => startRefresh(() => router.refresh())}
                  className="inline-flex h-8 items-center gap-2 border border-border dark:border-white/[0.08] bg-transparent px-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/55"
                >
                  <RefreshCcw className="h-3.5 w-3.5" />
                  {isRefreshing ? "Memuat" : "Refresh"}
                </button>
                {canRequest ? (
                  <button
                    type="button"
                    onClick={() => void handleOpenRequestDialog()}
                    className="inline-flex h-8 items-center gap-2 border border-primary/40 px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-app-accent-ink transition-colors hover:bg-primary/10"
                  >
                    <PackagePlus className="h-3.5 w-3.5" />
                    Ajukan permintaan
                  </button>
                ) : null}
              </div>
            </div>
          </section>

          <section className="grid gap-4 xl:grid-cols-2">
            <Sheet
              title="Perlu disiapkan"
              action={<span className="text-[11px] text-muted-foreground dark:text-foreground/35">{prepareRows.length} item</span>}
            >
              <TableList
                columns={["Barang", "Divisi", "Unit", "Aksi"]}
                rows={prepareRows.slice(0, 6).map((row) => [
                  row.itemName,
                  row.divisionName,
                  row.unitName,
                  canReady ? (
                    <button
                      key={`${row.transactionId}-ready`}
                      type="button"
                      onClick={() => void handleReady(row.transactionId)}
                      className="border border-success/30 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-success"
                    >
                      Siap diambil
                    </button>
                  ) : (
                    "-"
                  ),
                ])}
                emptyMessage="Belum ada barang yang menunggu disiapkan."
              />
            </Sheet>

            <Sheet
              title="Sudah dikembalikan"
              action={<span className="text-[11px] text-muted-foreground dark:text-foreground/35">{returnedRows.length} item</span>}
            >
              <TableList
                columns={["Barang", "Divisi", "Unit", "Aksi"]}
                rows={returnedRows.slice(0, 6).map((row) => [
                  row.itemName,
                  row.divisionName,
                  row.unitName,
                  canReturn ? (
                    <button
                      key={`${row.transactionId}-store`}
                      type="button"
                      onClick={() => void openStoreModal(row)}
                      className="border border-primary/30 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-app-accent-ink"
                    >
                      Simpan kembali
                    </button>
                  ) : (
                    "-"
                  ),
                ])}
                emptyMessage="Belum ada barang yang masuk antrean simpan kembali."
              />
            </Sheet>
          </section>

          <SmartDataGrid
            renderMode="ag-grid"
            rowKeyField="transactionId"
            title="Daftar transaksi"
            description=""
            columns={transactionColumns}
            rows={activeTransactionRows as Array<Record<string, string | number | boolean | null>>}
            meta={transactions.meta}
            state={transactions.state}
            filters={buildGridFilters(transactions.references)}
            sortOptions={[
              { label: "Tanggal", value: "requestDate" },
              { label: "Target", value: "deadlineDate" },
              { label: "Unit", value: "unitName" },
              { label: "Peminta", value: "requesterName" },
              { label: "Barang", value: "itemName" },
            ]}
            searchPlaceholder="Cari barang, user, atau unit..."
            emptyMessage="Belum ada transaksi untuk filter saat ini."
            viewportClassName="max-h-[calc(100svh-260px)]"
          />
        </>
      ) : null}

      {activeTab === "stock-card" && stockCard ? (
        <>
          <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-4">
                <div className="space-y-1">
                  <p className="text-[10px] uppercase tracking-[0.16em] text-app-accent-ink/80">
                    Gudang
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-foreground dark:text-foreground">Stock card</h2>
                </div>
                <div className="flex flex-wrap items-center gap-2 border border-border dark:border-white/[0.05] bg-muted dark:bg-background px-3 py-2">
                  {[
                    { value: "", label: "Semua" },
                    { value: "TOOLS", label: "Tool" },
                    { value: "SPARE_PART", label: "Sparepart" },
                    { value: "BAHAN", label: "Bahan" },
                  ].map((option) => (
                    <button
                      key={option.label}
                      type="button"
                      onClick={() => setStockCategory(option.value)}
                      className={`border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em] ${
                        stockCategoryFilter === option.value
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border dark:border-white/[0.08] bg-transparent text-muted-foreground dark:text-foreground/55"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canManageStockCard ? (
                  <button
                    type="button"
                    onClick={openCreateStockCardDialog}
                    className="inline-flex h-8 items-center gap-2 border border-primary/40 px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-app-accent-ink transition-colors hover:bg-primary/10"
                  >
                    <PackagePlus className="h-3.5 w-3.5" />
                    Tambah stock
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => startRefresh(() => router.refresh())}
                  className="inline-flex h-8 items-center gap-2 border border-border dark:border-white/[0.08] bg-transparent px-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/55"
                >
                  <RefreshCcw className="h-3.5 w-3.5" />
                  {isRefreshing ? "Memuat" : "Refresh"}
                </button>
              </div>
            </div>
          </section>

          <SmartDataGrid
            renderMode="ag-grid"
            rowKeyField="stockCardId"
            title="Sheet stock"
            description=""
            columns={stockCardColumnsWithActions}
            rows={stockCardRowsWithActions as unknown as Array<Record<string, string | number | boolean | null>>}
            meta={stockCard.meta}
            state={stockCard.state}
            sortOptions={[
              { label: "Tanggal masuk", value: "dateIn" },
              { label: "Nama barang", value: "partName" },
              { label: "Status", value: "status" },
            ]}
            searchPlaceholder="Cari part, panel, unit, atau kode..."
            emptyMessage="Belum ada stock card untuk filter saat ini."
            viewportClassName="max-h-[calc(100svh-260px)]"
            filters={[
              ...(stockCardReferences && stockCardReferences.units.length > 0 ? [{ field: "unitId", label: "Unit", options: stockCardReferences.units }] : []),
              { field: "status", label: "Status", options: stockCardStatusOptions },
              ...(locationOptions && locationOptions.length > 0 ? [{ field: "storageLocationId", label: "Lokasi", options: locationOptions.map((loc) => ({ value: String(loc.storageLocationId), label: loc.label })) }] : []),
            ]}
            onRowClick={(row) => {
              const actualRow = stockCard.rows.find(
                (item) => item.stockCardId === String(row.stockCardId ?? ""),
              );
              if (actualRow) {
                setPhotoTarget(actualRow);
              }
            }}
            getRowAriaLabel={(row) => `Buka foto stock card ${String(row.partName ?? "barang")}`}
          />
        </>
      ) : null}

      {activeTab === "locations" && locations ? (
        <>
          <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-1">
                <p className="text-[10px] uppercase tracking-[0.16em] text-app-accent-ink/80">
                  Gudang
                </p>
                <h2 className="mt-1 text-lg font-semibold text-foreground dark:text-foreground">Lokasi penyimpanan</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canManageLocation ? (
                  <button type="button" className="inline-flex min-h-11 items-center gap-2 border border-border px-3 text-sm" onClick={()=>setIsWarehouseMasterOpen(true)}>Kelola gudang</button>
                ) : null}
                {canManageLocation ? (
                  <button
                    type="button"
                    onClick={openCreateLocationDialog}
                    className="inline-flex min-h-11 items-center gap-2 border border-primary/40 px-3 text-sm font-semibold text-app-accent-ink transition-colors hover:bg-primary/10"
                  >
                    <MapPinned className="h-3.5 w-3.5" />
                    Tambah lokasi
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => startRefresh(() => router.refresh())}
                  className="inline-flex min-h-11 items-center gap-2 border border-border dark:border-white/[0.08] bg-transparent px-3 text-sm text-muted-foreground dark:text-foreground/55"
                >
                  <RefreshCcw className="h-3.5 w-3.5" />
                  {isRefreshing ? "Memuat" : "Refresh"}
                </button>
              </div>
            </div>
          </section>

          <SmartDataGrid
            renderMode="ag-grid"
            rowKeyField="storageLocationId"
            title="Sheet lokasi"
            description=""
            columns={locationColumnsWithActions}
            rows={locationRowsWithActions as Array<Record<string, string | number | boolean | null>>}
            meta={locations.meta}
            state={locations.state}
            sortOptions={[
              { label: "Lokasi", value: "label" },
              { label: "Gudang", value: "warehouseName" },
              { label: "Tipe", value: "locationType" },
              { label: "Zona", value: "zone" },
              { label: "Isi", value: "itemCount" },
            ]}
            searchPlaceholder="Cari lokasi, gudang, zona, atau rak..."
            emptyMessage="Belum ada lokasi untuk query saat ini."
            filters={[
              { field: "warehouseId", label: "Gudang", options: locations.references?.warehouses??[] },
              { field: "locationType", label: "Tipe Lokasi", options: [
                { value: "GUDANG", label: "Gudang" },
                { value: "WORKSHOP", label: "Workshop" },
                { value: "UNIT", label: "Unit" },
              ] },
              { field: "isActive", label: "Status Aktif", options: [
                { value: "1", label: "Aktif" },
                { value: "0", label: "Tidak Aktif" },
              ] },
            ]}
            viewportClassName="max-h-[calc(100svh-260px)]"
          />
        </>
      ) : null}

      {activeTab === "items" && items ? (
        <>
          <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-1">
                <p className="text-[10px] uppercase tracking-[0.16em] text-app-accent-ink/80">Gudang</p>
                <h2 className="mt-1 text-lg font-semibold text-foreground dark:text-foreground">Master barang</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canManageStockCard ? (
                  <button
                    type="button"
                    onClick={openCreateItemDialog}
                    className="inline-flex h-8 items-center gap-2 border border-primary/40 px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-app-accent-ink transition-colors hover:bg-primary/10"
                  >
                    <PackagePlus className="h-3.5 w-3.5" />
                    Tambah barang
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => startRefresh(() => router.refresh())}
                    className="inline-flex h-8 items-center gap-2 border border-border dark:border-white/[0.08] bg-transparent px-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/55"
                >
                  <RefreshCcw className="h-3.5 w-3.5" />
                  {isRefreshing ? "Memuat" : "Refresh"}
                </button>
              </div>
            </div>
          </section>
          <SmartDataGrid
            renderMode="ag-grid"
            rowKeyField="itemId"
            title="Master barang"
            description=""
            columns={itemColumnsWithActions}
            rows={itemRowsWithActions as Array<Record<string, string | number | boolean | null>>}
            meta={items.meta}
            state={items.state}
            searchPlaceholder="Cari nama, kode, alias, atau part number"
            emptyMessage="Belum ada data barang."
            viewportClassName="max-h-[calc(100svh-260px)]"
            filters={[
              { field: "itemCategory", label: "Kategori", options: [
                { value: "BAHAN", label: "Bahan" },
                { value: "TOOLS", label: "Tools" },
                { value: "SPARE_PART", label: "Sparepart" },
                { value: "CONSUMABLE", label: "Kebutuhan rutin" },
              ] },
            ]}
          />
        </>
      ) : null}

      {activeTab === "usage" && usage ? (
        <>
          <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-1">
                <p className="text-[10px] uppercase tracking-[0.16em] text-app-accent-ink/80">Gudang</p>
                <h2 className="mt-1 text-lg font-semibold text-foreground dark:text-foreground">Bahan keluar</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 border border-border p-1">
                  {(["daily", "weekly"] as const).map((span) => (
                    <button key={span} type="button" onClick={() => setUsageSpan(span)} className={[
                      "px-3 py-1.5 text-[10px] uppercase tracking-wider",
                      usageSpan === span ? "bg-primary/10 text-app-accent-ink" : "text-muted-foreground",
                    ].join(" ")}>{span === "daily" ? "Harian" : "Mingguan"}</button>
                  ))}
                </div>
                {usageSpan === "weekly" ? (
                  <CompactDateRangeInput from={usageDate} to={usageDateEnd} onChange={(range) => setUsageDateRange(range.from, range.to)} selectionBehavior="single-or-range" className="w-64" />
                ) : (
                  <CompactDateInput value={usageDate} onChange={(value) => setUsageDateRange(value, value)} className="w-64" />
                )}
              <button
                type="button"
                onClick={() => startRefresh(() => router.refresh())}
                  className="inline-flex h-8 items-center gap-2 border border-border dark:border-white/[0.08] bg-transparent px-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/55"
              >
                <RefreshCcw className="h-3.5 w-3.5" />
                {isRefreshing ? "Memuat" : "Refresh"}
              </button>
              </div>
            </div>
          </section>
          <SmartDataGrid
            renderMode="ag-grid"
            rowKeyField="usageId"
            title="Bahan keluar"
            description=""
            columns={usageColumns}
            rows={usage.rows as Array<Record<string, string | number | boolean | null>>}
            meta={usage.meta}
            state={usage.state}
            searchPlaceholder="Cari divisi atau bahan..."
            emptyMessage="Belum ada bahan keluar."
            viewportClassName="max-h-[calc(100svh-260px)]"
          />
        </>
      ) : null}

      {activeTab === "opname" && stockOpnames ? (
        <>
          <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-1">
                <p className="text-[10px] uppercase tracking-[0.16em] text-app-accent-ink/80">Gudang</p>
                <h2 className="mt-1 text-lg font-semibold text-foreground dark:text-foreground">Stock opname</h2>
              </div>
              <button
                type="button"
                onClick={() => startRefresh(() => router.refresh())}
                  className="inline-flex h-8 items-center gap-2 border border-border dark:border-white/[0.08] bg-transparent px-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/55"
              >
                <RefreshCcw className="h-3.5 w-3.5" />
                {isRefreshing ? "Memuat" : "Refresh"}
              </button>
            </div>
          </section>
          <SmartDataGrid
            renderMode="ag-grid"
            rowKeyField="opnameId"
            title="Stock opname"
            description=""
            columns={opnameColumns}
            rows={stockOpnames.rows as Array<Record<string, string | number | boolean | null>>}
            meta={stockOpnames.meta}
            state={stockOpnames.state}
            searchPlaceholder="Cari nomor opname atau barang..."
            emptyMessage="Belum ada hasil stock opname."
            viewportClassName="max-h-[calc(100svh-260px)]"
          />
        </>
      ) : null}

      {activeTab === "adjustments" && stockAdjustments ? (
        <>
          <section className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
              <div className="space-y-1">
                <p className="text-[10px] uppercase tracking-[0.16em] text-app-accent-ink/80">Gudang</p>
                <h2 className="mt-1 text-lg font-semibold text-foreground dark:text-foreground">Penyesuaian stok</h2>
              </div>
              <button
                type="button"
                onClick={() => startRefresh(() => router.refresh())}
                  className="inline-flex h-8 items-center gap-2 border border-border dark:border-white/[0.08] bg-transparent px-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/55"
              >
                <RefreshCcw className="h-3.5 w-3.5" />
                {isRefreshing ? "Memuat" : "Refresh"}
              </button>
            </div>
          </section>
          <SmartDataGrid
            renderMode="ag-grid"
            rowKeyField="adjustmentId"
            title="Penyesuaian stok"
            description=""
            columns={adjustmentColumns}
            rows={stockAdjustments.rows as Array<Record<string, string | number | boolean | null>>}
            meta={stockAdjustments.meta}
            state={stockAdjustments.state}
            searchPlaceholder="Cari nomor penyesuaian atau barang..."
            emptyMessage="Belum ada penyesuaian stok."
            viewportClassName="max-h-[calc(100svh-260px)]"
          />
        </>
      ) : null}

      {isRequestDialogOpen ? (
        <ModalFrame title="Ajukan permintaan gudang" onClose={() => setIsRequestDialogOpen(false)}>
          <WarehouseRequestForm
            divisions={transactions?.references.divisions ?? []}
            employees={requestEmployees}
            jobs={requestJobs}
            stockCards={requestStockCardOptions}
            isLoading={isLoadingRequestRefs}
            isPending={isSubmittingRequest}
            canChooseRequestDivision={canChooseRequestDivision}
            currentUserDivisionName={currentUserDivisionName ?? null}
            transactionDate={transactionDate}
            onFetchReferences={refreshRequestReferences}
            onSubmit={(data) => void submitRequest(data)}
          />
        </ModalFrame>
      ) : null}

      {returnModal ? (
        <ModalFrame title={`Terima kembali • ${returnModal.itemName}`} onClose={() => setReturnModal(null)}>
          <WarehouseReturnForm
            initialValues={{ qtyReturned: returnModal.qtyReturned }}
            isPending={false}
            onSubmit={(data) => {
              void submitReturn(data);
            }}
          />
        </ModalFrame>
      ) : null}

      {storeModal ? (
        <ModalFrame title={`Simpan kembali • ${storeModal.itemName}`} onClose={() => setStoreModal(null)}>
          <WarehouseStoreForm
            initialValues={null}
            locations={effectiveStoreLocationOptions}
            isPending={false}
            onSubmit={(data) => {
              void submitStore(data);
            }}
          />
        </ModalFrame>
      ) : null}

      {redirectItem?<WarehouseItemLifecycleDialog item={redirectItem} onClose={()=>setRedirectItem(null)} onSaved={()=>{setRedirectItem(null);router.refresh();}}/>:null}

      {itemModal.isOpen ? (
        <ModalFrame
          title={itemModal.initialValues === null ? "Tambah barang" : "Edit barang"}
          onClose={() => setItemModal({ isOpen: false, initialValues: null })}
        >
          <WarehouseItemForm
            initialValues={itemModal.initialValues}
            isPending={isSavingItem}
            onSubmit={(data) => void submitItem(data)}
          />
        </ModalFrame>
      ) : null}

      {stockCardModal.isOpen ? (
        <ModalFrame
          title={stockCardModal.initialValues === null ? "Tambah stock card" : "Edit stock card"}
          onClose={() => setStockCardModal({ isOpen: false, initialValues: null })}
        >
          <WarehouseStockCardForm
            initialValues={stockCardModal.initialValues}
            units={stockCardReferences?.units ?? []}
            panels={stockCardPanelOptions}
            locations={defaultStoreLocationOptions}
            isPending={isSavingStockCard}
            onUnitChange={(unitId) => void loadStockCardPanels(unitId)}
            onSubmit={(data) => void submitStockCard(data)}
          />
        </ModalFrame>
      ) : null}

      {photoTarget ? (
        <ModalFrame title={`Foto stock card • ${photoTarget.partName}`} onClose={() => setPhotoTarget(null)}>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]">
            <div className="border border-border dark:border-white/[0.05] bg-white dark:bg-card p-3">
              <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden border border-border dark:border-white/[0.05] bg-black">
                {selectedPhotoUrl ? (
                  <Image src={selectedPhotoUrl} alt={photoTarget.partName} fill sizes="(max-width: 768px) 100vw, 50vw" className="object-contain" />
                ) : (
                  <div className="text-center text-muted-foreground dark:text-foreground/35">
                    <ImageIcon className="mx-auto h-8 w-8" />
                    <p className="mt-2 text-sm">Belum ada foto</p>
                  </div>
                )}
              </div>
              {photoUrlsDraft.length > 0 ? (
                <div className="mt-3 grid grid-cols-4 gap-2">
                  {photoUrlsDraft.map((photoUrl) => (
                    <button
                      key={photoUrl}
                      type="button"
                      onClick={() => setSelectedPhotoUrl(photoUrl)}
                      className={`relative overflow-hidden rounded-lg border ${
                        selectedPhotoUrl === photoUrl
                          ? "border-primary/50"
                          : "border-border dark:border-white/[0.06]"
                      }`}
                    >
                      <Image src={photoUrl} alt={photoTarget.partName} fill sizes="64px" className="object-cover" />
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="space-y-4">
              <div className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground dark:text-foreground/30">Info</p>
                <div className="mt-3 space-y-2 text-sm text-foreground/82">
                  <p>{photoTarget.partName}</p>
                  <p className="text-muted-foreground dark:text-foreground/45">{photoTarget.unitName}</p>
                  <p className="text-muted-foreground dark:text-foreground/45">{photoTarget.locationLabel ?? "Belum ada lokasi"}</p>
                </div>
              </div>

              <div className="border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-medium text-foreground dark:text-foreground">Foto</p>
                  {canManageStockCard ? (
                    <div className="flex items-center gap-2">
                      <input
                        ref={photoInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) {
                            void uploadStockPhoto(file);
                          }
                          event.currentTarget.value = "";
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => photoInputRef.current?.click()}
                        disabled={isUploadingPhoto}
                        className="inline-flex h-8 items-center gap-2 border border-primary/40 px-3 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-app-accent-ink transition-colors hover:bg-primary/10 disabled:opacity-50"
                      >
                        {isUploadingPhoto ? (
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" />
                        )}
                        Upload
                      </button>
                    </div>
                  ) : null}
                </div>

                <div className="mt-3 space-y-2">
                  {photoUrlsDraft.length === 0 ? (
                    <p className="text-sm text-muted-foreground dark:text-foreground/35">Belum ada foto di stock card ini.</p>
                  ) : (
	                    photoUrlsDraft.map((photoUrl, index) => (
	                      <div
	                        key={photoUrl}
	                        className="flex items-center justify-between gap-3 border border-border dark:border-white/[0.05] bg-white dark:bg-card px-3 py-2"
	                      >
                        <button
                          type="button"
                          onClick={() => setSelectedPhotoUrl(photoUrl)}
                          className="min-w-0 flex-1 truncate text-left text-sm text-foreground/82"
                        >
                          Foto {index + 1}
                        </button>
                        <div className="flex items-center gap-2">
                          <a
                            href={photoUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="border border-border dark:border-white/[0.08] p-2 text-muted-foreground dark:text-foreground/55 transition-colors hover:text-foreground dark:text-foreground"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                          {canManageStockCard ? (
                            <button
                              type="button"
                              onClick={() => void deletePhoto(photoUrl)}
                              className="border border-destructive/20 p-2 text-destructive transition-colors hover:bg-destructive/10"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </ModalFrame>
      ) : null}

      {locationModal.isOpen ? (
        <ModalFrame
          title={locationModal.initialValues === null ? "Tambah lokasi" : "Edit lokasi"}
          onClose={() => setLocationModal({ isOpen: false, initialValues: null })}
        >
          <WarehouseLocationForm
            initialValues={locationModal.initialValues}
            warehouses={locations?.references?.warehouses??[]}
            isPending={isSavingLocation}
            onSubmit={(data) => void submitLocation(data)}
          />
        </ModalFrame>
      ) : null}
      {isWarehouseMasterOpen&&canManageLocation?<WarehouseMasterDialog onClose={()=>setIsWarehouseMasterOpen(false)} onChanged={()=>startRefresh(()=>router.refresh())}/>:null}
    </div>
  );
}
