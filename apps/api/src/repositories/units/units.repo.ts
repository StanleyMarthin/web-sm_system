import { PanelFindingsRepository, recordLegacyPanelFinding, type FindingAccess } from "./panel-findings.repo";
import type { PanelFindingInput } from "@smsystem/contracts/panel-finding";
import { createHash, randomUUID } from "node:crypto";
import { findPartMaterials } from "./part-materials";
import { findPartInventory } from "./part-inventory";
import type { AuthScope } from "@smsystem/contracts/auth";
import type {
  CreateUnitMediaFolderRequest,
  CreateUnitMediaRequest,
  CreateUnitRequest,
  UnitBoardRow,
  UnitMedia,
  UnitMediaFolder,
  UnitReferenceOption,
  UnitWorkspace,
  UpdateUnitMediaRequest,
  UpdateUnitMediaFolderRequest,
  UpdateUnitRequest,
  UnitClient,
  UnitClientUnit,
} from "@smsystem/contracts/unit";
import type {
  UnitBomDocument,
  UnitBomLogisticStatus,
  UnitBomNode,
  UnitBomPartDetail,
  UnitBomPhotoSlot,
  UnitBomPhotoSlotSummary,
  UnitBomPhysicalStatus,
  UnitBomTimelineItem,
  UnitBomWorkspace,
} from "@smsystem/contracts/unit-bom";
import type {
  CreateUnitPanelRequest,
  UnitPanelActivity,
  UnitPanelCountdownReferences,
  UnitPanelDetail,
  UnitPanelGeneralCollection,
  UnitPanelGeneralRecord,
  UnitPanelCollection,
  UnitPanelRecord,
  UpdateUnitPanelRequest,
  UpdateUnitPanelSurveyRequest,
} from "@smsystem/contracts/unit-panel";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { getMySqlPool } from "@/db/mysql";
import type { UnitGridQuery } from "@/services/units/query";
import { _build_workday_alias } from "@/services/shared/workday-alias";
import {registerAdditionalPartMaster} from "@/services/inventory/inventory-item-lifecycle.service";
import {runBusinessTransaction,type BusinessOperation} from "@/services/transactions/business-transaction";
import { getAvailability } from "@/services/inventory/inventory-engine";
import { parseQuantity } from "@/services/transactions/decimal";

interface UnitBoardRowPacket extends RowDataPacket {
  unitId: string;
  unitType?: "PHYSICAL" | "VIRTUAL";
  unitName: string;
  plateNumber: string | null;
  policeNumber: string | null;
  customerName: string | null;
  vehicleYear: number | null;
  engineNumber: string | null;
  vehicleColor: string | null;
  vehicleNotes: string | null;
  hasBpkb: number | boolean | null;
  hasStnk: number | boolean | null;
  stnkTaxDueDate: string | null;
  bpkbTaxDueDate: string | null;
  restorationType: string | null;
  isMargin: number | boolean | null;
  incomingDate: string | null;
  targetTdAwal: string | null;
  targetTdCoo: string | null;
  targetDelivery: string | null;
  deliveredAt: string | null;
  kpId: string | null;
  kdId: string | null;
  kpName: string;
  kdName: string | null;
  advisorName: string;
  etaDate: string | null;
  riskLevel: "GREEN" | "YELLOW" | "ORANGE" | "RED" | "UNKNOWN" | "DELIVERED";
  progressPercent: number;
  remainingHours: number;
  woOpenCount: number;
  prOpenCount: number;
  qcIssueOpenCount: number;
  issueOpenCount: number;
  status: string;
}

interface UnitReferenceOptionPacket extends RowDataPacket {
  value: string;
  label: string;
}

interface UnitMediaFolderPacket extends RowDataPacket {
  id: string;
  name: string;
  sortOrder: number;
}

interface UnitMediaPacket extends RowDataPacket {
  id: string;
  folderId: string;
  folderName: string;
  mediaType: "PHOTO" | "VIDEO" | "REFERENCE";
  source: "UPLOAD" | "GOOGLE_DRIVE" | "LINK";
  mediaUrl: string;
  caption: string | null;
  isCover: number | boolean;
  createdAt: string | null;
}

interface AggregateCountPacket extends RowDataPacket {
  total: number;
}

interface UnitClientPacket extends RowDataPacket { name: string; unitCount: number; }
interface UnitClientUnitPacket extends RowDataPacket { unitId: string; unitName: string; status: string; }

interface UnitDependencyCountPacket extends RowDataPacket {
  total: number;
}

interface WorkspaceCountdownPacket extends RowDataPacket {
  total: number;
  plan: number;
  planWithActual: number;
  planWithoutActual: number;
  proses: number;
  qcReady: number;
  done: number;
  withActual: number;
  rawActualHours: number;
  targetHours: number;
  targetKnownCount: number;
  remainingHours: number | null;
  overrunHours: number;
  progressPercent: number;
  completionRate: number;
}

interface WorkspaceWoPacket extends RowDataPacket {
  submitted: number;
  approved: number;
  rejected: number;
  open: number;
}

interface WorkspaceIssuePacket extends RowDataPacket {
  open: number;
  resolved: number;
  highSeverityOpen: number;
}

interface WorkspaceDivisionProgressPacket extends RowDataPacket {
  divisionId: number | null;
  divisionName: string | null;
  total: number;
  done: number;
  withActual: number;
  rawActualHours: number;
  targetHours: number;
  targetKnownCount: number;
  remainingHours: number | null;
  overrunHours: number;
  progressPercent: number;
  completionRate: number;
}

interface WorkspaceCountdownItemPacket extends RowDataPacket {
  countdownId: string;
  carId: string;
  unitName: string;
  divisionId: number | null;
  divisionName: string | null;
  panelId: number | null;
  panelName: string | null;
  sectionName: string | null;
  taskCategory: string;
  jobTypeId: string | null;
  jobTypeName: string | null;
  targetHoursRevised: number;
  totalActualHours: number;
  remainingHours: number;
  actualProgressPercent: number;
  status: string;
  deadlineDate: string | null;
  isOverdue: number | boolean;
}

interface BomPanelRow extends RowDataPacket {
  panelId: number;
  category: string | null;
  section: string | null;
  partName: string | null;
  divisionId: number | null;
  divisionName: string | null;
  isLocked: number | null;
  lockUpdatedAt: string | null;
  hasInstalled: number | null;
  progressPercent: number | null;
  remainingHours: number | null;
  stockStatus: "IN_STORAGE" | "RETRIEVED" | "INSTALLED" | "LOST" | null;
  conditionType: "BARU" | "RESTORE" | "BEKAS" | null;
  locationName: string | null;
  locationDetail: string | null;
  takenByName: string | null;
  dateOut: string | null;
  jobStatus: "PLAN" | "PROSES" | "QC_READY" | "DONE" | null;
  qcLastStatus: "LOLOS" | "TIDAK_LOLOS" | null;
  deadlineDate: string | null;
  countRevisi: number | null;
  activeCountdownId: string | null;
  activeJobName: string | null;
  activeTargetHours: number | null;
  currentDivisionName: string | null;
}

interface BomActualRow extends RowDataPacket {
  panelId: number;
  actualId: string;
}

interface BomReadyStockRow extends RowDataPacket {
  stockCardId: string;
  partName: string;
  locationLabel: string | null;
  entryNo: number | null;
}

interface BomInventoryPositionRow extends RowDataPacket {
  panelId: number;
  balanceId: string | null;
  currentPosition: number;
  locationName: string | null;
  locationType: string | null;
  conditionCode: string | null;
  custodianName: string | null;
  stockCardId: string | null;
  entryNo: number | null;
}

interface BomTransferRow extends RowDataPacket {
  transactionId: string;
  itemName: string;
  sourceUnitName: string | null;
}

interface BomPrRow extends RowDataPacket {
  prId: string;
  prNumber: string;
  itemName: string;
  itemStatus: string | null;
}

interface BomVendorRow extends RowDataPacket {
  wovId: string;
  wovNumber: string;
  itemName: string;
  status: string | null;
}

interface BomTimelineRow extends RowDataPacket {
  countdownId: string;
  panelId: number;
  occurredAt: string | null;
  jobName: string | null;
  jobDescription: string | null;
  employeeName: string | null;
  targetHours: number | null;
  statusLabel: string | null;
  progressPercent: number | null;
}

interface BomPhotoSlotRow extends RowDataPacket {
  panelId: number;
  slot: UnitBomPhotoSlot;
  photoCount: number | null;
  latestPhotoUrl: string | null;
  latestPhotoAt: string | null;
}

interface UnitPanelRow extends RowDataPacket {
  id: number;
  carId: string;
  componentId: number | null;
  catalogPanelId: number | null;
  code: string | null;
  aliasName: string | null;
  partNumber: string | null;
  sourcePart: "CATALOG" | "ADDITIONAL" | null;
  initialCondition: string | null;
  currentStatus: string | null;
  operationalStatus: "MENUNGGU" | "PROSES" | "SELESAI" | null;
  progressPercent: number | string | null;
  location: string | null;
  notes: string | null;
  totalJobdesc: number | string | null;
  totalHours: number | string | null;
  totalActualHours?: number | string | null;
  remainingHours: number | string | null;
  parentId: number | null;
  sourceGeneralId: number | null;
  section: string;
  name: string;
  category: string | null;
  isActive: number | boolean | null;
  sortOrder: number | null;
  qty: number | string | null;
  defaultLocationType: "GUDANG" | "WORKSHOP" | "UNIT" | null;
  defaultStockStatus: "IN_STORAGE" | "RETRIEVED" | "INSTALLED" | "LOST" | null;
  defaultConditionType: "BARU" | "RESTORE" | "BEKAS" | null;
  countdownUsageCount: number | null;
  statusUsageCount: number | null;
  childCount: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

interface UnitPanelGeneralRow extends RowDataPacket {
  id: number;
  parentId: number | null;
  section: string;
  name: string;
  category: string | null;
  isActive: number | boolean | null;
  sortOrder: number | null;
  defaultDivisionId: number | null;
  childCount: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

interface UnitPanelImageRow extends RowDataPacket {
  id: number;
  partId: number;
  fileUrl: string;
  caption: string | null;
  sortOrder: number;
  createdAt: string | null;
}

interface UnitPanelActivityRow extends RowDataPacket {
  type: UnitPanelActivity["type"];
  id: string;
  title: string | null;
  status: string | null;
  date: string | null;
  url: string | null;
  targetHours: number | string | null;
  remainingHours: number | string | null;
  progressPercent: number | string | null;
  woNumber?: string | null;
  unitName?: string | null;
  carId?: string | null;
  divisionId?: number | null;
  divisionName?: string | null;
  picPlan?: string | null;
  picName?: string | null;
  sectionName?: string | null;
  panelName?: string | null;
  jobTypeName?: string | null;
  temuanAwal?: string | null;
  keterangan?: string | null;
  totalActualHours?: number | string | null;
  deadlineDate?: string | null;
  isOverdue?: number | boolean | null;
  requestDate?: string | null;
  fromDivisionName?: string | null;
  toDivisionName?: string | null;
  jobDetail?: string | null;
  estimatedHours?: number | string | null;
  isPriority?: number | boolean | null;
  linkedCountdownId?: string | null;
  agingHours?: number | string | null;
  agingScore?: number | string | null;
  prNumber?: string | null;
  requestedByName?: string | null;
  accTracking?: string | null;
  totalItems?: number | string | null;
  itemSummary?: string | null;
  vendorSummary?: string | null;
  agingDays?: number | string | null;
  riskScore?: number | string | null;
  wovNumber?: string | null;
  vendorName?: string | null;
  itemName?: string | null;
  targetDateReturn?: string | null;
  qcStatus?: string | null;
}

interface UnitPanelReferenceOptionRow extends RowDataPacket {
  value: string | number;
  label: string;
  carId?: string | null;
  section?: string | null;
  category?: string | null;
  code?: string | null;
  parentId?: number | null;
  parentName?: string | null;
  parentCode?: string | null;
  divisionId?: number | null;
  divisionName?: string | null;
  divisionParentId?: number | null;
  divisionParentName?: string | null;
  divisionParentCode?: string | null;
}

interface MasterPanelInventorySchemaRow extends RowDataPacket {
  columnName: string;
}

interface MasterPanelInventorySchema {
  hasQty: boolean;
  hasParent: boolean;
}

function mapTinyIntBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function mapNullableTinyIntBoolean(value: unknown): boolean | null {
  return value === null || value === undefined ? null : mapTinyIntBoolean(value);
}

function mapUnitPanelReference(row: UnitPanelReferenceOptionRow) {
  return {
    label: String(row.label ?? ""),
    value: String(row.value ?? ""),
    code: row.code ?? null,
    carId: row.carId ?? null,
    section: row.section ?? null,
    category: row.category ?? null,
    parentId: row.parentId === undefined || row.parentId === null ? null : Number(row.parentId),
    parentName: row.parentName ?? null,
    parentCode: row.parentCode ?? null,
    divisionId: row.divisionId === undefined || row.divisionId === null ? null : Number(row.divisionId),
    divisionName: row.divisionName ?? null,
    divisionParentId: row.divisionParentId === undefined || row.divisionParentId === null ? null : Number(row.divisionParentId),
    divisionParentName: row.divisionParentName ?? null,
    divisionParentCode: row.divisionParentCode ?? null,
  };
}

export interface UnitBoardListPayload {
  rows: UnitBoardRow[];
  total: number;
}

interface ScopeParams {
  employeeId: string;
  scope: AuthScope;
}

interface GeneralUnitPanelSearchParams extends ScopeParams {
  q?: string;
  nodeType?: "PANEL" | "PART";
  limit?: number;
}

interface FindUnitsParams extends ScopeParams {
  query: UnitGridQuery;
}

interface CreateUnitParams {
  actorId: string;
  input: CreateUnitRequest;
}

interface UpdateUnitParams {
  actorId: string;
  unitId: string;
  input: UpdateUnitRequest;
}

interface DeleteUnitParams {
  actorId: string;
  unitId: string;
}

interface UnitDependencySummary {
  tableName: string;
  total: number;
}

interface BomFlatPart {
  panelId: number;
  category: string;
  section: string;
  label: string;
  physicalStatus: UnitBomPhysicalStatus;
  divisionId: number | null;
  divisionName: string | null;
  progressPercent: number;
  remainingHours: number;
  actualId: string | null;
  logisticStatus: UnitBomLogisticStatus | null;
  logisticReference: string | null;
  logisticPath: string | null;
  stockStatus: "IN_STORAGE" | "RETRIEVED" | "INSTALLED" | "LOST" | null;
  conditionType: "BARU" | "RESTORE" | "BEKAS" | null;
  locationName: string | null;
  locationDetail: string | null;
  takenByName: string | null;
  dateOut: string | null;
  jobStatus: "PLAN" | "PROSES" | "QC_READY" | "DONE" | null;
  qcLastStatus: "LOLOS" | "TIDAK_LOLOS" | null;
  deadlineDate: string | null;
  countRevisi: number | null;
  activeCountdownId: string | null;
  activeJobName: string | null;
  activeTargetHours: number | null;
  isLocked: boolean;
  currentDivisionName: string | null;
  detail: UnitBomPartDetail;
}

function buildScopeWhereClause(
  scope: AuthScope,
  employeeId: string,
  params: unknown[],
): string {
  if (scope.canViewAllUnits) {
    return "";
  }

  const clauses: string[] = [];

  if (scope.canViewAssignedUnits) {
    clauses.push(
      `EXISTS (
        SELECT 1
        FROM car_project_assignment cpa_scope
        WHERE cpa_scope.car_id = ub.unitId
          AND cpa_scope.ended_at IS NULL
          AND (
            cpa_scope.kp_id = ?
            OR cpa_scope.advisor_id = ?
            OR cpa_scope.kd_id = ?
          )
      )`,
    );
    params.push(employeeId, employeeId, employeeId);
  }

  if (scope.divisionIds.length > 0) {
    params.push(...scope.divisionIds);
    clauses.push(
      `EXISTS (
        SELECT 1
        FROM sm_jobdesc_countdown cd_scope
        WHERE cd_scope.car_id = ub.unitId
          AND cd_scope.division_id IN (${scope.divisionIds.map(() => "?").join(", ")})
      )`,
    );
  }

  if (clauses.length === 0) {
    return "1 = 0";
  }

  return `(${clauses.join(" OR ")})`;
}

function buildFilterClauses(query: UnitGridQuery, params: unknown[]): string[] {
  const clauses: string[] = [];
  if (!query.filters.some(filter => filter.field === "unitType")) clauses.push("ub.unitType = 'PHYSICAL'");

  if (query.search) {
    const value = `%${query.search}%`;
    clauses.push(
      `(
        ub.unitId LIKE ?
        OR ub.unitName LIKE ?
        OR COALESCE(ub.customerName, '') LIKE ?
        OR COALESCE(ub.plateNumber, '') LIKE ?
        OR COALESCE(ub.policeNumber, '') LIKE ?
        OR COALESCE(ub.kpName, '') LIKE ?
        OR COALESCE(ub.advisorName, '') LIKE ?
      )`,
    );
    params.push(value, value, value, value, value, value, value);
  }

  for (const filter of query.filters) {
    if (filter.field === "unitType") {
      clauses.push("ub.unitType = ?");
      params.push(filter.value);
      continue;
    }
    if (filter.field === "riskLevel") {
      clauses.push("ub.riskLevel = ?");
      params.push(filter.value);
      continue;
    }

    if (filter.field === "status") {
      clauses.push("ub.status = ?");
      params.push(filter.value);
    }
  }

  return clauses;
}

function buildOrderBy(sortBy: UnitGridQuery["sortBy"], direction: "asc" | "desc"): string {
  const columnMap: Record<UnitGridQuery["sortBy"], string> = {
    targetDeliveryDate: "ub.targetDelivery",
    unitName: "ub.unitName",
    customerName: "ub.customerName",
    etaDate: "ub.etaDate",
    riskLevel:
      "CASE ub.riskLevel WHEN 'RED' THEN 4 WHEN 'ORANGE' THEN 3 WHEN 'YELLOW' THEN 2 WHEN 'GREEN' THEN 1 ELSE 0 END",
    progressPercent: "ub.progressPercent",
    remainingHours: "ub.remainingHours",
    woOpenCount: "ub.woOpenCount",
    issueOpenCount: "ub.issueOpenCount",
    status: "ub.status",
  };

  return `${columnMap[sortBy]} ${direction.toUpperCase()}, ub.unitName ASC`;
}

function normalizePartKey(value: string | null | undefined): string {
  return String(value ?? "")
    .trim()
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

function toNullableText(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function normalizeUnitPanelInventoryInput<T extends CreateUnitPanelRequest | UpdateUnitPanelRequest>(input: T): T {
  const nextStatus =
    input.defaultLocationType === "UNIT"
      ? "INSTALLED"
      : input.defaultLocationType === "GUDANG"
        ? "IN_STORAGE"
        : input.defaultStockStatus;
  if (nextStatus === input.defaultStockStatus) {
    return input;
  }
  return { ...input, defaultStockStatus: nextStatus };
}

function masterPanelLocationSql(alias = "mp"): string {
  return `CASE WHEN UPPER(COALESCE(${alias}.location, 'UNIT')) IN ('GUDANG', 'WORKSHOP', 'UNIT') THEN UPPER(COALESCE(${alias}.location, 'UNIT')) ELSE 'UNIT' END`;
}

function masterPanelStockStatusSql(alias = "mp"): string {
  return `CASE UPPER(COALESCE(${alias}.current_status, 'INSTALLED')) WHEN 'AVAILABLE' THEN 'IN_STORAGE' WHEN 'NOT_AVAILABLE' THEN 'LOST' WHEN 'IN_STORAGE' THEN 'IN_STORAGE' WHEN 'RETRIEVED' THEN 'RETRIEVED' WHEN 'LOST' THEN 'LOST' ELSE 'INSTALLED' END`;
}

function masterPanelConditionSql(alias = "mp"): string {
  return `CASE UPPER(COALESCE(${alias}.initial_condition, 'BEKAS')) WHEN 'BARU' THEN 'BARU' WHEN 'RESTORE' THEN 'RESTORE' ELSE 'BEKAS' END`;
}

function mapUnitPanelRecord(row: UnitPanelRow): UnitPanelRecord {
  return {
    id: Number(row.id),
    carId: row.carId,
    componentId: row.componentId == null ? null : Number(row.componentId),
    catalogPanelId: row.catalogPanelId == null ? null : Number(row.catalogPanelId),
    code: toNullableText(row.code),
    aliasName: toNullableText(row.aliasName),
    partNumber: toNullableText(row.partNumber),
    sourcePart: row.sourcePart === "CATALOG" || row.sourcePart === "ADDITIONAL" ? row.sourcePart : null,
    initialCondition: toNullableText(row.initialCondition),
    currentStatus: toNullableText(row.currentStatus),
    operationalStatus: row.operationalStatus === "PROSES" || row.operationalStatus === "SELESAI" || row.operationalStatus === "MENUNGGU"
      ? row.operationalStatus
      : "MENUNGGU",
    progressPercent: Math.max(0, Math.min(100, Number(row.progressPercent ?? 0))),
    location: toNullableText(row.location),
    notes: toNullableText(row.notes),
    notesVersion: createHash("sha256").update(JSON.stringify(row.notes ?? null)).digest("hex"),
    surveyVersion: createHash("sha256").update(JSON.stringify([row.notes ?? null, toNullableText(row.partNumber), Number(row.qty ?? 1), toNullableText(row.initialCondition), toNullableText(row.currentStatus)])).digest("hex"),
    totalJobdesc: Number(row.totalJobdesc ?? 0),
    totalHours: Number(row.totalHours ?? 0),
    totalActualHours: Number(row.totalActualHours ?? 0),
    remainingHours: Number(row.remainingHours ?? 0),
    sourceGeneralId: null,
    parentId: row.parentId === null || row.parentId === undefined ? null : Number(row.parentId),
    nodeType: row.parentId === null || row.parentId === undefined ? "PANEL" : "PART",
    section: row.section,
    name: row.name,
    category: toNullableText(row.category),
    isActive: row.isActive === 1 || row.isActive === true || String(row.isActive) === "1",
    sortOrder: Number(row.sortOrder ?? 0),
    qty: Number(row.qty ?? 1),
    defaultLocationType: row.defaultLocationType ?? "UNIT",
    defaultStockStatus: row.defaultStockStatus ?? "INSTALLED",
    defaultConditionType: row.defaultConditionType ?? "BEKAS",
    countdownUsageCount: Number(row.countdownUsageCount ?? 0),
    statusUsageCount: Number(row.statusUsageCount ?? 0),
    childCount: Number(row.childCount ?? 0),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    children: [],
  };
}

function mapUnitPanelGeneralRecord(row: UnitPanelGeneralRow): UnitPanelGeneralRecord {
  return {
    id: Number(row.id),
    parentId: row.parentId === null ? null : Number(row.parentId),
    nodeType: row.parentId === null ? "PANEL" : "PART",
    section: row.section,
    name: row.name,
    category: toNullableText(row.category),
    isActive: mapTinyIntBoolean(row.isActive),
    sortOrder: Number(row.sortOrder ?? 0),
    defaultDivisionId: row.defaultDivisionId === null ? null : Number(row.defaultDivisionId),
    childCount: Number(row.childCount ?? 0),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    children: [],
  };
}

function buildUnitPanelGeneralTree(rows: UnitPanelGeneralRow[]): UnitPanelGeneralRecord[] {
  const recordMap = new Map<number, UnitPanelGeneralRecord>();
  for (const row of rows) {
    recordMap.set(Number(row.id), mapUnitPanelGeneralRecord(row));
  }

  const roots: UnitPanelGeneralRecord[] = [];
  for (const row of rows) {
    const record = recordMap.get(Number(row.id));
    if (!record) continue;
    if (row.parentId === null) {
      roots.push(record);
      continue;
    }
    const parent = recordMap.get(Number(row.parentId));
    if (parent) parent.children.push(record);
    else roots.push(record);
  }
  return roots;
}

function buildUnitPanelTree(rows: UnitPanelRow[]): UnitPanelRecord[] {
  const recordMap = new Map<number, UnitPanelRecord>();

  for (const row of rows) {
    recordMap.set(Number(row.id), mapUnitPanelRecord(row));
  }

  const roots: UnitPanelRecord[] = [];
  for (const row of rows) {
    const record = recordMap.get(Number(row.id));
    if (!record) {
      continue;
    }

    if (row.parentId === null) {
      roots.push(record);
      continue;
    }

    const parent = recordMap.get(Number(row.parentId));
    if (parent) {
      parent.children.push(record);
      continue;
    }

    roots.push(record);
  }

  return roots;
}

function humanizePrStatus(status: string | null): string {
  switch ((status ?? "").toUpperCase()) {
    case "ORDERED":
      return "Dipesan";
    case "ARRIVED":
      return "Tiba";
    case "HUNTING":
      return "Dicari";
    default:
      return "PR Aktif";
  }
}

function humanizeVendorStatus(status: string | null): string {
  switch ((status ?? "").toUpperCase()) {
    case "SENT":
      return "Dikirim";
    case "PROSES_VENDOR":
      return "Diproses Vendor";
    case "DONE_VENDOR":
      return "Selesai Vendor";
    case "REWORK_VENDOR":
      return "Rework Vendor";
    default:
      return "Vendor";
  }
}

function humanizeWorkStatus(status: string | null, progressPercent: number | null): string {
  const normalized = (status ?? "").toUpperCase();
  if (normalized === "DONE" || normalized === "DONE_QC" || Number(progressPercent ?? 0) >= 100) {
    return "Lolos QC";
  }

  if (normalized === "ONPROGRESS" || normalized === "PROSES") {
    return "Sedang Dikerjakan";
  }

  if (normalized === "CANCEL") {
    return "Dibatalkan";
  }

  return "Terjadwal";
}

function workStatusLabel(status: UnitBomPhysicalStatus): string {
  switch (status) {
    case "INSTALLED":
      return "Siap Dipasang";
    case "IN_DIVISION":
      return "Sedang Dikerjakan";
    case "DISASSEMBLED":
      return "Menunggu Tindak Lanjut";
    default:
      return "Belum Dicek";
  }
}

function resolvePhysicalStatus(row: BomPanelRow): UnitBomPhysicalStatus {
  if (Number(row.isLocked ?? 0) > 0 && row.divisionId !== null) {
    return "IN_DIVISION";
  }

  if (Number(row.hasInstalled ?? 0) > 0) {
    return "INSTALLED";
  }

  return "DISASSEMBLED";
}

function defaultPhotoSlots(rows: BomPhotoSlotRow[]): UnitBomPhotoSlotSummary[] {
  const bySlot = new Map<UnitBomPhotoSlot, BomPhotoSlotRow>();
  for (const row of rows) {
    bySlot.set(row.slot, row);
  }

  return [
    { slot: "BEFORE" as const, label: "Before" },
    { slot: "EVIDENCE" as const, label: "Evidence" },
    { slot: "AFTER" as const, label: "After" },
  ].map((slot) => {
    const row = bySlot.get(slot.slot);
    return {
      slot: slot.slot,
      label: slot.label,
      photoCount: Math.max(0, Number(row?.photoCount ?? 0)),
      latestPhotoUrl: row?.latestPhotoUrl ?? null,
      latestPhotoAt: row?.latestPhotoAt ?? null,
    };
  });
}

function buildTimeline(row: BomPanelRow, jobRows: BomTimelineRow[]): UnitBomTimelineItem[] {
  const events: UnitBomTimelineItem[] = [];
  if (row.divisionName) {
    events.push({
      countdownId: null,
      eventType: "HANDOVER",
      title: "Pendataan awal",
      description: `Didata untuk ${row.divisionName}`,
      occurredAt: row.lockUpdatedAt,
      actorName: null,
      statusLabel: Number(row.isLocked ?? 0) > 0 ? "Aktif" : null,
    });
  }

  for (const job of jobRows.slice(-6)) {
    const hours = Number(job.targetHours ?? 0);
    const hourText = hours > 0 ? ` (${hours.toFixed(hours % 1 === 0 ? 0 : 1)} jam)` : "";
    const actorName = job.employeeName?.trim() || null;
    const statusLabel = humanizeWorkStatus(job.statusLabel, job.progressPercent);
    events.push({
      countdownId: job.countdownId,
      eventType: "JOB_PLAN",
      title: job.jobName?.trim() || "Pekerjaan job plan",
      description: `${job.jobDescription?.trim() || "Pekerjaan panel"}${actorName ? ` oleh ${actorName}` : ""}${hourText} - ${statusLabel}`,
      occurredAt: job.occurredAt,
      actorName,
      statusLabel,
    });
  }

  if (Number(row.progressPercent ?? 0) >= 100) {
    events.push({
      countdownId: null,
      eventType: "QC",
      title: "Pemeriksaan akhir",
      description: "Progress part sudah selesai",
      occurredAt: null,
      actorName: null,
      statusLabel: "Selesai",
    });
  }

  return events;
}

function buildBomDocuments(options: {
  logisticStatus: UnitBomLogisticStatus | null;
  logisticReference: string | null;
  logisticPath: string | null;
}): UnitBomDocument[] {
  switch (options.logisticStatus) {
    case "READY_GUDANG":
      return [{
        documentType: "STOCK",
        title: "Stok Gudang",
        description: options.logisticReference ?? "Barang tersedia di gudang",
        statusLabel: "Ready",
        path: options.logisticPath,
      }];
    case "ORDER_PR":
      return [{
        documentType: "PR",
        title: "PR Logistik",
        description: options.logisticReference ?? "Menunggu proses pembelian",
        statusLabel: "PR Aktif",
        path: options.logisticPath,
      }];
    case "AT_VENDOR":
      return [{
        documentType: "WOV",
        title: "WO Vendor",
        description: options.logisticReference ?? "Sedang diproses vendor",
        statusLabel: "Vendor",
        path: options.logisticPath,
      }];
    case "CANNIBALIZED":
      return [{
        documentType: "TRANSFER",
        title: "Pemakaian Sementara",
        description: options.logisticReference ?? "Part dipakai sementara dari unit lain",
        statusLabel: "Transfer",
        path: options.logisticPath,
      }];
    default:
      return [];
  }
}

function buildBomTree(parts: BomFlatPart[]): UnitBomWorkspace["tree"] {
  const categoryMap = new Map<string, BomFlatPart[]>();
  for (const part of parts) {
    const bucket = categoryMap.get(part.category) ?? [];
    bucket.push(part);
    categoryMap.set(part.category, bucket);
  }

  return [...categoryMap.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([category, categoryParts]) => {
      const sectionMap = new Map<string, BomFlatPart[]>();
      for (const part of categoryParts) {
        const bucket = sectionMap.get(part.section) ?? [];
        bucket.push(part);
        sectionMap.set(part.section, bucket);
      }

      const sectionNodes: UnitBomNode[] = [...sectionMap.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([section, sectionParts]) => {
          const sortedParts = [...sectionParts].sort((left, right) => left.label.localeCompare(right.label));
          const sectionProgress =
            sortedParts.length > 0
              ? sortedParts.reduce((total, row) => total + row.progressPercent, 0) / sortedParts.length
              : 0;
          const sectionRemaining = sortedParts.reduce((total, row) => total + row.remainingHours, 0);

          return {
            nodeId: `section:${category}:${section}`,
            nodeType: "SECTION",
            label: section,
            category,
            section,
            panelId: null,
            physicalStatus: null,
            divisionId: null,
            divisionName: null,
            progressPercent: Number(sectionProgress.toFixed(2)),
            remainingHours: Number(sectionRemaining.toFixed(2)),
            actualId: null,
            logisticStatus: null,
            logisticReference: null,
            logisticPath: null,
            children: sortedParts.map((part) => ({
              nodeId: `part:${part.panelId}`,
              nodeType: "PART",
              label: part.label,
              category: part.category,
              section: part.section,
              panelId: part.panelId,
              physicalStatus: part.physicalStatus,
              divisionId: part.divisionId,
              divisionName: part.divisionName,
              progressPercent: Number(part.progressPercent.toFixed(2)),
              remainingHours: Number(part.remainingHours.toFixed(2)),
              actualId: part.actualId,
              logisticStatus: part.logisticStatus,
              logisticReference: part.logisticReference,
              logisticPath: part.logisticPath,
              stockStatus: part.stockStatus,
              conditionType: part.conditionType,
              locationName: part.locationName,
              locationDetail: part.locationDetail,
              takenByName: part.takenByName,
              dateOut: part.dateOut,
              jobStatus: part.jobStatus,
              qcLastStatus: part.qcLastStatus,
              deadlineDate: part.deadlineDate,
              countRevisi: part.countRevisi,
              activeCountdownId: part.activeCountdownId,
              activeJobName: part.activeJobName,
              activeTargetHours: part.activeTargetHours,
              isLocked: part.isLocked,
              currentDivisionName: part.currentDivisionName,
              detail: part.detail,
              children: [],
            })),
          };
        });

      const categoryProgress =
        categoryParts.length > 0
          ? categoryParts.reduce((total, row) => total + row.progressPercent, 0) / categoryParts.length
          : 0;
      const categoryRemaining = categoryParts.reduce((total, row) => total + row.remainingHours, 0);

      return {
        nodeId: `category:${category}`,
        nodeType: "CATEGORY",
        label: category,
        category,
        section: null,
        panelId: null,
        physicalStatus: null,
        divisionId: null,
        divisionName: null,
        progressPercent: Number(categoryProgress.toFixed(2)),
        remainingHours: Number(categoryRemaining.toFixed(2)),
        actualId: null,
        logisticStatus: null,
        logisticReference: null,
        logisticPath: null,
        children: sectionNodes,
      } satisfies UnitBomNode;
    });
}

function unitBoardBaseSql(): string {
  return `
    SELECT
      c.id AS unitId,
      c.unit_type AS unitType,
      c.unit_name AS unitName,
      c.vin_number AS plateNumber,
      c.police_number AS policeNumber,
      c.customer_name AS customerName,
      c.vehicle_year AS vehicleYear,
      c.engine_number AS engineNumber,
      c.vehicle_color AS vehicleColor,
      c.vehicle_notes AS vehicleNotes,
      c.has_bpkb AS hasBpkb,
      c.has_stnk AS hasStnk,
      DATE_FORMAT(c.stnk_tax_due_date, '%Y-%m-%d') AS stnkTaxDueDate,
      DATE_FORMAT(c.bpkb_tax_due_date, '%Y-%m-%d') AS bpkbTaxDueDate,
      c.restoration_type AS restorationType,
      COALESCE(c.is_margin, 1) AS isMargin,
      DATE_FORMAT(c.incoming_date, '%Y-%m-%d') AS incomingDate,
      DATE_FORMAT(c.contract_delivery_date, '%Y-%m-%d') AS targetTdAwal,
      DATE_FORMAT(c.revision_contract, '%Y-%m-%d') AS targetTdCoo,
      DATE_FORMAT(c.target_delivery_date, '%Y-%m-%d') AS targetDelivery,
      DATE_FORMAT(c.delivered_at, '%Y-%m-%d %H:%i:%s') AS deliveredAt,
      cpa.kp_id AS kpId,
      cpa.kd_id AS kdId,
      COALESCE(kp.full_name, '-') AS kpName,
      kd.full_name AS kdName,
      COALESCE(advisor.full_name, '-') AS advisorName,
      CASE
        WHEN c.unit_type = 'VIRTUAL' THEN NULL
        WHEN UPPER(COALESCE(c.status, '')) = 'DONE'
          THEN DATE_FORMAT(COALESCE(c.target_delivery_date, c.revision_contract, c.contract_delivery_date), '%Y-%m-%d')
        WHEN cd.remainingHours > 0
          THEN DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL CEIL(cd.remainingHours / 8) DAY), '%Y-%m-%d')
        ELSE DATE_FORMAT(COALESCE(c.target_delivery_date, c.revision_contract, c.contract_delivery_date), '%Y-%m-%d')
      END AS etaDate,
      CASE
        WHEN c.unit_type = 'VIRTUAL' THEN 'UNKNOWN'
        WHEN UPPER(COALESCE(c.status, '')) = 'DONE' THEN 'DELIVERED'
        WHEN COALESCE(c.target_delivery_date, c.revision_contract, c.contract_delivery_date) IS NULL THEN 'UNKNOWN'
        WHEN COALESCE(c.target_delivery_date, c.revision_contract, c.contract_delivery_date) < CURDATE() THEN 'RED'
        WHEN DATEDIFF(COALESCE(c.target_delivery_date, c.revision_contract, c.contract_delivery_date), CURDATE()) <= 2 THEN 'ORANGE'
        WHEN COALESCE(cd.progressPercent, 0) >= 85 THEN 'GREEN'
        ELSE 'YELLOW'
      END AS riskLevel,
      ROUND(COALESCE(cd.progressPercent, 0), 2) AS progressPercent,
      ROUND(COALESCE(cd.remainingHours, 0), 2) AS remainingHours,
      COALESCE(wo.openCount, 0) AS woOpenCount,
      0 AS prOpenCount,
      COALESCE(qc.notPassCount, 0) AS qcIssueOpenCount,
      COALESCE(li.openCount, 0) AS issueOpenCount,
      CASE
        WHEN c.status = 'DONE' THEN 'DONE'
        WHEN c.status = 'HOLD' THEN 'HOLD'
        WHEN COALESCE(cd.total, 0) > 0 THEN 'ON_PROGRESS'
        ELSE 'PLAN'
      END AS status
    FROM cars c
    LEFT JOIN (
      SELECT
        car_id,
        MAX(kp_id) AS kp_id,
        MAX(advisor_id) AS advisor_id,
        MAX(kd_id) AS kd_id
      FROM car_project_assignment
      WHERE ended_at IS NULL
      GROUP BY car_id
    ) cpa ON cpa.car_id = c.id
    LEFT JOIN sm_employee kp ON kp.employee_id = cpa.kp_id
    LEFT JOIN sm_employee kd ON kd.employee_id = cpa.kd_id
    LEFT JOIN sm_employee advisor ON advisor.employee_id = cpa.advisor_id
    LEFT JOIN (
      SELECT
        car_id,
        COUNT(*) AS total,
        AVG(actual_progress_percent) AS progressPercent,
        SUM(COALESCE(remaining_hours, 0)) AS remainingHours
      FROM sm_jobdesc_countdown
      GROUP BY car_id
    ) cd ON cd.car_id = c.id
    LEFT JOIN (
      SELECT
        car_id,
        SUM(CASE WHEN status IN ('SUBMITTED', 'APPROVED') THEN 1 ELSE 0 END) AS openCount
      FROM sm_jobdesc_wo
      GROUP BY car_id
    ) wo ON wo.car_id = c.id
    LEFT JOIN (
      SELECT
        cd.car_id,
        SUM(CASE WHEN qc.result_status = 'TIDAK_LOLOS' THEN 1 ELSE 0 END) AS notPassCount
      FROM sm_qc_inspections qc
      JOIN sm_jobdesc_countdown cd ON cd.id = qc.core_id
      GROUP BY cd.car_id
    ) qc ON qc.car_id = c.id
    LEFT JOIN (
      SELECT
        wl.car_id,
        SUM(CASE WHEN wli.is_resolved = 0 THEN 1 ELSE 0 END) AS openCount
      FROM sm_work_ledger_issues wli
      JOIN sm_work_ledger wl ON wl.id = wli.ledger_id
      GROUP BY wl.car_id
    ) li ON li.car_id = c.id
  `;
}

function mapUnitBoardRow(row: UnitBoardRowPacket): UnitBoardRow {
  return {
    unitId: row.unitId,
    unitType: row.unitType ?? "PHYSICAL",
    unitName: row.unitName,
    plateNumber: row.plateNumber,
    policeNumber: row.policeNumber,
    customerName: row.customerName,
    vehicleYear: row.vehicleYear === null ? null : Number(row.vehicleYear),
    engineNumber: row.engineNumber,
    vehicleColor: row.vehicleColor,
    vehicleNotes: row.vehicleNotes,
    hasBpkb: mapNullableTinyIntBoolean(row.hasBpkb),
    hasStnk: mapNullableTinyIntBoolean(row.hasStnk),
    stnkTaxDueDate: row.stnkTaxDueDate,
    bpkbTaxDueDate: row.bpkbTaxDueDate,
    restorationType: row.restorationType === "FULL_RESTORATION" || row.restorationType === "PARTIAL_RESTORATION" ? row.restorationType : null,
    isMargin: mapTinyIntBoolean(row.isMargin),
    incomingDate: row.incomingDate,
    targetTdAwal: row.targetTdAwal,
    targetTdCoo: row.targetTdCoo,
    targetDelivery: row.targetDelivery,
    deliveredAt: row.deliveredAt,
    kpId: row.kpId,
    kdId: row.kdId,
    kpName: row.kpName,
    kdName: row.kdName,
    advisorName: row.advisorName,
    targetDeliveryDate: row.targetDelivery,
    etaDate: row.etaDate,
    riskLevel: row.riskLevel,
    progressPercent: Number(row.progressPercent ?? 0),
    remainingHours: Number(row.remainingHours ?? 0),
    woOpenCount: Number(row.woOpenCount ?? 0),
    prOpenCount: Number(row.prOpenCount ?? 0),
    qcIssueOpenCount: Number(row.qcIssueOpenCount ?? 0),
    issueOpenCount: Number(row.issueOpenCount ?? 0),
    status: row.status === "PLAN" || row.status === "ON_PROGRESS" || row.status === "HOLD" || row.status === "DONE"
      ? row.status
      : "ON_PROGRESS",
  };
}

function mapUnitReferenceOption(row: UnitReferenceOptionPacket): UnitReferenceOption {
  return { value: String(row.value), label: String(row.label) };
}

function mapUnitMediaFolder(row: UnitMediaFolderPacket): UnitMediaFolder {
  return { id: row.id, name: row.name, sortOrder: Number(row.sortOrder ?? 0) };
}

function mapUnitMedia(row: UnitMediaPacket): UnitMedia {
  return {
    id: row.id,
    folderId: row.folderId,
    folderName: row.folderName,
    mediaType: row.mediaType,
    source: row.source,
    mediaUrl: row.mediaUrl,
    caption: row.caption,
    isCover: mapTinyIntBoolean(row.isCover),
    createdAt: row.createdAt,
  };
}

function toUnitIdFragment(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
}

function defaultUnitId(): string {
  return randomUUID();
}

function defaultOwnerSlug(ownerName: string): string {
  return toUnitIdFragment(ownerName).toLowerCase().slice(0, 108) || "customer";
}

const DEFAULT_UNIT_MEDIA_FOLDERS = [
  "Kedatangan Unit",
  "Kedatangan Customer",
  "Lainnya",
] as const;

function getUnitDeleteDependencyTables(env: ApiEnv): readonly string[] {
  return [
  "car_project_assignment",
  "master_panels",
  "planning_target_divisions",
  "sm_bubut_invoice",
  "sm_car_panel_status",
  "sm_issue_log",
  "sm_jobdesc_countdown",
  "sm_jobdesc_countdown_detail",
  "sm_jobdesc_wo",
  "sm_qc_final_approvals",
  "sm_unit_budgets",
  "sm_weekly_plan_units",
  "sm_wo_vendor",
  "sm_work_ledger",
  "summary_division_monitoring",
  `${env.PURCHASE_DB_NAME}.pur_pr_header`,
  `${env.PURCHASE_DB_NAME}.vnd_wo_vendor`,
  `${env.WAREHOUSE_DB_NAME}.wh_material_usage`,
  `${env.WAREHOUSE_DB_NAME}.wh_stock_card`,
  `${env.WAREHOUSE_DB_NAME}.wh_transactions`,
] as const;
}

export class UnitsRepository {
  private readonly env: ApiEnv;
  private readonly purchaseDb: string;
  private readonly warehouseDb: string;
  private readonly clientDb: string;
  private masterPanelInventorySchemaPromise: Promise<MasterPanelInventorySchema> | null = null;

  constructor(
    private readonly poolFactory: () => Pool = getMySqlPool,
    env: ApiEnv = getApiEnv(),
  ) {
    this.env = env;
    this.purchaseDb = this.env.PURCHASE_DB_NAME;
    this.warehouseDb = this.env.WAREHOUSE_DB_NAME;
    this.clientDb = this.env.CLIENT_DB_NAME;
  }

  private async resolveUnitId(connection: PoolConnection, input: CreateUnitRequest): Promise<string> {
    const requested = input.unitType === "VIRTUAL" ? input.unitId?.trim() : undefined;
    if (requested) {
      const [rows] = await connection.query<RowDataPacket[]>(
        "SELECT id FROM cars WHERE id = ? LIMIT 1 FOR UPDATE",
        [requested],
      );
      if (rows.length > 0) throw new Error("UNIT_ALREADY_EXISTS");
      return requested;
    }

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = defaultUnitId();
      const [rows] = await connection.query<RowDataPacket[]>(
        "SELECT id FROM cars WHERE id = ? LIMIT 1 FOR UPDATE",
        [candidate],
      );
      if (rows.length === 0) return candidate;
    }
    throw new Error("UNIT_ID_GENERATION_FAILED");
  }

  private async findOrCreatePortalAccount(
    connection: PoolConnection,
    customerName: string | null,
  ): Promise<{ id: string; ownerName: string } | null> {
    if (!customerName) return null;
    const accounts = qualifyTable(this.clientDb, "sm_portal_accounts");
    const [existing] = await connection.query<RowDataPacket[]>(
      `SELECT id, owner_name AS ownerName FROM ${accounts} WHERE LOWER(owner_name) = LOWER(?) ORDER BY id LIMIT 2 FOR UPDATE`,
      [customerName],
    );
    if (existing.length > 1) throw new Error("UNIT_CUSTOMER_AMBIGUOUS");
    if (existing[0]) {
      return { id: String(existing[0].id), ownerName: String(existing[0].ownerName) };
    }

    const ownerSlugBase = defaultOwnerSlug(customerName);
    let ownerSlug = ownerSlugBase;
    let foundAvailableSlug = false;
    for (let index = 1; index <= 99; index += 1) {
      ownerSlug = index === 1
        ? ownerSlugBase
        : `${ownerSlugBase.slice(0, 108 - String(index).length)}-${index}`;
      const [slugRows] = await connection.query<RowDataPacket[]>(
        `SELECT id FROM ${accounts} WHERE owner_slug = ? LIMIT 1 FOR UPDATE`,
        [ownerSlug],
      );
      if (slugRows.length === 0) {
        foundAvailableSlug = true;
        break;
      }
    }
    if (!foundAvailableSlug) throw new Error("CUSTOMER_SLUG_GENERATION_FAILED");

    const id = randomUUID();
    const disabledAccessHash = createHash("sha256").update(randomUUID()).digest("hex");
    await connection.execute(
      `INSERT INTO ${accounts} (id, owner_slug, owner_name, access_code_hash, is_active) VALUES (?, ?, ?, ?, 0)`,
      [id, ownerSlug, customerName, disabledAccessHash],
    );
    return { id, ownerName: customerName };
  }

  private async ensureUnitAssignment(
    connection: PoolConnection,
    input: { carId: string; kpId: string; kdId: string | null; actorId: string },
  ): Promise<void> {
    const [activeRows] = await connection.query<RowDataPacket[]>(
      `SELECT id, kp_id AS kpId, advisor_id AS advisorId, kd_id AS kdId
       FROM car_project_assignment
       WHERE car_id = ? AND ended_at IS NULL
       ORDER BY assigned_at DESC
       LIMIT 1
       FOR UPDATE`,
      [input.carId],
    );
    const active = activeRows[0];
    const advisorId = input.kdId
      ? (active?.advisorId ? String(active.advisorId) : await this.findDefaultQaId(connection))
      : null;
    if (
      active &&
      String(active.kpId ?? "") === input.kpId &&
      String(active.kdId ?? "") === String(input.kdId ?? "") &&
      String(active.advisorId ?? "") === String(advisorId ?? "")
    ) {
      return;
    }

    await connection.execute(
      "UPDATE car_project_assignment SET ended_at = CURRENT_TIMESTAMP WHERE car_id = ? AND ended_at IS NULL",
      [input.carId],
    );
    await connection.execute(
      `INSERT INTO car_project_assignment (id, car_id, kp_id, advisor_id, kd_id, assigned_by, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), input.carId, input.kpId, advisorId, input.kdId, input.actorId, "Assignment unit"],
    );
  }

  private async findDefaultQaId(connection: Pick<PoolConnection, "query">): Promise<string | null> {
    const [rows] = await connection.query<RowDataPacket[]>(
      `SELECT e.employee_id AS employeeId
       FROM sm_employee e
       JOIN sm_role r ON r.id = e.role_id
       WHERE e.is_active = 1 AND r.role_name IN ('qa', 'advisor')
       ORDER BY e.employee_id ASC
       LIMIT 1`,
    );
    return rows[0]?.employeeId ? String(rows[0].employeeId) : null;
  }

  private async ensureDefaultMediaFolders(connection: PoolConnection, carId: string, actorId: string): Promise<void> {
    for (const [sortOrder, name] of DEFAULT_UNIT_MEDIA_FOLDERS.entries()) {
      await connection.execute(
        "INSERT IGNORE INTO sm_unit_media_folders (id, car_id, name, sort_order, created_by) VALUES (?, ?, ?, ?, ?)",
        [randomUUID(), carId, name, sortOrder, actorId],
      );
    }
  }

  private async getMasterPanelInventorySchema(pool: Pick<Pool, "query">): Promise<MasterPanelInventorySchema> {
    if (!this.masterPanelInventorySchemaPromise) {
      this.masterPanelInventorySchemaPromise = pool
        .query<MasterPanelInventorySchemaRow[]>(
          `
            SELECT column_name AS columnName
            FROM information_schema.columns
            WHERE table_schema = DATABASE()
              AND table_name = 'master_panels'
              AND column_name IN (
                'qty', 'parent_id'
              )
          `,
        )
        .then(([rows]) => {
          const columns = new Set(rows.map((row) => row.columnName));
          return {
            hasQty: columns.has("qty"),
            hasParent: columns.has("parent_id"),
          };
        });
    }

    return this.masterPanelInventorySchemaPromise;
  }

  private async findUnitBoardRowById(unitId: string): Promise<UnitBoardRow | null> {
    const pool = this.poolFactory();
    const [rows] = (await pool.query(
      `
        SELECT *
        FROM (${unitBoardBaseSql()}) ub
        WHERE ub.unitId = ?
        LIMIT 1
      `,
      [unitId],
    )) as [UnitBoardRowPacket[], unknown];

    return rows[0] ? mapUnitBoardRow(rows[0]) : null;
  }

  async createUnit(params: {
    actorId: string;
    input: CreateUnitRequest;
  }): Promise<UnitBoardRow> {
    if (params.input.unitType !== "VIRTUAL" && !params.input.kpId) throw new Error("UNIT_KP_REQUIRED");
    const pool = this.poolFactory();
    const connection = await pool.getConnection();
    let unitId = "";
    try {
      await connection.beginTransaction();
      unitId = await this.resolveUnitId(connection, params.input);
      const account = await this.findOrCreatePortalAccount(connection, params.input.customerName);
      await connection.execute<ResultSetHeader>(
        `
          INSERT INTO cars (
            id, unit_name, vin_number, police_number, customer_name, vehicle_year, engine_number, vehicle_color, vehicle_notes,
            has_bpkb, has_stnk, stnk_tax_due_date, bpkb_tax_due_date, restoration_type, is_margin,
            contract_delivery_date, incoming_date, revision_contract, target_delivery_date, unit_type, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLAN')
        `,
        [
          unitId,
          params.input.unitName,
          params.input.plateNumber,
          params.input.policeNumber,
          account?.ownerName ?? params.input.customerName,
          params.input.vehicleYear,
          params.input.engineNumber,
          params.input.vehicleColor,
          params.input.vehicleNotes,
          params.input.hasBpkb === null ? null : params.input.hasBpkb ? 1 : 0,
          params.input.hasStnk === null ? null : params.input.hasStnk ? 1 : 0,
          params.input.stnkTaxDueDate,
          params.input.bpkbTaxDueDate,
          params.input.restorationType,
          params.input.isMargin ? 1 : 0,
          params.input.targetTdAwal,
          params.input.incomingDate,
          params.input.targetTdCoo,
          params.input.targetDelivery,
          params.input.unitType ?? "PHYSICAL",
        ],
      );
      if (account) {
        await connection.execute(
          `INSERT IGNORE INTO ${qualifyTable(this.clientDb, "sm_portal_account_cars")} (account_id, car_id)
           VALUES (?, ?)`,
          [account.id, unitId],
        );
      }
      if (params.input.kpId) await this.ensureUnitAssignment(connection, {
        carId: unitId,
        kpId: params.input.kpId,
        kdId: params.input.kdId,
        actorId: params.actorId,
      });
      await this.ensureDefaultMediaFolders(connection, unitId, params.actorId);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    const unit = await this.findUnitBoardRowById(unitId);
    if (!unit) {
      throw new Error("UNIT_NOT_FOUND");
    }

    return unit;
  }

  async updateUnit(params: {
    actorId: string;
    unitId: string;
    input: UpdateUnitRequest;
  }): Promise<{ before: UnitBoardRow; after: UnitBoardRow }> {
    const before = await this.findUnitBoardRowById(params.unitId);
    if (!before) {
      throw new Error("UNIT_NOT_FOUND");
    }

    if (params.input.status === "DONE") {
      throw new Error("UNIT_DELIVERY_REQUIRED");
    }
    if (params.input.unitType && params.input.unitType !== before.unitType) throw new Error("UNIT_TYPE_IMMUTABLE");
    if (before.unitType !== "VIRTUAL" && !params.input.kpId) throw new Error("UNIT_KP_REQUIRED");
    const pool = this.poolFactory();
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const account = await this.findOrCreatePortalAccount(connection, params.input.customerName);
      const storedStatus = params.input.status === undefined
        ? null
        : params.input.status === "HOLD" ? "HOLD" : "PLAN";
      await connection.execute<ResultSetHeader>(
        `
          UPDATE cars
          SET
            unit_name = ?, vin_number = ?, police_number = ?, customer_name = ?, vehicle_year = ?, engine_number = ?, vehicle_color = ?, vehicle_notes = ?,
            has_bpkb = ?, has_stnk = ?, stnk_tax_due_date = ?, bpkb_tax_due_date = ?, restoration_type = ?, is_margin = ?,
            contract_delivery_date = ?, incoming_date = ?, revision_contract = ?, target_delivery_date = ?, status = COALESCE(?, status)
          WHERE id = ?
          LIMIT 1
        `,
        [
          params.input.unitName,
          params.input.plateNumber,
          params.input.policeNumber,
          account?.ownerName ?? params.input.customerName,
          params.input.vehicleYear,
          params.input.engineNumber,
          params.input.vehicleColor,
          params.input.vehicleNotes,
          params.input.hasBpkb === null ? null : params.input.hasBpkb ? 1 : 0,
          params.input.hasStnk === null ? null : params.input.hasStnk ? 1 : 0,
          params.input.stnkTaxDueDate,
          params.input.bpkbTaxDueDate,
          params.input.restorationType,
          params.input.isMargin ? 1 : 0,
          params.input.targetTdAwal,
          params.input.incomingDate,
          params.input.targetTdCoo,
          params.input.targetDelivery,
          storedStatus,
          params.unitId,
        ],
      );
      if (account) {
        await connection.execute(
          `INSERT IGNORE INTO ${qualifyTable(this.clientDb, "sm_portal_account_cars")} (account_id, car_id)
           VALUES (?, ?)`,
          [account.id, params.unitId],
        );
      }
      if (params.input.kpId) await this.ensureUnitAssignment(connection, {
        carId: params.unitId,
        kpId: params.input.kpId,
        kdId: params.input.kdId,
        actorId: params.actorId,
      });
      await this.ensureDefaultMediaFolders(connection, params.unitId, params.actorId);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    const after = await this.findUnitBoardRowById(params.unitId);
    if (!after) {
      throw new Error("UNIT_NOT_FOUND");
    }

    return { before, after };
  }

  async deleteUnit(params: {
    actorId: string;
    unitId: string;
  }): Promise<UnitBoardRow> {
    const current = await this.findUnitBoardRowById(params.unitId);
    if (!current) {
      throw new Error("UNIT_NOT_FOUND");
    }

    const pool = this.poolFactory();
    for (const tableName of getUnitDeleteDependencyTables(this.env)) {
      const [rows] = (await pool.query(
        `
          SELECT COUNT(*) AS total
          FROM ${tableName}
          WHERE car_id = ?
        `,
        [params.unitId],
      )) as [UnitDependencyCountPacket[], unknown];

      if (Number(rows[0]?.total ?? 0) > 0) {
        throw new Error("UNIT_IN_USE");
      }
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute("DELETE FROM sm_unit_media WHERE car_id = ?", [params.unitId]);
      await connection.execute("DELETE FROM sm_unit_media_folders WHERE car_id = ?", [params.unitId]);
      await connection.execute<ResultSetHeader>(
        `
          DELETE FROM cars
          WHERE id = ?
          LIMIT 1
        `,
        [params.unitId],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    return current;
  }

  async findUnitBoard(params: FindUnitsParams): Promise<UnitBoardListPayload> {
    const pool = this.poolFactory();
    const whereParams: unknown[] = [];
    const whereClauses: string[] = [];

    const scopeClause = buildScopeWhereClause(
      params.scope,
      params.employeeId,
      whereParams,
    );
    if (scopeClause) {
      whereClauses.push(scopeClause);
    }

    whereClauses.push(...buildFilterClauses(params.query, whereParams));
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

    const [countRows] = (await pool.query(
      `
        SELECT COUNT(*) AS total
        FROM (${unitBoardBaseSql()}) ub
        ${whereSql}
      `,
      whereParams,
    )) as [AggregateCountPacket[], unknown];

    const limit = params.query.limit;
    const offset = (params.query.page - 1) * params.query.limit;
    const dataParams = [...whereParams, limit, offset];
    const [rows] = (await pool.query(
      `
        SELECT *
        FROM (${unitBoardBaseSql()}) ub
        ${whereSql}
        ORDER BY ${buildOrderBy(params.query.sortBy, params.query.sortDirection)}
        LIMIT ? OFFSET ?
      `,
      dataParams,
    )) as [UnitBoardRowPacket[], unknown];

    return {
      rows: rows.map(mapUnitBoardRow),
      total: countRows[0]?.total ?? 0,
    };
  }

  async findUnitClients(params: ScopeParams & { search?: string; selected?: string }): Promise<{
    clients: UnitClient[];
    selectedClient: { name: string; units: UnitClientUnit[] } | null;
  }> {
    const pool = this.poolFactory();
    const listParams: unknown[] = [];
    const clauses = ["NULLIF(TRIM(ub.customerName), '') IS NOT NULL", "ub.unitType = 'PHYSICAL'"];
    const scopeClause = buildScopeWhereClause(params.scope, params.employeeId, listParams);
    if (scopeClause) clauses.push(scopeClause);
    if (params.search?.trim()) {
      clauses.push("(ub.customerName LIKE ? OR ub.unitName LIKE ?)");
      const term = `%${params.search.trim()}%`;
      listParams.push(term, term);
    }

    // ponytail: capped at 100 distinct clients; add cursor pagination when the fleet exceeds this ceiling.
    const [clients] = (await pool.query(
      `SELECT MIN(TRIM(ub.customerName)) AS name, COUNT(*) AS unitCount
       FROM (${unitBoardBaseSql()}) ub
       WHERE ${clauses.join(" AND ")}
       GROUP BY LOWER(TRIM(ub.customerName))
       ORDER BY MIN(TRIM(ub.customerName)) ASC
       LIMIT 100`,
      listParams,
    )) as [UnitClientPacket[], unknown];

    if (!params.selected?.trim()) return { clients: clients.map((row) => ({ name: row.name, unitCount: Number(row.unitCount) })), selectedClient: null };

    const detailParams: unknown[] = [];
    const detailClauses = ["LOWER(TRIM(ub.customerName)) = LOWER(TRIM(?))", "ub.unitType = 'PHYSICAL'"];
    detailParams.push(params.selected.trim());
    const detailScope = buildScopeWhereClause(params.scope, params.employeeId, detailParams);
    if (detailScope) detailClauses.push(detailScope);
    const [units] = (await pool.query(
      `SELECT ub.unitId, ub.unitName, ub.status
       FROM (${unitBoardBaseSql()}) ub
       WHERE ${detailClauses.join(" AND ")}
       ORDER BY ub.unitName ASC`,
      detailParams,
    )) as [UnitClientUnitPacket[], unknown];

    return {
      clients: clients.map((row) => ({ name: row.name, unitCount: Number(row.unitCount) })),
      selectedClient: units.length > 0 ? { name: params.selected.trim(), units } : null,
    };
  }

  async findUnitReferences(): Promise<{
    customers: UnitReferenceOption[];
    kps: UnitReferenceOption[];
    kds: UnitReferenceOption[];
    qa: UnitReferenceOption | null;
  }> {
    const pool = this.poolFactory();
    const [customers, kps, kds, qa] = await Promise.all([
      pool.query<UnitReferenceOptionPacket[]>(
        `SELECT owner_name AS value, owner_name AS label
         FROM ${qualifyTable(this.clientDb, "sm_portal_accounts")}
         GROUP BY owner_name
         ORDER BY owner_name ASC
         LIMIT 200`,
      ),
      pool.query<UnitReferenceOptionPacket[]>(
        `SELECT e.employee_id AS value, CONCAT(e.full_name, ' · ', e.employee_id) AS label
         FROM sm_employee e
         JOIN sm_role r ON r.id = e.role_id
         WHERE e.is_active = 1 AND r.role_name = 'kepala_produksi'
         ORDER BY e.full_name ASC`,
      ),
      pool.query<UnitReferenceOptionPacket[]>(
        `SELECT e.employee_id AS value, CONCAT(e.full_name, ' · ', e.employee_id) AS label
         FROM sm_employee e
         JOIN sm_role r ON r.id = e.role_id
         WHERE e.is_active = 1 AND r.role_name = 'ketua_divisi'
         ORDER BY e.full_name ASC`,
      ),
      pool.query<UnitReferenceOptionPacket[]>(
        `SELECT e.employee_id AS value, CONCAT(e.full_name, ' · ', e.employee_id) AS label
         FROM sm_employee e
         JOIN sm_role r ON r.id = e.role_id
         WHERE e.is_active = 1 AND r.role_name IN ('qa', 'advisor')
         ORDER BY e.employee_id ASC
         LIMIT 1`,
      ),
    ]);

    return {
      customers: customers[0].map(mapUnitReferenceOption),
      kps: kps[0].map(mapUnitReferenceOption),
      kds: kds[0].map(mapUnitReferenceOption),
      qa: qa[0][0] ? mapUnitReferenceOption(qa[0][0]) : null,
    };
  }

  async findUnitMedia(carId: string): Promise<{ folders: UnitMediaFolder[]; media: UnitMedia[] }> {
    const pool = this.poolFactory();
    const [folders, media] = await Promise.all([
      pool.query<UnitMediaFolderPacket[]>(
        `SELECT id, name, sort_order AS sortOrder
         FROM sm_unit_media_folders
         WHERE car_id = ?
         ORDER BY sort_order ASC, name ASC`,
        [carId],
      ),
      pool.query<UnitMediaPacket[]>(
        `SELECT m.id, m.folder_id AS folderId, f.name AS folderName, m.media_type AS mediaType,
                m.source, m.media_url AS mediaUrl, m.caption, m.is_cover AS isCover,
                DATE_FORMAT(m.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
         FROM sm_unit_media m
         JOIN sm_unit_media_folders f ON f.id = m.folder_id
         WHERE m.car_id = ?
         ORDER BY f.sort_order ASC, m.created_at ASC`,
        [carId],
      ),
    ]);
    return { folders: folders[0].map(mapUnitMediaFolder), media: media[0].map(mapUnitMedia) };
  }

  async createUnitMediaFolder(params: {
    carId: string;
    actorId: string;
    input: CreateUnitMediaFolderRequest;
  }): Promise<UnitMediaFolder> {
    const pool = this.poolFactory();
    const [rows] = await pool.query<UnitMediaFolderPacket[]>(
      "SELECT COALESCE(MAX(sort_order), -1) + 1 AS sortOrder FROM sm_unit_media_folders WHERE car_id = ?",
      [params.carId],
    );
    const folder: UnitMediaFolder = {
      id: randomUUID(),
      name: params.input.name,
      sortOrder: Number(rows[0]?.sortOrder ?? 0),
    };
    try {
      await pool.execute(
        "INSERT INTO sm_unit_media_folders (id, car_id, name, sort_order, created_by) VALUES (?, ?, ?, ?, ?)",
        [folder.id, params.carId, folder.name, folder.sortOrder, params.actorId],
      );
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
        throw new Error("UNIT_MEDIA_FOLDER_DUPLICATE");
      }
      throw error;
    }
    return folder;
  }

  async updateUnitMediaFolder(params: { carId: string; folderId: string; input: UpdateUnitMediaFolderRequest }): Promise<UnitMediaFolder> {
    const pool = this.poolFactory();
    try {
      const [result] = await pool.execute<ResultSetHeader>(
        "UPDATE sm_unit_media_folders SET name = ? WHERE id = ? AND car_id = ?",
        [params.input.name, params.folderId, params.carId],
      );
      if (result.affectedRows === 0) throw new Error("UNIT_MEDIA_FOLDER_NOT_FOUND");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") throw new Error("UNIT_MEDIA_FOLDER_DUPLICATE");
      throw error;
    }
    const [rows] = await pool.query<UnitMediaFolderPacket[]>(
      "SELECT id, name, sort_order AS sortOrder FROM sm_unit_media_folders WHERE id = ? AND car_id = ? LIMIT 1",
      [params.folderId, params.carId],
    );
    if (!rows[0]) throw new Error("UNIT_MEDIA_FOLDER_NOT_FOUND");
    return mapUnitMediaFolder(rows[0]);
  }

  async deleteUnitMediaFolder(params: { carId: string; folderId: string }): Promise<void> {
    const pool = this.poolFactory();
    const [references] = await pool.query<AggregateCountPacket[]>(
      "SELECT COUNT(*) AS total FROM sm_unit_media WHERE car_id = ? AND folder_id = ?",
      [params.carId, params.folderId],
    );
    if (Number(references[0]?.total ?? 0) > 0) throw new Error("UNIT_MEDIA_FOLDER_IN_USE");
    const [result] = await pool.execute<ResultSetHeader>(
      "DELETE FROM sm_unit_media_folders WHERE id = ? AND car_id = ?",
      [params.folderId, params.carId],
    );
    if (result.affectedRows === 0) throw new Error("UNIT_MEDIA_FOLDER_NOT_FOUND");
  }

  async createUnitMedia(params: {
    carId: string;
    actorId: string;
    input: CreateUnitMediaRequest;
  }): Promise<UnitMedia> {
    const pool = this.poolFactory();
    const connection = await pool.getConnection();
    const id = randomUUID();
    try {
      await connection.beginTransaction();
      const [folders] = await connection.query<UnitMediaFolderPacket[]>(
        "SELECT id, name, sort_order AS sortOrder FROM sm_unit_media_folders WHERE id = ? AND car_id = ? LIMIT 1 FOR UPDATE",
        [params.input.folderId, params.carId],
      );
      const folder = folders[0];
      if (!folder) throw new Error("UNIT_MEDIA_FOLDER_NOT_FOUND");
      await connection.execute(
        `INSERT INTO sm_unit_media (id, car_id, folder_id, media_type, source, media_url, caption, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, params.carId, folder.id, params.input.mediaType, params.input.source, params.input.mediaUrl, params.input.caption, params.actorId],
      );
      if (params.input.mediaType === "PHOTO") {
        const [coverRows] = await connection.query<RowDataPacket[]>(
          "SELECT id FROM sm_unit_media WHERE car_id = ? AND is_cover = 1 LIMIT 1 FOR UPDATE",
          [params.carId],
        );
        if (!coverRows[0]) {
          await connection.execute("UPDATE sm_unit_media SET is_cover = 1 WHERE id = ?", [id]);
          await connection.execute("UPDATE cars SET cover_photo_url = ? WHERE id = ?", [params.input.mediaUrl, params.carId]);
        }
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    const collection = await this.findUnitMedia(params.carId);
    const media = collection.media.find((item) => item.id === id);
    if (!media) throw new Error("UNIT_MEDIA_NOT_FOUND");
    return media;
  }

  async updateUnitMedia(params: {
    carId: string;
    mediaId: string;
    input: UpdateUnitMediaRequest;
  }): Promise<UnitMedia> {
    const pool = this.poolFactory();
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query<UnitMediaPacket[]>(
        `SELECT m.id, m.folder_id AS folderId, f.name AS folderName, m.media_type AS mediaType,
                m.source, m.media_url AS mediaUrl, m.caption, m.is_cover AS isCover,
                DATE_FORMAT(m.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
         FROM sm_unit_media m
         JOIN sm_unit_media_folders f ON f.id = m.folder_id
         WHERE m.id = ? AND m.car_id = ?
         LIMIT 1 FOR UPDATE`,
        [params.mediaId, params.carId],
      );
      const current = rows[0];
      if (!current) throw new Error("UNIT_MEDIA_NOT_FOUND");
      const folderId = params.input.folderId ?? current.folderId;
      if (params.input.folderId) {
        const [folderRows] = await connection.query<RowDataPacket[]>(
          "SELECT id FROM sm_unit_media_folders WHERE id = ? AND car_id = ? LIMIT 1 FOR UPDATE",
          [params.input.folderId, params.carId],
        );
        if (!folderRows[0]) throw new Error("UNIT_MEDIA_FOLDER_NOT_FOUND");
      }
      const caption = params.input.caption === undefined ? current.caption : params.input.caption;
      const mediaUrl = params.input.mediaUrl ?? current.mediaUrl;
      await connection.execute("UPDATE sm_unit_media SET folder_id = ?, media_url = ?, caption = ? WHERE id = ?", [folderId, mediaUrl, caption, params.mediaId]);
      if (params.input.isCover) {
        if (current.mediaType !== "PHOTO") throw new Error("UNIT_MEDIA_COVER_MUST_BE_PHOTO");
        await connection.execute("UPDATE sm_unit_media SET is_cover = 0 WHERE car_id = ?", [params.carId]);
        await connection.execute("UPDATE sm_unit_media SET is_cover = 1 WHERE id = ?", [params.mediaId]);
        await connection.execute("UPDATE cars SET cover_photo_url = ? WHERE id = ?", [current.mediaUrl, params.carId]);
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    const collection = await this.findUnitMedia(params.carId);
    const media = collection.media.find((item) => item.id === params.mediaId);
    if (!media) throw new Error("UNIT_MEDIA_NOT_FOUND");
    return media;
  }

  async deleteUnitMedia(params: { carId: string; mediaId: string }): Promise<void> {
    const pool = this.poolFactory();
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query<RowDataPacket[]>(
        "SELECT media_url AS mediaUrl, is_cover AS isCover FROM sm_unit_media WHERE id = ? AND car_id = ? LIMIT 1 FOR UPDATE",
        [params.mediaId, params.carId],
      );
      const current = rows[0];
      if (!current) throw new Error("UNIT_MEDIA_NOT_FOUND");
      await connection.execute("DELETE FROM sm_unit_media WHERE id = ?", [params.mediaId]);
      if (mapTinyIntBoolean(current.isCover)) {
        const [replacementRows] = await connection.query<RowDataPacket[]>(
          "SELECT id, media_url AS mediaUrl FROM sm_unit_media WHERE car_id = ? AND media_type = 'PHOTO' ORDER BY created_at ASC LIMIT 1 FOR UPDATE",
          [params.carId],
        );
        const replacement = replacementRows[0];
        if (replacement) {
          await connection.execute("UPDATE sm_unit_media SET is_cover = 1 WHERE id = ?", [replacement.id]);
          await connection.execute("UPDATE cars SET cover_photo_url = ? WHERE id = ?", [replacement.mediaUrl, params.carId]);
        } else {
          await connection.execute("UPDATE cars SET cover_photo_url = NULL WHERE id = ?", [params.carId]);
        }
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async findUnitSummary(params: ScopeParams & { unitId: string }): Promise<UnitBoardRow | null> {
    const pool = this.poolFactory();
    const whereParams: unknown[] = [];
    const whereClauses: string[] = [];

    const scopeClause = buildScopeWhereClause(
      params.scope,
      params.employeeId,
      whereParams,
    );
    if (scopeClause) {
      whereClauses.push(scopeClause);
    }
    whereClauses.push("ub.unitId = ?");
    whereParams.push(params.unitId);

    const [rows] = (await pool.query(
      `
        SELECT *
        FROM (${unitBoardBaseSql()}) ub
        WHERE ${whereClauses.join(" AND ")}
        LIMIT 1
      `,
      whereParams,
    )) as [UnitBoardRowPacket[], unknown];

    const row = rows[0];
    return row ? mapUnitBoardRow(row) : null;
  }

  async findUnitWorkspace(params: ScopeParams & { unitId: string }): Promise<UnitWorkspace | null> {
    const unitSummary = await this.findUnitSummary(params);
    if (!unitSummary) {
      return null;
    }

    const pool = this.poolFactory();
    const [countdownRows, woRows, issueRows, divisionRows, countdownItemRows] = await Promise.all([
      pool.query<WorkspaceCountdownPacket[]>(
        `
          SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN cd.status = 'PLAN' THEN 1 ELSE 0 END) AS plan,
            SUM(CASE WHEN cd.status = 'PLAN' AND actual_history.core_id IS NOT NULL THEN 1 ELSE 0 END) AS planWithActual,
            SUM(CASE WHEN cd.status = 'PLAN' AND actual_history.core_id IS NULL THEN 1 ELSE 0 END) AS planWithoutActual,
            SUM(CASE WHEN cd.status = 'PROSES' THEN 1 ELSE 0 END) AS proses,
            SUM(CASE WHEN cd.status = 'QC_READY' THEN 1 ELSE 0 END) AS qcReady,
            SUM(CASE WHEN cd.status = 'DONE' THEN 1 ELSE 0 END) AS done,
            SUM(CASE WHEN actual_history.core_id IS NOT NULL THEN 1 ELSE 0 END) AS withActual,
            ROUND(SUM(COALESCE(cd.total_actual_hours, 0)), 2) AS rawActualHours,
            ROUND(SUM(COALESCE(cd.target_hours, cd.target_hours_initial, 0)), 2) AS targetHours,
            SUM(CASE WHEN COALESCE(cd.target_hours, cd.target_hours_initial) IS NOT NULL THEN 1 ELSE 0 END) AS targetKnownCount,
            CASE
              WHEN SUM(CASE WHEN COALESCE(cd.target_hours, cd.target_hours_initial) IS NULL THEN 1 ELSE 0 END) > 0 THEN NULL
              ELSE ROUND(SUM(ROUND(CASE
                WHEN cd.status = 'DONE' THEN 0
                ELSE GREATEST(COALESCE(cd.target_hours, cd.target_hours_initial, 0) - COALESCE(cd.total_actual_hours, 0), 0)
              END, 2)), 2)
            END AS remainingHours,
            ROUND(SUM(ROUND(GREATEST(COALESCE(cd.total_actual_hours, 0) - COALESCE(cd.target_hours, cd.target_hours_initial, 0), 0), 2)), 2) AS overrunHours,
            ROUND(AVG(COALESCE(cd.actual_progress_percent, 0)), 2) AS progressPercent,
            ROUND(100 * SUM(CASE WHEN cd.status = 'DONE' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS completionRate
          FROM sm_jobdesc_countdown cd
          LEFT JOIN (
            SELECT DISTINCT p.core_id
            FROM sm_jobdesc_plan p
            JOIN sm_jobdesc_actual a ON a.plandaily_id = p.id
          ) actual_history ON actual_history.core_id = cd.id
          WHERE cd.car_id = ?
        `,
        [params.unitId],
      ),
      pool.query<WorkspaceWoPacket[]>(
        `
          SELECT
            SUM(CASE WHEN status = 'SUBMITTED' THEN 1 ELSE 0 END) AS submitted,
            SUM(CASE WHEN status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
            SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
            SUM(CASE WHEN status IN ('SUBMITTED', 'APPROVED') THEN 1 ELSE 0 END) AS open
          FROM sm_jobdesc_wo
          WHERE car_id = ?
        `,
        [params.unitId],
      ),
      pool.query<WorkspaceIssuePacket[]>(
        `
          SELECT
            SUM(CASE WHEN wli.is_resolved = 0 THEN 1 ELSE 0 END) AS open,
            SUM(CASE WHEN wli.is_resolved = 1 THEN 1 ELSE 0 END) AS resolved,
            SUM(
              CASE
                WHEN wli.is_resolved = 0 AND wli.severity = 'HIGH' THEN 1
                ELSE 0
              END
            ) AS highSeverityOpen
          FROM sm_work_ledger_issues wli
          JOIN sm_work_ledger wl ON wl.id = wli.ledger_id
          WHERE wl.car_id = ?
        `,
        [params.unitId],
      ),
      pool.query<WorkspaceDivisionProgressPacket[]>(
        `
          SELECT
            cd.division_id AS divisionId,
            COALESCE(d.name, 'Tanpa Divisi') AS divisionName,
            COUNT(*) AS total,
            SUM(CASE WHEN COALESCE(cd.status, 'PLAN') = 'DONE' THEN 1 ELSE 0 END) AS done,
            SUM(CASE WHEN actual_history.core_id IS NOT NULL THEN 1 ELSE 0 END) AS withActual,
            ROUND(SUM(COALESCE(cd.total_actual_hours, 0)), 2) AS rawActualHours,
            ROUND(SUM(COALESCE(cd.target_hours, cd.target_hours_initial, 0)), 2) AS targetHours,
            SUM(CASE WHEN COALESCE(cd.target_hours, cd.target_hours_initial) IS NOT NULL THEN 1 ELSE 0 END) AS targetKnownCount,
            CASE
              WHEN SUM(CASE WHEN COALESCE(cd.target_hours, cd.target_hours_initial) IS NULL THEN 1 ELSE 0 END) > 0 THEN NULL
              ELSE ROUND(SUM(ROUND(CASE
                WHEN cd.status = 'DONE' THEN 0
                ELSE GREATEST(COALESCE(cd.target_hours, cd.target_hours_initial, 0) - COALESCE(cd.total_actual_hours, 0), 0)
              END, 2)), 2)
            END AS remainingHours,
            ROUND(SUM(ROUND(GREATEST(COALESCE(cd.total_actual_hours, 0) - COALESCE(cd.target_hours, cd.target_hours_initial, 0), 0), 2)), 2) AS overrunHours,
            ROUND(AVG(COALESCE(cd.actual_progress_percent, 0)), 2) AS progressPercent,
            ROUND(100 * SUM(CASE WHEN COALESCE(cd.status, 'PLAN') = 'DONE' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS completionRate
          FROM sm_jobdesc_countdown cd
          LEFT JOIN sm_divisi d ON d.id = cd.division_id
          LEFT JOIN (
            SELECT DISTINCT p.core_id
            FROM sm_jobdesc_plan p
            JOIN sm_jobdesc_actual a ON a.plandaily_id = p.id
          ) actual_history ON actual_history.core_id = cd.id
          WHERE cd.car_id = ?
          GROUP BY cd.division_id, COALESCE(d.name, 'Tanpa Divisi')
          ORDER BY progressPercent ASC, remainingHours DESC, divisionName ASC
        `,
        [params.unitId],
      ),
      pool.query<WorkspaceCountdownItemPacket[]>(
        `
          SELECT
            cd.id AS countdownId,
            cd.car_id AS carId,
            c.unit_name AS unitName,
            cd.division_id AS divisionId,
            COALESCE(d.name, 'Tanpa Divisi') AS divisionName,
            cd.panel_id AS panelId,
            COALESCE(mp.panel_name, mp.name_part) AS panelName,
            mp.panel_name AS sectionName,
            cd.task_category AS taskCategory,
            cd.job_type_id AS jobTypeId,
            jt.job_name AS jobTypeName,
            ROUND(COALESCE(cd.target_hours, cd.target_hours_initial, 0), 2) AS targetHoursRevised,
            ROUND(COALESCE(cd.total_actual_hours, 0), 2) AS totalActualHours,
            ROUND(CASE
              WHEN cd.status = 'DONE' THEN 0
              ELSE GREATEST(COALESCE(cd.target_hours, cd.target_hours_initial, 0) - COALESCE(cd.total_actual_hours, 0), 0)
            END, 2) AS remainingHours,
            ROUND(COALESCE(cd.actual_progress_percent, 0), 2) AS actualProgressPercent,
            COALESCE(cd.status, 'PLAN') AS status,
            DATE_FORMAT(cd.deadline_date, '%Y-%m-%d') AS deadlineDate,
            CASE
              WHEN cd.deadline_date IS NOT NULL AND cd.deadline_date < CURDATE() AND COALESCE(cd.status, 'PLAN') <> 'DONE' THEN 1
              ELSE 0
            END AS isOverdue
          FROM sm_jobdesc_countdown cd
          JOIN cars c ON c.id = cd.car_id
          LEFT JOIN sm_divisi d ON d.id = cd.division_id
          LEFT JOIN master_panels mp ON mp.id = cd.panel_id
          LEFT JOIN master_job_types jt ON jt.id = cd.job_type_id
          WHERE cd.car_id = ?
          ORDER BY d.name ASC, COALESCE(mp.panel_name, mp.name_part, '') ASC, cd.deadline_date ASC, cd.updated_at DESC
        `,
        [params.unitId],
      ),
    ]);

    const countdown = countdownRows[0][0];
    const wo = woRows[0][0];
    const issue = issueRows[0][0];
    const riskReasonByLevel: Record<UnitBoardRow["riskLevel"], string> = {
      GREEN: "Progress aman terhadap target delivery.",
      YELLOW: "ETA mendekati target delivery.",
      ORANGE: "Target delivery sudah kritis dan butuh akselerasi.",
      RED: "Target delivery sudah terlewati.",
      UNKNOWN: "Belum ada target delivery kontrak.",
      DELIVERED: "Unit sudah diserahkan ke customer.",
    };

    return {
      unitId: params.unitId,
      countdownSummary: {
        total: Number(countdown?.total ?? 0),
        plan: Number(countdown?.plan ?? 0),
        planWithActual: Number(countdown?.planWithActual ?? 0),
        planWithoutActual: Number(countdown?.planWithoutActual ?? 0),
        proses: Number(countdown?.proses ?? 0),
        qcReady: Number(countdown?.qcReady ?? 0),
        done: Number(countdown?.done ?? 0),
        withActual: Number(countdown?.withActual ?? 0),
        rawActualHours: Number(countdown?.rawActualHours ?? 0),
        targetHours: Number(countdown?.targetHours ?? 0),
        targetKnownCount: Number(countdown?.targetKnownCount ?? 0),
        remainingHours: countdown?.remainingHours == null ? null : Number(countdown.remainingHours),
        overrunHours: Number(countdown?.overrunHours ?? 0),
        progressPercent: Number(countdown?.progressPercent ?? 0),
        completionRate: Number(countdown?.completionRate ?? 0),
      },
      divisionProgress: divisionRows[0].map((row) => ({
        divisionId: row.divisionId,
        divisionName: row.divisionName ?? "Tanpa Divisi",
        total: Number(row.total ?? 0),
        done: Number(row.done ?? 0),
        withActual: Number(row.withActual ?? 0),
        rawActualHours: Number(row.rawActualHours ?? 0),
        targetHours: Number(row.targetHours ?? 0),
        targetKnownCount: Number(row.targetKnownCount ?? 0),
        remainingHours: row.remainingHours == null ? null : Number(row.remainingHours),
        overrunHours: Number(row.overrunHours ?? 0),
        progressPercent: Number(row.progressPercent ?? 0),
        completionRate: Number(row.completionRate ?? 0),
      })),
      countdownItems: countdownItemRows[0].map((row) => {
        const remainingHours = Number(row.remainingHours ?? 0);
        const targetHours = Number(row.targetHoursRevised ?? 0);
        return {
          countdownId: row.countdownId,
          carId: row.carId,
          unitName: row.unitName,
          divisionId: row.divisionId,
          divisionName: row.divisionName ?? "Tanpa Divisi",
          panelId: row.panelId,
          panelName: row.panelName,
          sectionName: row.sectionName,
          taskCategory: row.taskCategory,
          jobTypeId: row.jobTypeId,
          jobTypeName: row.jobTypeName,
          targetHoursRevised: targetHours,
          totalActualHours: Number(row.totalActualHours ?? 0),
          remainingHours,
          recommendationHours: remainingHours > 0 ? remainingHours : targetHours,
          workdayAlias: _build_workday_alias(remainingHours > 0 ? remainingHours : targetHours),
          actualProgressPercent: Number(row.actualProgressPercent ?? 0),
          status: row.status,
          deadlineDate: row.deadlineDate,
          isOverdue: row.isOverdue === 1 || row.isOverdue === true || String(row.isOverdue) === "1",
        };
      }),
      woSummary: {
        submitted: Number(wo?.submitted ?? 0),
        approved: Number(wo?.approved ?? 0),
        rejected: Number(wo?.rejected ?? 0),
        open: Number(wo?.open ?? 0),
      },
      issueSummary: {
        open: Number(issue?.open ?? 0),
        resolved: Number(issue?.resolved ?? 0),
        highSeverityOpen: Number(issue?.highSeverityOpen ?? 0),
      },
      deliveryRisk: {
        level: unitSummary.riskLevel,
        reason: riskReasonByLevel[unitSummary.riskLevel],
      },
    };
  }

  async findUnitBom(params: ScopeParams & { unitId: string }): Promise<UnitBomWorkspace | null> {
    const unitSummary = await this.findUnitSummary(params);
    if (!unitSummary) {
      return null;
    }

    const pool = this.poolFactory();
    const purchasePrHeader = qualifyTable(this.purchaseDb, "pur_pr_header");
    const purchasePrItems = qualifyTable(this.purchaseDb, "pur_pr_items");
    const vendorTable = qualifyTable(this.purchaseDb, "vnd_wo_vendor");
    const warehouseStockCard = qualifyTable(this.warehouseDb, "wh_stock_card");
    const warehouseTransactions = qualifyTable(this.warehouseDb, "wh_transactions");
    const warehouseLocations = qualifyTable(this.warehouseDb, "wh_storage_locations");
    const statusSelect = `COALESCE(stock_latest.status, ${masterPanelStockStatusSql("mp")})`;
    const conditionSelect = `COALESCE(stock_latest.conditionType, ${masterPanelConditionSql("mp")})`;
    const locationSelect = "COALESCE(stock_latest.locationName, stock_latest.locationDetail, mp.location)";

    const [
      panelRowsResult,
      actualRowsResult,
      readyStockRowsResult,
      transferRowsResult,
      prRowsResult,
      vendorRowsResult,
      timelineRowsResult,
      photoSlotRowsResult,
      inventoryPositionRowsResult,
    ] =
      await Promise.all([
        pool.query<BomPanelRow[]>(
          `
            SELECT
              mp.id AS panelId,
              COALESCE(NULLIF(TRIM(mp.component_name), ''), 'Lainnya') AS category,
              COALESCE(NULLIF(TRIM(mp.panel_name), ''), NULLIF(TRIM(mp.component_name), ''), 'Tanpa Panel') AS section,
              COALESCE(NULLIF(TRIM(mp.name_part), ''), NULLIF(TRIM(mp.panel_name), ''), '-') AS partName,
              panel_lock.currentDivisionId AS divisionId,
              d.name AS divisionName,
              panel_lock.isLocked AS isLocked,
              d.name AS currentDivisionName,
              panel_lock.lockUpdatedAt AS lockUpdatedAt,
              ${statusSelect} AS stockStatus,
              ${conditionSelect} AS conditionType,
              ${locationSelect} AS locationName,
              stock_latest.locationDetail AS locationDetail,
              stock_latest.takenByName AS takenByName,
              stock_latest.dateOut AS dateOut,
              SUBSTRING_INDEX(
                GROUP_CONCAT(COALESCE(cd.status, 'PLAN') ORDER BY cd.updated_at DESC SEPARATOR ','),
                ',',
                1
              ) AS jobStatus,
              SUBSTRING_INDEX(
                GROUP_CONCAT(cd.qc_last_status ORDER BY cd.updated_at DESC SEPARATOR ','),
                ',',
                1
              ) AS qcLastStatus,
              DATE_FORMAT(MIN(cd.deadline_date), '%Y-%m-%d') AS deadlineDate,
              MAX((
                SELECT COUNT(*)
                FROM sm_jobdesc_countdown_revisions cr
                WHERE cr.countdown_id = cd.id
                  AND cr.approval_status = 'APPROVED'
              )) AS countRevisi,
              SUBSTRING_INDEX(
                GROUP_CONCAT(cd.id ORDER BY cd.updated_at DESC SEPARATOR ','),
                ',',
                1
              ) AS activeCountdownId,
              SUBSTRING_INDEX(
                GROUP_CONCAT(COALESCE(panel_jt.job_name, cd.work_description, mp.name_part) ORDER BY cd.updated_at DESC SEPARATOR ','),
                ',',
                1
              ) AS activeJobName,
              ROUND(MAX(COALESCE(cd.target_hours, cd.target_hours_initial, 0)), 2) AS activeTargetHours,
              MAX(
                CASE
                  WHEN COALESCE(cd.status, 'PLAN') = 'DONE' OR COALESCE(cd.actual_progress_percent, 0) >= 100
                    THEN 1
                  ELSE 0
                END
              ) AS hasInstalled,
              ROUND(MAX(COALESCE(cd.actual_progress_percent, 0)), 2) AS progressPercent,
              ROUND(SUM(COALESCE(cd.remaining_hours, 0)), 2) AS remainingHours
            FROM master_panels mp
            LEFT JOIN (
              SELECT
                cps.car_id,
                cps.panel_id,
                MAX(CASE WHEN cps.is_locked = 1 THEN 1 ELSE 0 END) AS isLocked,
                CAST(
                  SUBSTRING_INDEX(
                    GROUP_CONCAT(cps.current_division_id ORDER BY cps.is_locked DESC, cps.last_updated_at DESC SEPARATOR ','),
                    ',',
                    1
                  ) AS SIGNED
                ) AS currentDivisionId,
                DATE_FORMAT(MAX(cps.last_updated_at), '%Y-%m-%d %H:%i:%s') AS lockUpdatedAt
              FROM sm_car_panel_status cps
              WHERE cps.car_id = ?
              GROUP BY cps.car_id, cps.panel_id
            ) panel_lock
              ON panel_lock.car_id = mp.car_id
             AND panel_lock.panel_id = mp.id
            LEFT JOIN sm_divisi d ON d.id = panel_lock.currentDivisionId
            LEFT JOIN (
              SELECT
                ranked.partCode,
                ranked.partName,
                ranked.status,
                ranked.conditionType,
                ranked.locationName,
                ranked.locationDetail,
                ranked.takenByName,
                ranked.dateOut
              FROM (
                SELECT
                  sc.part_code AS partCode,
                  sc.part_name AS partName,
                  sc.status AS status,
                  sc.condition_type AS conditionType,
                  sl.label AS locationName,
                  sc.location_detail AS locationDetail,
                  sc.taken_by_name AS takenByName,
                  DATE_FORMAT(sc.date_out, '%Y-%m-%d') AS dateOut,
                  ROW_NUMBER() OVER (
                    PARTITION BY COALESCE(NULLIF(sc.part_code, ''), sc.part_name)
                    ORDER BY COALESCE(sc.updated_at, sc.created_at) DESC
                  ) AS rowNo
                FROM ${warehouseStockCard} sc
                LEFT JOIN ${warehouseLocations} sl ON sl.id = sc.storage_location_id
                WHERE sc.car_id = ?
              ) ranked
              WHERE ranked.rowNo = 1
            ) stock_latest
              ON stock_latest.partCode = CONCAT('MP-', mp.id)
              OR (
                stock_latest.partCode IS NULL
                AND stock_latest.partName = mp.name_part
              )
            LEFT JOIN sm_jobdesc_countdown cd
              ON cd.car_id = mp.car_id
             AND cd.panel_id = mp.id
            LEFT JOIN master_job_types panel_jt ON panel_jt.id = cd.job_type_id
            WHERE mp.car_id = ?
            GROUP BY
              mp.id,
              mp.component_name,
              mp.panel_name,
              mp.name_part,
              mp.current_status,
              mp.initial_condition,
              mp.location,
              panel_lock.currentDivisionId,
              d.name,
              panel_lock.isLocked,
              stock_latest.status,
              stock_latest.conditionType,
              stock_latest.locationName,
              stock_latest.locationDetail,
              stock_latest.takenByName,
              stock_latest.dateOut,
              panel_lock.lockUpdatedAt
            ORDER BY mp.component_name ASC, mp.panel_name ASC, mp.name_part ASC
          `,
          [params.unitId, params.unitId, params.unitId],
        ),
        pool.query<BomActualRow[]>(
          `
            SELECT
              cd.panel_id AS panelId,
              SUBSTRING_INDEX(
                GROUP_CONCAT(a.id ORDER BY COALESCE(a.finish_time, a.start_time, a.created_at) DESC SEPARATOR ','),
                ',',
                1
              ) AS actualId
            FROM sm_jobdesc_actual a
            JOIN sm_jobdesc_plan p ON p.id = a.plandaily_id
            JOIN sm_jobdesc_countdown cd ON cd.id = p.core_id
            WHERE cd.car_id = ?
              AND cd.panel_id IS NOT NULL
            GROUP BY cd.panel_id
          `,
          [params.unitId],
        ),
        pool.query<BomReadyStockRow[]>(
          `
            SELECT
              sc.id AS stockCardId,
              sc.part_name AS partName,
              sl.label AS locationLabel,
              sc.entry_no AS entryNo
            FROM ${warehouseStockCard} sc
            LEFT JOIN ${warehouseLocations} sl ON sl.id = sc.storage_location_id
            WHERE sc.car_id = ?
              AND sc.status = 'IN_STORAGE'
            ORDER BY COALESCE(sc.updated_at, sc.created_at) DESC
          `,
          [params.unitId],
        ),
        pool.query<BomTransferRow[]>(
          `
            SELECT
              t.id AS transactionId,
              t.item_name AS itemName,
              COALESCE(source_sc.car_name, source_sc.car_id) AS sourceUnitName
            FROM ${warehouseTransactions} t
            LEFT JOIN ${warehouseStockCard} source_sc ON source_sc.id = t.stock_card_id
            WHERE t.car_id = ?
              AND t.transaction_type = 'TRANSFER_PART'
              AND COALESCE(t.approval_status, 'PENDING_KD') <> 'REJECTED'
            ORDER BY COALESCE(t.updated_at, t.created_at) DESC
          `,
          [params.unitId],
        ),
        pool.query<BomPrRow[]>(
          `
            SELECT
              h.id AS prId,
              h.pr_number AS prNumber,
              i.item_name AS itemName,
              COALESCE(i.status, h.status, 'HUNTING') AS itemStatus
            FROM ${purchasePrHeader} h
            JOIN ${purchasePrItems} i ON i.pr_id = h.id
            WHERE h.car_id = ?
              AND (
                COALESCE(i.status, 'HUNTING') IN ('HUNTING', 'ORDERED', 'ARRIVED')
                OR h.acc_tracking <> 'APPROVED'
              )
            ORDER BY h.created_at DESC, i.created_at DESC
          `,
          [params.unitId],
        ),
        pool.query<BomVendorRow[]>(
          `
            SELECT
              w.id AS wovId,
              w.wov_number AS wovNumber,
              w.item_name AS itemName,
              COALESCE(w.status, 'OPEN') AS status
            FROM ${vendorTable} w
            WHERE w.car_id = ?
              AND COALESCE(w.status, 'OPEN') IN ('SENT', 'PROSES_VENDOR', 'DONE_VENDOR', 'REWORK_VENDOR')
            ORDER BY w.created_at DESC
          `,
          [params.unitId],
        ),
        pool.query<BomTimelineRow[]>(
          `
            SELECT
              cd.id AS countdownId,
              cd.panel_id AS panelId,
              DATE_FORMAT(COALESCE(a.finish_time, a.start_time, a.created_at, p.task_date, cd.updated_at, cd.start_date, cd.deadline_date), '%Y-%m-%d %H:%i:%s') AS occurredAt,
              COALESCE(mjt.job_name, cd.work_description, 'Job Plan') AS jobName,
              COALESCE(NULLIF(TRIM(p.jobdescription), ''), cd.work_description, mjt.job_name, '-') AS jobDescription,
              COALESCE(e.full_name, p.assigned_user_id) AS employeeName,
              ROUND(COALESCE(TIME_TO_SEC(p.dailyTargetHours) / 3600, cd.target_hours, cd.target_hours_initial, 0), 2) AS targetHours,
              COALESCE(a.status, p.status, cd.status, 'PLAN') AS statusLabel,
              ROUND(COALESCE(a.progres, cd.actual_progress_percent, 0), 2) AS progressPercent
            FROM sm_jobdesc_countdown cd
            LEFT JOIN sm_jobdesc_plan p ON p.core_id = cd.id
            LEFT JOIN (
              SELECT latest_actual.*
              FROM sm_jobdesc_actual latest_actual
              JOIN (
                SELECT plandaily_id, MAX(created_at) AS latestCreatedAt
                FROM sm_jobdesc_actual
                GROUP BY plandaily_id
              ) latest
                ON latest.plandaily_id = latest_actual.plandaily_id
               AND latest.latestCreatedAt = latest_actual.created_at
            ) a ON a.plandaily_id = p.id
            LEFT JOIN master_job_types mjt ON mjt.id = cd.job_type_id
            LEFT JOIN sm_employee e ON e.employee_id = p.assigned_user_id
            WHERE cd.car_id = ?
              AND cd.panel_id IS NOT NULL
            ORDER BY cd.panel_id ASC, COALESCE(a.finish_time, a.start_time, a.created_at, p.task_date, cd.updated_at, cd.start_date, cd.deadline_date) ASC
          `,
          [params.unitId],
        ),
        pool.query<BomPhotoSlotRow[]>(
          `
            SELECT
              photo_source.panelId AS panelId,
              photo_source.slot AS slot,
              COUNT(*) AS photoCount,
              SUBSTRING_INDEX(
                GROUP_CONCAT(photo_source.photoUrl ORDER BY photo_source.photoAt DESC SEPARATOR '\n'),
                '\n',
                1
              ) AS latestPhotoUrl,
              DATE_FORMAT(MAX(photo_source.photoAt), '%Y-%m-%d %H:%i:%s') AS latestPhotoAt
            FROM (
              SELECT
                cd.panel_id AS panelId,
                CASE
                  WHEN tp.photo_type = 'BEFORE' THEN 'BEFORE'
                  WHEN tp.photo_type = 'AFTER' THEN 'AFTER'
                  ELSE 'EVIDENCE'
                END AS slot,
                tp.photo_url AS photoUrl,
                COALESCE(tp.uploaded_at, CURRENT_TIMESTAMP) AS photoAt
              FROM sm_work_photos_temp tp
              JOIN sm_jobdesc_actual a ON a.id = tp.actual_id
              JOIN sm_jobdesc_plan p ON p.id = a.plandaily_id
              JOIN sm_jobdesc_countdown cd ON cd.id = p.core_id
              WHERE cd.car_id = ?
                AND cd.panel_id IS NOT NULL
              UNION ALL
              SELECT
                cd.panel_id AS panelId,
                CASE
                  WHEN lp.photo_type = 'BEFORE' THEN 'BEFORE'
                  WHEN lp.photo_type = 'AFTER' THEN 'AFTER'
                  ELSE 'EVIDENCE'
                END AS slot,
                lp.photo_url AS photoUrl,
                COALESCE(lp.taken_at, lp.created_at) AS photoAt
              FROM sm_work_ledger_photos lp
              JOIN sm_work_ledger wl ON wl.id = lp.ledger_id
              JOIN sm_jobdesc_actual a ON a.id = wl.actual_id
              JOIN sm_jobdesc_plan p ON p.id = a.plandaily_id
              JOIN sm_jobdesc_countdown cd ON cd.id = p.core_id
              WHERE cd.car_id = ?
                AND cd.panel_id IS NOT NULL
            ) photo_source
            GROUP BY photo_source.panelId, photo_source.slot
          `,
          [params.unitId, params.unitId],
        ),
        pool.query<BomInventoryPositionRow[]>(
          `WITH canonical_links AS (
            SELECT a.master_panel_id panelId,a.balance_id balanceId,a.ended_at IS NULL activeLink
            FROM ${qualifyTable(this.warehouseDb, "wh_part_allocations")} a
            JOIN master_panels p ON p.id=a.master_panel_id WHERE p.car_id=?
            UNION ALL
            SELECT ci.master_panel_id,b.id,
              NOT EXISTS(SELECT 1 FROM ${qualifyTable(this.warehouseDb, "wh_part_allocations")} a WHERE a.balance_id=b.id AND a.ended_at IS NULL)
            FROM ${qualifyTable(this.warehouseDb, "wh_stock_card_items")} ci
            JOIN master_panels p ON p.id=ci.master_panel_id
            LEFT JOIN ${qualifyTable(this.warehouseDb, "wh_inventory_balances")} b ON b.stock_card_item_id=ci.id
            WHERE p.car_id=?
          )
          SELECT links.panelId,b.id balanceId,
            CASE WHEN links.activeLink=1 AND (b.qty>0 OR b.presence_active=1)
              AND (COALESCE(physical.current_car_id,sc.car_id) IS NULL OR COALESCE(physical.current_car_id,sc.car_id)=p.car_id)
              THEN 1 ELSE 0 END currentPosition,
            sl.label locationName,sl.location_type locationType,b.condition_code conditionCode,
            custodian.name custodianName,sc.id stockCardId,sc.entry_no entryNo
          FROM canonical_links links JOIN master_panels p ON p.id=links.panelId
          LEFT JOIN ${qualifyTable(this.warehouseDb, "wh_inventory_balances")} b ON b.id=links.balanceId
          LEFT JOIN ${qualifyTable(this.warehouseDb, "wh_inventory_items")} physical ON physical.id=b.inventory_item_id
          LEFT JOIN ${qualifyTable(this.warehouseDb, "wh_stock_card_items")} ci ON ci.id=b.stock_card_item_id
          LEFT JOIN ${warehouseStockCard} sc ON sc.id=ci.stock_card_id
          LEFT JOIN ${warehouseLocations} sl ON sl.id=b.location_id
          LEFT JOIN ${qualifyTable(this.warehouseDb, "wh_inventory_parties")} custodian ON custodian.id=b.custodian_party_id
          ORDER BY links.panelId,b.id`,
          [params.unitId, params.unitId],
        ),
      ]);

    const panelRows = panelRowsResult[0];
    const actualRows = actualRowsResult[0];
    const readyStockRows = readyStockRowsResult[0];
    const transferRows = transferRowsResult[0];
    const prRows = prRowsResult[0];
    const vendorRows = vendorRowsResult[0];
    const timelineRows = timelineRowsResult[0];
    const photoSlotRows = photoSlotRowsResult[0];
    const inventoryByPanel = new Map<number, BomInventoryPositionRow[]>();
    for (const row of inventoryPositionRowsResult[0]) {
      const positions = inventoryByPanel.get(row.panelId) ?? [];
      if (!positions.some(position => position.balanceId === row.balanceId && position.currentPosition === row.currentPosition)) positions.push(row);
      inventoryByPanel.set(row.panelId, positions);
    }
    const balanceIds = [...new Set(inventoryPositionRowsResult[0].filter(row => Number(row.currentPosition) === 1 && row.balanceId).map(row => row.balanceId!))];
    const readyBalanceIds = new Set<string>();
    if (balanceIds.length) {
      const connection = await pool.getConnection();
      try {
        for (const row of await getAvailability(connection, balanceIds, this.warehouseDb)) {
          if (parseQuantity(row.free_qty) > 0n) readyBalanceIds.add(row.id);
        }
      } finally { connection.release(); }
    }

    const actualByPanel = new Map<number, string>();
    for (const row of actualRows) {
      if (!actualByPanel.has(row.panelId)) {
        actualByPanel.set(row.panelId, row.actualId);
      }
    }

    const readyStockByPart = new Map<string, BomReadyStockRow>();
    for (const row of readyStockRows) {
      const key = normalizePartKey(row.partName);
      if (key && !readyStockByPart.has(key)) {
        readyStockByPart.set(key, row);
      }
    }

    const transferByPart = new Map<string, BomTransferRow>();
    for (const row of transferRows) {
      const key = normalizePartKey(row.itemName);
      if (key && !transferByPart.has(key)) {
        transferByPart.set(key, row);
      }
    }

    const prByPart = new Map<string, BomPrRow>();
    for (const row of prRows) {
      const key = normalizePartKey(row.itemName);
      if (key && !prByPart.has(key)) {
        prByPart.set(key, row);
      }
    }

    const vendorByPart = new Map<string, BomVendorRow>();
    for (const row of vendorRows) {
      const key = normalizePartKey(row.itemName);
      if (key && !vendorByPart.has(key)) {
        vendorByPart.set(key, row);
      }
    }

    const timelineByPanel = new Map<number, BomTimelineRow[]>();
    for (const row of timelineRows) {
      const bucket = timelineByPanel.get(row.panelId) ?? [];
      bucket.push(row);
      timelineByPanel.set(row.panelId, bucket);
    }

    const photosByPanel = new Map<number, BomPhotoSlotRow[]>();
    for (const row of photoSlotRows) {
      const bucket = photosByPanel.get(row.panelId) ?? [];
      bucket.push(row);
      photosByPanel.set(row.panelId, bucket);
    }

    const parts: BomFlatPart[] = panelRows.map((row) => {
      const canonical = inventoryByPanel.get(row.panelId);
      const positions = canonical?.filter(position => Number(position.currentPosition) === 1) ?? [];
      if (canonical) {
        const names = (field: "locationName" | "custodianName") => [...new Set(positions.map(position => position[field]).filter((name): name is string => Boolean(name)))].sort().join(" · ") || null;
        const conditions = [...new Set(positions.map(position => position.conditionCode))];
        row = { ...row,
          stockStatus: !positions.length ? null : positions.every(position => position.locationType === "GUDANG") ? "IN_STORAGE" : positions.every(position => position.locationType === "UNIT") ? "INSTALLED" : "RETRIEVED",
          locationName: names("locationName"), takenByName: names("custodianName"), locationDetail: null, dateOut: null,
          conditionType: conditions.length === 1 && ["BARU", "RESTORE", "BEKAS"].includes(conditions[0] ?? "") ? conditions[0] as BomPanelRow["conditionType"] : null,
        };
      }
      const category = row.category?.trim() || "Lainnya";
      const section = row.section?.trim() || "Tanpa Section";
      const label = row.partName?.trim() || "-";
      const partKey = normalizePartKey(label);
      const physicalStatus = resolvePhysicalStatus(row);
      const actualId = actualByPanel.get(row.panelId) ?? null;

      let logisticStatus: UnitBomLogisticStatus | null = null;
      let logisticReference: string | null = null;
      let logisticPath: string | null = null;

      if (physicalStatus === "DISASSEMBLED") {
        const transfer = canonical ? undefined : transferByPart.get(partKey);
        const readyStock = canonical ? positions.find(position => position.locationType === "GUDANG" && position.balanceId && readyBalanceIds.has(position.balanceId)) : readyStockByPart.get(partKey);
        const vendor = vendorByPart.get(partKey);
        const pr = prByPart.get(partKey);

        if (transfer) {
          logisticStatus = "CANNIBALIZED";
          logisticReference = transfer.sourceUnitName
            ? `Kanibal dari ${transfer.sourceUnitName}`
            : "Transfer donor";
          logisticPath = `/warehouse?section=stock-movements&tab=transactions&search=${encodeURIComponent(label)}`;
        } else if (readyStock) {
          logisticStatus = "READY_GUDANG";
          const location = "locationName" in readyStock ? readyStock.locationName : readyStock.locationLabel;
          logisticReference = location
            ? `Ready Gudang · ${location}`
            : `Ready Gudang · SC/${readyStock.entryNo ?? "-"}`;
          logisticPath = `/warehouse?section=stock-card&tab=stock-card&search=${encodeURIComponent(label)}`;
        } else if (vendor) {
          logisticStatus = "AT_VENDOR";
          logisticReference = `${vendor.wovNumber} · ${humanizeVendorStatus(vendor.status)}`;
          logisticPath = `/vendor/${vendor.wovId}`;
        } else if (pr) {
          logisticStatus = "ORDER_PR";
          logisticReference = `${pr.prNumber} · ${humanizePrStatus(pr.itemStatus)}`;
          logisticPath = `/pr/${pr.prId}`;
        }
      }

      return {
        panelId: row.panelId,
        category,
        section,
        label,
        physicalStatus,
        divisionId: row.divisionId,
        divisionName: row.divisionName,
        progressPercent: Number(row.progressPercent ?? 0),
        remainingHours: Number(row.remainingHours ?? 0),
        actualId,
        logisticStatus,
        logisticReference,
        logisticPath,
        stockStatus: row.stockStatus,
        conditionType: row.conditionType,
        locationName: row.locationName,
        locationDetail: row.locationDetail,
        takenByName: row.takenByName,
        dateOut: row.dateOut,
        jobStatus: row.jobStatus,
        qcLastStatus: row.qcLastStatus,
        deadlineDate: row.deadlineDate,
        countRevisi: row.countRevisi === null ? null : Number(row.countRevisi),
        activeCountdownId: row.activeCountdownId,
        activeJobName: row.activeJobName,
        activeTargetHours: row.activeTargetHours === null ? null : Number(row.activeTargetHours),
        isLocked: Number(row.isLocked ?? 0) > 0,
        currentDivisionName: row.currentDivisionName,
        detail: {
          workStatusLabel: workStatusLabel(physicalStatus),
          isLocked: Number(row.isLocked ?? 0) > 0,
          timeline: buildTimeline(row, timelineByPanel.get(row.panelId) ?? []),
          photos: defaultPhotoSlots(photosByPanel.get(row.panelId) ?? []),
          documents: buildBomDocuments({
            logisticStatus,
            logisticReference,
            logisticPath,
          }),
        },
      };
    });

    return {
      unitId: params.unitId,
      summary: {
        totalParts: parts.length,
        installedParts: parts.filter((part) => part.physicalStatus === "INSTALLED").length,
        inDivisionParts: parts.filter((part) => part.physicalStatus === "IN_DIVISION").length,
        disassembledParts: parts.filter((part) => part.physicalStatus === "DISASSEMBLED").length,
      },
      tree: buildBomTree(parts),
    };
  }

  private panelOperationalStatusSql(alias = "mp"): string {
    const purchasePrHeader = qualifyTable(this.purchaseDb, "pur_pr_header");
    const vendorTable = qualifyTable(this.purchaseDb, "vnd_wo_vendor");

    return `
      CASE WHEN
        EXISTS (
          SELECT 1
          FROM sm_jobdesc_countdown active_countdown
          WHERE active_countdown.car_id = ${alias}.car_id
            AND active_countdown.panel_id = ${alias}.id
            AND UPPER(COALESCE(active_countdown.status, 'PLAN')) NOT IN ('DONE', 'CANCEL', 'CANCELLED')
        )
        OR EXISTS (
          SELECT 1
          FROM sm_jobdesc_wo active_wo
          WHERE active_wo.car_id = ${alias}.car_id
            AND active_wo.master_panel_id = ${alias}.id
            AND UPPER(COALESCE(active_wo.status, 'SUBMITTED')) NOT IN ('DONE', 'REJECTED', 'CLOSED', 'CANCEL', 'CANCELLED')
        )
        OR EXISTS (
          SELECT 1
          FROM ${purchasePrHeader} active_pr
          WHERE active_pr.car_id = ${alias}.car_id
            AND active_pr.master_panel_id = ${alias}.id
            AND UPPER(COALESCE(active_pr.status, 'OPEN')) NOT IN ('ARRIVED', 'REJECTED', 'CANCELLED')
        )
        OR EXISTS (
          SELECT 1
          FROM ${vendorTable} active_wov
          LEFT JOIN sm_jobdesc_countdown wov_countdown
            ON wov_countdown.id = active_wov.core_id
           AND wov_countdown.car_id = active_wov.car_id
          LEFT JOIN ${purchasePrHeader} wov_pr
            ON wov_pr.id = active_wov.pr_id
           AND wov_pr.car_id = active_wov.car_id
          WHERE active_wov.car_id = ${alias}.car_id
            AND COALESCE(wov_countdown.panel_id, wov_pr.master_panel_id) = ${alias}.id
            AND UPPER(COALESCE(active_wov.status, 'OPEN')) NOT IN ('RECEIVED', 'REJECTED', 'CANCELLED')
        )
      THEN 'PROSES'
      WHEN EXISTS (
        SELECT 1
        FROM sm_jobdesc_countdown completed_countdown
        WHERE completed_countdown.car_id = ${alias}.car_id
          AND completed_countdown.panel_id = ${alias}.id
          AND UPPER(COALESCE(completed_countdown.status, 'PLAN')) = 'DONE'
      ) OR UPPER(COALESCE(${alias}.current_status, '')) IN ('DONE', 'SELESAI', 'FINISH', 'FINISHED', 'COMPLETED', 'COMPLETE') THEN 'SELESAI'
      ELSE 'MENUNGGU' END AS operationalStatus`;
  }

  private async findUnitPanelRow(pool: Pick<Pool, "query">, unitId: string, panelId: number) {
    const schema = await this.getMasterPanelInventorySchema(pool);
    const qtySelect = schema.hasQty ? "COALESCE(mp.qty, 1)" : "1";

    const [rows] = await pool.query<UnitPanelRow[]>(
      `
        SELECT
          mp.id,
          mp.car_id AS carId,
          mp.component_id AS componentId,
          mp.panel_id AS catalogPanelId,
          NULL AS code,
          mp.alias_name AS aliasName,
          mp.part_number AS partNumber,
          mp.source_part AS sourcePart,
          mp.initial_condition AS initialCondition,
          mp.current_status AS currentStatus,
          ${this.panelOperationalStatusSql("mp")},
          mp.location AS location,
          mp.notes AS notes,
          COALESCE(countdown_summary.totalJobdesc, 0) AS totalJobdesc,
          COALESCE(countdown_summary.totalHours, 0) AS totalHours,
          COALESCE(countdown_summary.totalActualHours, 0) AS totalActualHours,
          COALESCE(countdown_summary.remainingHours, 0) AS remainingHours,
          COALESCE(countdown_summary.progressPercent, 0) AS progressPercent,
          ${schema.hasParent ? "mp.parent_id" : "NULL"} AS parentId,
          NULL AS sourceGeneralId,
          COALESCE(NULLIF(TRIM(mp.panel_name), ''), NULLIF(TRIM(mp.component_name), ''), 'Tanpa Panel') AS section,
          COALESCE(NULLIF(TRIM(mp.name_part), ''), NULLIF(TRIM(mp.panel_name), ''), '-') AS name,
          NULLIF(TRIM(mp.component_name), '') AS category,
          1 AS isActive,
          0 AS sortOrder,
          ${qtySelect} AS qty,
          ${masterPanelLocationSql("mp")} AS defaultLocationType,
          ${masterPanelStockStatusSql("mp")} AS defaultStockStatus,
          ${masterPanelConditionSql("mp")} AS defaultConditionType,
          COALESCE(countdown_summary.totalJobdesc, 0) AS countdownUsageCount,
          COUNT(DISTINCT cps.id) AS statusUsageCount,
          ${schema.hasParent ? "(SELECT COUNT(*) FROM master_panels child WHERE child.car_id = mp.car_id AND child.parent_id = mp.id)" : "0"} AS childCount,
          DATE_FORMAT(mp.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
          DATE_FORMAT(mp.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt
        FROM master_panels mp
        LEFT JOIN (
          SELECT
            panel_id,
            COUNT(*) AS totalJobdesc,
            SUM(CASE WHEN UPPER(COALESCE(status, 'PLAN')) NOT IN ('DONE', 'CANCEL', 'CANCELLED') THEN 1 ELSE 0 END) AS activeJobdesc,
            ROUND(SUM(COALESCE(target_hours, target_hours_initial, 0)), 2) AS totalHours,
            ROUND(SUM(COALESCE(total_actual_hours, 0)), 2) AS totalActualHours,
            ROUND(SUM(COALESCE(remaining_hours, 0)), 2) AS remainingHours,
            ROUND(CASE
              WHEN COUNT(*) = 0 THEN 0
              WHEN SUM(CASE WHEN UPPER(COALESCE(status, 'PLAN')) = 'DONE' THEN 1 ELSE 0 END) = COUNT(*) THEN 100
              WHEN SUM(COALESCE(target_hours, target_hours_initial, 0)) > 0 THEN 100 * SUM(CASE
                WHEN UPPER(COALESCE(status, 'PLAN')) = 'DONE' THEN COALESCE(target_hours, target_hours_initial, 0)
                ELSE COALESCE(target_hours, target_hours_initial, 0) * LEAST(100, GREATEST(0, COALESCE(actual_progress_percent, 0))) / 100
              END) / SUM(COALESCE(target_hours, target_hours_initial, 0))
              ELSE AVG(CASE
                WHEN UPPER(COALESCE(status, 'PLAN')) = 'DONE' THEN 100
                ELSE COALESCE(actual_progress_percent, 0)
              END)
            END, 2) AS progressPercent
          FROM sm_jobdesc_countdown
          GROUP BY panel_id
        ) countdown_summary ON countdown_summary.panel_id = mp.id
        LEFT JOIN sm_car_panel_status cps
          ON cps.panel_id = mp.id
         AND cps.car_id = mp.car_id
        WHERE mp.car_id = ?
          AND mp.id = ?
        GROUP BY
          mp.id,
          mp.car_id,
          mp.component_id,
          mp.panel_id,
          mp.alias_name,
          mp.part_number,
          mp.source_part,
          mp.initial_condition,
          mp.current_status,
          mp.location,
          mp.notes,
          countdown_summary.totalJobdesc,
          countdown_summary.activeJobdesc,
          countdown_summary.totalHours,
          countdown_summary.totalActualHours,
          countdown_summary.remainingHours,
          countdown_summary.progressPercent,
          mp.panel_name,
          mp.component_name,
          mp.name_part,
          ${schema.hasQty ? "mp.qty," : ""}
          ${schema.hasParent ? "mp.parent_id," : ""}
          mp.created_at,
          mp.updated_at
        LIMIT 1
      `,
      [unitId, panelId],
    );

    return rows[0] ?? null;
  }

  async findUnitPanels(params: ScopeParams & { unitId: string }): Promise<UnitPanelCollection | null> {
    const unitSummary = await this.findUnitSummary(params);
    if (!unitSummary || unitSummary.unitType === "VIRTUAL") {
      return null;
    }

    const pool = this.poolFactory();
    const schema = await this.getMasterPanelInventorySchema(pool);
    const qtySelect = schema.hasQty ? "COALESCE(mp.qty, 1)" : "1";

    const [rows] = await pool.query<UnitPanelRow[]>(
      `
        SELECT
          mp.id,
          mp.car_id AS carId,
          mp.component_id AS componentId,
          mp.panel_id AS catalogPanelId,
          NULL AS code,
          mp.alias_name AS aliasName,
          mp.part_number AS partNumber,
          mp.source_part AS sourcePart,
          mp.initial_condition AS initialCondition,
          mp.current_status AS currentStatus,
          ${this.panelOperationalStatusSql("mp")},
          mp.location AS location,
          mp.notes AS notes,
          COALESCE(countdown_summary.totalJobdesc, 0) AS totalJobdesc,
          COALESCE(countdown_summary.totalHours, 0) AS totalHours,
          COALESCE(countdown_summary.totalActualHours, 0) AS totalActualHours,
          COALESCE(countdown_summary.remainingHours, 0) AS remainingHours,
          COALESCE(countdown_summary.progressPercent, 0) AS progressPercent,
          ${schema.hasParent ? "mp.parent_id" : "NULL"} AS parentId,
          NULL AS sourceGeneralId,
          COALESCE(NULLIF(TRIM(mp.panel_name), ''), NULLIF(TRIM(mp.component_name), ''), 'Tanpa Panel') AS section,
          COALESCE(NULLIF(TRIM(mp.name_part), ''), NULLIF(TRIM(mp.panel_name), ''), '-') AS name,
          NULLIF(TRIM(mp.component_name), '') AS category,
          1 AS isActive,
          0 AS sortOrder,
          ${qtySelect} AS qty,
          ${masterPanelLocationSql("mp")} AS defaultLocationType,
          ${masterPanelStockStatusSql("mp")} AS defaultStockStatus,
          ${masterPanelConditionSql("mp")} AS defaultConditionType,
          COALESCE(countdown_summary.totalJobdesc, 0) AS countdownUsageCount,
          COUNT(DISTINCT cps.id) AS statusUsageCount,
          ${schema.hasParent ? "(SELECT COUNT(*) FROM master_panels child WHERE child.car_id = mp.car_id AND child.parent_id = mp.id)" : "0"} AS childCount,
          DATE_FORMAT(mp.created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
          DATE_FORMAT(mp.updated_at, '%Y-%m-%d %H:%i:%s') AS updatedAt
        FROM master_panels mp
        LEFT JOIN (
          SELECT
            panel_id,
            COUNT(*) AS totalJobdesc,
            SUM(CASE WHEN UPPER(COALESCE(status, 'PLAN')) NOT IN ('DONE', 'CANCEL', 'CANCELLED') THEN 1 ELSE 0 END) AS activeJobdesc,
            ROUND(SUM(COALESCE(target_hours, target_hours_initial, 0)), 2) AS totalHours,
            ROUND(SUM(COALESCE(total_actual_hours, 0)), 2) AS totalActualHours,
            ROUND(SUM(COALESCE(remaining_hours, 0)), 2) AS remainingHours,
            ROUND(CASE
              WHEN COUNT(*) = 0 THEN 0
              WHEN SUM(CASE WHEN UPPER(COALESCE(status, 'PLAN')) = 'DONE' THEN 1 ELSE 0 END) = COUNT(*) THEN 100
              WHEN SUM(COALESCE(target_hours, target_hours_initial, 0)) > 0 THEN 100 * SUM(CASE
                WHEN UPPER(COALESCE(status, 'PLAN')) = 'DONE' THEN COALESCE(target_hours, target_hours_initial, 0)
                ELSE COALESCE(target_hours, target_hours_initial, 0) * LEAST(100, GREATEST(0, COALESCE(actual_progress_percent, 0))) / 100
              END) / SUM(COALESCE(target_hours, target_hours_initial, 0))
              ELSE AVG(CASE
                WHEN UPPER(COALESCE(status, 'PLAN')) = 'DONE' THEN 100
                ELSE COALESCE(actual_progress_percent, 0)
              END)
            END, 2) AS progressPercent
          FROM sm_jobdesc_countdown
          GROUP BY panel_id
        ) countdown_summary ON countdown_summary.panel_id = mp.id
        LEFT JOIN sm_car_panel_status cps
          ON cps.panel_id = mp.id
         AND cps.car_id = mp.car_id
        WHERE mp.car_id = ?
        GROUP BY
          mp.id,
          mp.car_id,
          mp.component_id,
          mp.panel_id,
          mp.alias_name,
          mp.part_number,
          mp.source_part,
          mp.initial_condition,
          mp.current_status,
          mp.location,
          mp.notes,
          countdown_summary.totalJobdesc,
          countdown_summary.activeJobdesc,
          countdown_summary.totalHours,
          countdown_summary.totalActualHours,
          countdown_summary.remainingHours,
          countdown_summary.progressPercent,
          mp.panel_name,
          mp.component_name,
          mp.name_part,
          ${schema.hasQty ? "mp.qty," : ""}
          ${schema.hasParent ? "mp.parent_id," : ""}
          mp.created_at,
          mp.updated_at
        ORDER BY
          mp.component_name ASC,
          mp.panel_name ASC,
          mp.name_part ASC,
          mp.id ASC
      `,
      [params.unitId],
    );

    return {
      unitId: params.unitId,
      tree: buildUnitPanelTree(rows),
    };
  }

  async findUnitPanelDetail(params: ScopeParams & { unitId: string; panelId: number; canViewMaterials?: boolean; canViewInventory?: boolean; unitAccessScope?: AuthScope }): Promise<UnitPanelDetail | null> {
    const unitSummary = await this.findUnitSummary({ ...params, scope: params.unitAccessScope ?? params.scope });
    if (!unitSummary || unitSummary.unitType === "VIRTUAL") {
      return null;
    }

    const pool = this.poolFactory();
    const row = await this.findUnitPanelRow(pool, params.unitId, params.panelId);
    if (!row) {
      return null;
    }

    const panel = mapUnitPanelRecord(row);
    const purchasePrHeader = qualifyTable(this.purchaseDb, "pur_pr_header");
    const vendorTable = qualifyTable(this.purchaseDb, "vnd_wo_vendor");
    const divisionWhereParams: unknown[] = [];
    let divisionWhere = "";
    if (!params.scope.canViewAllUnits) {
      if (params.scope.divisionIds.length > 0) {
        divisionWhere = `WHERE d.id IN (${params.scope.divisionIds.map(() => "?").join(", ")})`;
        divisionWhereParams.push(...params.scope.divisionIds);
      } else {
        divisionWhere = "WHERE 1 = 0";
      }
    }

    const [
      imageRows,
      countdownRows,
      jobdescRows,
      prRows,
      woRows,
      wovRows,
      divisionRows,
      jobTypeRows,
    ] = await Promise.all([
      pool.query<UnitPanelImageRow[]>(
        `
          SELECT
            id,
            part_id AS partId,
            url_image AS fileUrl,
            caption,
            sort_order AS sortOrder,
            DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt
          FROM masterpanel_images
          WHERE part_id = ?
          ORDER BY sort_order ASC, id ASC
        `,
        [params.panelId],
      ),
      pool.query<UnitPanelActivityRow[]>(
        `
          SELECT
            'COUNTDOWN' AS type,
            cd.id AS id,
            COALESCE(mjt.job_name, cd.work_description, 'Countdown') AS title,
            COALESCE(cd.status, 'PLAN') AS status,
            DATE_FORMAT(COALESCE(cd.updated_at, cd.created_at), '%Y-%m-%d %H:%i:%s') AS date,
            CONCAT('/countdown/', cd.id) AS url,
            ROUND(COALESCE(cd.target_hours, cd.target_hours_initial, 0), 2) AS targetHours,
            ROUND(COALESCE(cd.remaining_hours, 0), 2) AS remainingHours,
            ROUND(COALESCE(cd.actual_progress_percent, 0), 2) AS progressPercent,
            ? AS carId,
            ? AS unitName,
            division.name AS divisionName,
            cd.pic_plan AS picPlan,
            pic.full_name AS picName,
            mp.panel_name AS sectionName,
            mp.name_part AS panelName,
            mjt.job_name AS jobTypeName,
            cd.temuan_awal AS temuanAwal,
            cd.keterangan AS keterangan,
            ROUND(COALESCE(cd.target_hours_initial, 0), 2) AS targetHoursInitial,
            ROUND(COALESCE(cd.total_actual_hours, 0), 2) AS totalActualHours,
            DATE_FORMAT(cd.deadline_date, '%Y-%m-%d') AS deadlineDate,
            CASE WHEN cd.deadline_date IS NOT NULL AND cd.deadline_date < CURDATE() AND COALESCE(cd.status, 'PLAN') <> 'DONE' THEN 1 ELSE 0 END AS isOverdue
          FROM sm_jobdesc_countdown cd
          LEFT JOIN master_job_types mjt ON mjt.id = cd.job_type_id
          LEFT JOIN sm_divisi division ON division.id = cd.division_id
          LEFT JOIN master_panels mp ON mp.id = cd.panel_id
          LEFT JOIN sm_employee pic ON pic.employee_id = cd.pic_plan
          WHERE cd.car_id = ?
            AND cd.panel_id = ?
        `,
        [params.unitId, unitSummary.unitName, params.unitId, params.panelId],
      ),
      pool.query<UnitPanelActivityRow[]>(
        `
          SELECT
            'JOBDESC' AS type,
            p.id AS id,
            COALESCE(NULLIF(TRIM(p.jobdescription), ''), mjt.job_name, cd.work_description, 'Jobdesc') AS title,
            COALESCE(p.status, cd.status, 'PLAN') AS status,
            DATE_FORMAT(COALESCE(p.created_at, cd.updated_at, cd.created_at), '%Y-%m-%d %H:%i:%s') AS date,
            CONCAT('/job-plan?planId=', p.id) AS url,
            cd.division_id AS divisionId,
            ROUND(COALESCE(TIME_TO_SEC(p.dailyTargetHours) / 3600, cd.target_hours, cd.target_hours_initial, 0), 2) AS targetHours,
            ROUND(COALESCE(cd.remaining_hours, 0), 2) AS remainingHours,
            ROUND(COALESCE(cd.actual_progress_percent, 0), 2) AS progressPercent
          FROM sm_jobdesc_plan p
          JOIN sm_jobdesc_countdown cd ON cd.id = p.core_id
          LEFT JOIN master_job_types mjt ON mjt.id = cd.job_type_id
          WHERE cd.car_id = ?
            AND cd.panel_id = ?
        `,
        [params.unitId, params.panelId],
      ),
      pool.query<UnitPanelActivityRow[]>(
        `
          SELECT
            'PR' AS type,
            h.id AS id,
            COALESCE(h.pr_number, 'PR') AS title,
            COALESCE(h.status, h.acc_tracking, 'OPEN') AS status,
            DATE_FORMAT(COALESCE(h.updated_at, h.created_at), '%Y-%m-%d %H:%i:%s') AS date,
            CONCAT('/pr/', h.id) AS url,
            NULL AS targetHours,
            NULL AS remainingHours,
            NULL AS progressPercent,
            h.pr_number AS prNumber,
            ? AS unitName,
            h.division_name AS divisionName,
            h.requested_by_name AS requestedByName,
            h.acc_tracking AS accTracking,
            h.status AS status,
            (
              SELECT COUNT(*)
              FROM ${qualifyTable(this.purchaseDb, "pur_pr_items")} item
              WHERE item.pr_id = h.id
            ) AS totalItems,
            COALESCE((
              SELECT GROUP_CONCAT(item.item_name ORDER BY item.id SEPARATOR ', ')
              FROM ${qualifyTable(this.purchaseDb, "pur_pr_items")} item
              WHERE item.pr_id = h.id
                AND item.item_name IS NOT NULL
                AND item.item_name <> ''
            ), '') AS itemSummary,
            COALESCE((
              SELECT GROUP_CONCAT(DISTINCT item.vendor_name ORDER BY item.vendor_name SEPARATOR ', ')
              FROM ${qualifyTable(this.purchaseDb, "pur_pr_items")} item
              WHERE item.pr_id = h.id
                AND item.vendor_name IS NOT NULL
                AND item.vendor_name <> ''
            ), '-') AS vendorSummary,
            GREATEST(DATEDIFF(CURDATE(), DATE(COALESCE(h.created_at, NOW()))), 0) AS agingDays,
            LEAST(GREATEST(DATEDIFF(CURDATE(), DATE(COALESCE(h.created_at, NOW()))) * 10, 0), 100) AS riskScore
          FROM ${purchasePrHeader} h
          WHERE h.car_id = ?
            AND h.master_panel_id = ?
        `,
        [unitSummary.unitName, params.unitId, params.panelId],
      ),
      pool.query<UnitPanelActivityRow[]>(
        `
          SELECT
            'WO' AS type,
            w.id AS id,
            COALESCE(w.wo_number, w.job_detail, 'WO') AS title,
            COALESCE(w.status, 'SUBMITTED') AS status,
            DATE_FORMAT(COALESCE(w.updated_at, w.created_at), '%Y-%m-%d %H:%i:%s') AS date,
            CONCAT('/wo/', w.id) AS url,
            ROUND(COALESCE(cd.target_hours, cd.target_hours_initial, 0), 2) AS targetHours,
            ROUND(COALESCE(cd.remaining_hours, 0), 2) AS remainingHours,
            ROUND(COALESCE(cd.actual_progress_percent, 0), 2) AS progressPercent,
            w.wo_number AS woNumber,
            ? AS unitName,
            DATE_FORMAT(w.request_date, '%Y-%m-%d') AS requestDate,
            from_div.name AS fromDivisionName,
            to_div.name AS toDivisionName,
            w.job_detail AS jobDetail,
            w.estimated_hours AS estimatedHours,
            COALESCE(w.is_priority, 0) AS isPriority,
            cd.id AS linkedCountdownId,
            GREATEST(TIMESTAMPDIFF(HOUR, COALESCE(w.created_at, NOW()), NOW()), 0) AS agingHours,
            LEAST(GREATEST(TIMESTAMPDIFF(HOUR, COALESCE(w.created_at, NOW()), NOW()), 0), 100) AS agingScore
          FROM sm_jobdesc_wo w
          LEFT JOIN sm_jobdesc_countdown cd
            ON cd.ref_taks_id = w.id
           AND cd.car_id = ?
           AND cd.panel_id = ?
          LEFT JOIN sm_divisi from_div ON from_div.id = w.from_div_id
          LEFT JOIN sm_divisi to_div ON to_div.id = w.to_div_id
          WHERE w.car_id = ?
            AND w.master_panel_id = ?

          UNION

          SELECT
            'WO' AS type,
            w.id AS id,
            COALESCE(w.wo_number, w.job_detail, 'WO') AS title,
            COALESCE(w.status, 'SUBMITTED') AS status,
            DATE_FORMAT(COALESCE(w.updated_at, w.created_at), '%Y-%m-%d %H:%i:%s') AS date,
            CONCAT('/wo/', w.id) AS url,
            ROUND(COALESCE(cd.target_hours, cd.target_hours_initial, 0), 2) AS targetHours,
            ROUND(COALESCE(cd.remaining_hours, 0), 2) AS remainingHours,
            ROUND(COALESCE(cd.actual_progress_percent, 0), 2) AS progressPercent,
            w.wo_number AS woNumber,
            ? AS unitName,
            DATE_FORMAT(w.request_date, '%Y-%m-%d') AS requestDate,
            from_div.name AS fromDivisionName,
            to_div.name AS toDivisionName,
            w.job_detail AS jobDetail,
            w.estimated_hours AS estimatedHours,
            COALESCE(w.is_priority, 0) AS isPriority,
            cd.id AS linkedCountdownId,
            GREATEST(TIMESTAMPDIFF(HOUR, COALESCE(w.created_at, NOW()), NOW()), 0) AS agingHours,
            LEAST(GREATEST(TIMESTAMPDIFF(HOUR, COALESCE(w.created_at, NOW()), NOW()), 0), 100) AS agingScore
          FROM sm_jobdesc_countdown cd
          JOIN sm_jobdesc_wo w ON w.id = cd.ref_taks_id
          LEFT JOIN sm_divisi from_div ON from_div.id = w.from_div_id
          LEFT JOIN sm_divisi to_div ON to_div.id = w.to_div_id
          WHERE cd.car_id = ?
            AND cd.panel_id = ?
        `,
        [unitSummary.unitName, params.unitId, params.panelId, params.unitId, params.panelId, unitSummary.unitName, params.unitId, params.panelId],
      ),
      pool.query<UnitPanelActivityRow[]>(
        `
          SELECT DISTINCT
            'WOV' AS type,
            w.id AS id,
            COALESCE(w.wov_number, w.item_name, 'WOV') AS title,
            COALESCE(w.status, 'OPEN') AS status,
            DATE_FORMAT(COALESCE(w.updated_at, w.created_at), '%Y-%m-%d %H:%i:%s') AS date,
            CONCAT('/vendor/', w.id) AS url,
            NULL AS targetHours,
            NULL AS remainingHours,
            NULL AS progressPercent,
            w.wov_number AS wovNumber,
            ? AS unitName,
            w.vendor_name AS vendorName,
            w.item_name AS itemName,
            w.acc_tracking AS accTracking,
            DATE_FORMAT(w.target_date_return, '%Y-%m-%d') AS targetDateReturn,
            w.qc_status AS qcStatus,
            GREATEST(DATEDIFF(CURDATE(), DATE(COALESCE(w.created_at, NOW()))), 0) AS agingDays,
            LEAST(GREATEST(DATEDIFF(CURDATE(), DATE(COALESCE(w.created_at, NOW()))) * 10, 0), 100) AS riskScore
          FROM ${vendorTable} w
          LEFT JOIN sm_jobdesc_countdown cd
            ON cd.id = w.core_id
           AND cd.car_id = ?
           AND cd.panel_id = ?
          LEFT JOIN ${purchasePrHeader} pr
            ON pr.id = w.pr_id
           AND pr.car_id = ?
           AND pr.master_panel_id = ?
          WHERE w.car_id = ?
            AND (cd.id IS NOT NULL OR pr.id IS NOT NULL)
        `,
        [unitSummary.unitName, params.unitId, params.panelId, params.unitId, params.panelId, params.unitId],
      ),
      pool.query<UnitPanelReferenceOptionRow[]>(
        `
          SELECT
            d.id AS value,
            d.name AS label,
            d.code AS code,
            d.parent_id AS parentId,
            parent.name AS parentName,
            parent.code AS parentCode
          FROM sm_divisi d
          LEFT JOIN sm_divisi parent ON parent.id = d.parent_id
          ${divisionWhere}
          ORDER BY d.name ASC
        `,
        divisionWhereParams,
      ),
      pool.query<UnitPanelReferenceOptionRow[]>(
        `
          SELECT
            mjt.id AS value,
            mjt.job_name AS label,
            mjt.division_id AS divisionId,
            division.name AS divisionName,
            division.parent_id AS divisionParentId,
            parent.name AS divisionParentName,
            parent.code AS divisionParentCode
          FROM master_job_types mjt
          LEFT JOIN sm_divisi division ON division.id = mjt.division_id
          LEFT JOIN sm_divisi parent ON parent.id = division.parent_id
          WHERE mjt.job_name IS NOT NULL
          ORDER BY mjt.job_name ASC
        `,
      ),
    ]);

    const activityMap = new Map<string, UnitPanelActivity>();
    for (const activity of [
      ...countdownRows[0],
      ...jobdescRows[0],
      ...prRows[0],
      ...woRows[0],
      ...wovRows[0],
    ]) {
      activityMap.set(`${activity.type}:${activity.id}`, {
        type: activity.type,
        id: String(activity.id),
        title: activity.title?.trim() || activity.type,
        status: activity.status,
        date: activity.date,
        url: activity.url,
        metadata: {
          divisionId: activity.divisionId == null ? null : Number(activity.divisionId),
          targetHours: activity.targetHours === null ? null : Number(activity.targetHours),
          remainingHours: activity.remainingHours === null ? null : Number(activity.remainingHours),
          progressPercent: activity.progressPercent === null ? null : Number(activity.progressPercent),
          ...(activity.type === "WO" ? {
            woNumber: activity.woNumber ?? null,
            unitName: activity.unitName ?? null,
            requestDate: activity.requestDate ?? null,
            fromDivisionName: activity.fromDivisionName ?? null,
            toDivisionName: activity.toDivisionName ?? null,
            jobDetail: activity.jobDetail ?? null,
            estimatedHours: activity.estimatedHours === null || activity.estimatedHours === undefined ? null : Number(activity.estimatedHours),
            isPriority: mapTinyIntBoolean(activity.isPriority),
            linkedCountdownId: activity.linkedCountdownId ?? null,
            agingHours: activity.agingHours === null || activity.agingHours === undefined ? null : Number(activity.agingHours),
            agingScore: activity.agingScore === null || activity.agingScore === undefined ? null : Number(activity.agingScore),
          } : {}),
          ...(activity.type === "COUNTDOWN" ? {
            carId: activity.carId ?? null,
            unitName: activity.unitName ?? null,
            divisionName: activity.divisionName ?? null,
            picPlan: activity.picPlan ?? null,
            picName: activity.picName ?? null,
            sectionName: activity.sectionName ?? null,
            panelName: activity.panelName ?? null,
            jobTypeName: activity.jobTypeName ?? null,
            temuanAwal: activity.temuanAwal ?? null,
            keterangan: activity.keterangan ?? null,
            totalActualHours: activity.totalActualHours === null || activity.totalActualHours === undefined ? null : Number(activity.totalActualHours),
            deadlineDate: activity.deadlineDate ?? null,
            isOverdue: mapTinyIntBoolean(activity.isOverdue),
          } : {}),
          ...(activity.type === "PR" ? {
            prNumber: activity.prNumber ?? null,
            unitName: activity.unitName ?? null,
            divisionName: activity.divisionName ?? null,
            requestedByName: activity.requestedByName ?? null,
            accTracking: activity.accTracking ?? null,
            totalItems: activity.totalItems === null || activity.totalItems === undefined ? null : Number(activity.totalItems),
            itemSummary: activity.itemSummary ?? null,
            vendorSummary: activity.vendorSummary ?? null,
            agingDays: activity.agingDays === null || activity.agingDays === undefined ? null : Number(activity.agingDays),
            riskScore: activity.riskScore === null || activity.riskScore === undefined ? null : Number(activity.riskScore),
          } : {}),
          ...(activity.type === "WOV" ? {
            wovNumber: activity.wovNumber ?? null,
            unitName: activity.unitName ?? null,
            vendorName: activity.vendorName ?? null,
            itemName: activity.itemName ?? null,
            accTracking: activity.accTracking ?? null,
            targetDateReturn: activity.targetDateReturn ?? null,
            qcStatus: activity.qcStatus ?? null,
            agingDays: activity.agingDays === null || activity.agingDays === undefined ? null : Number(activity.agingDays),
            riskScore: activity.riskScore === null || activity.riskScore === undefined ? null : Number(activity.riskScore),
          } : {}),
        },
      });
    }

    const activities = [...activityMap.values()].sort((left, right) => {
      const leftTime = left.date ? Date.parse(left.date) : 0;
      const rightTime = right.date ? Date.parse(right.date) : 0;
      return rightTime - leftTime;
    });

    const summary = activities.reduce(
      (current, activity) => {
        const targetHours = Number(activity.metadata.targetHours ?? 0);
        const remainingHours = Number(activity.metadata.remainingHours ?? 0);
        const progressPercent = Number(activity.metadata.progressPercent ?? 0);
        const next = { ...current };
        if (activity.type === "COUNTDOWN") next.countdown += 1;
        if (activity.type === "JOBDESC") next.jobdesc += 1;
        if (activity.type === "PR") next.pr += 1;
        if (activity.type === "WO") next.wo += 1;
        if (activity.type === "WOV") next.wov += 1;
        return {
          ...next,
          totalHours: next.totalHours + (Number.isFinite(targetHours) ? targetHours : 0),
          remainingHours: next.remainingHours + (Number.isFinite(remainingHours) ? remainingHours : 0),
          progressSamples: progressPercent > 0 ? next.progressSamples + 1 : next.progressSamples,
          progressTotal: progressPercent > 0 ? next.progressTotal + progressPercent : next.progressTotal,
        };
      },
      { countdown: 0, jobdesc: 0, pr: 0, wo: 0, wov: 0, totalHours: 0, remainingHours: 0, progressSamples: 0, progressTotal: 0 },
    );

    const [materials, inventory] = await Promise.all([
      findPartMaterials(pool, this.warehouseDb, params),
      findPartInventory(pool, this.warehouseDb, params),
    ]);
    return {
      ...materials,
      ...inventory,
      ...((materials.warnings?.length || inventory.warnings?.length) ? { warnings: [...(materials.warnings ?? []), ...(inventory.warnings ?? [])] } : {}),
      unitId: params.unitId,
      panel,
      images: imageRows[0].map((image) => ({
        id: Number(image.id),
        partId: Number(image.partId),
        fileUrl: image.fileUrl,
        caption: image.caption,
        sortOrder: Number(image.sortOrder ?? 0),
        createdAt: image.createdAt,
      })),
      summary: {
        countdown: summary.countdown,
        jobdesc: summary.jobdesc,
        pr: summary.pr,
        wo: summary.wo,
        wov: summary.wov,
        totalHours: panel.totalHours ?? 0,
        remainingHours: panel.remainingHours ?? 0,
        progressPercent: panel.progressPercent,
      },
      activities,
      countdownReferences: {
        divisions: divisionRows[0].map(mapUnitPanelReference),
        units: [{
          label: unitSummary.unitName,
          value: params.unitId,
        }],
        panels: [{
          label: panel.name,
          value: String(panel.id),
          carId: params.unitId,
          section: panel.section,
          category: panel.category,
        }],
        sections: [{
          label: panel.section,
          value: panel.section,
        }],
        jobTypes: jobTypeRows[0].map(mapUnitPanelReference),
        taskCategories: [
          { label: "Main", value: "MAIN" },
          { label: "Additional", value: "ADDITIONAL" },
        ],
      } satisfies UnitPanelCountdownReferences,
    };
  }

  async findGeneralUnitPanels(params: GeneralUnitPanelSearchParams): Promise<UnitPanelGeneralCollection> {
    if (!params.scope.canViewAllUnits && !params.scope.canViewAssignedUnits && params.scope.divisionIds.length === 0) {
      throw new Error("SCOPE_FORBIDDEN");
    }
    return { tree: [] };
  }

  private async assertUnitPanelNotDuplicate(
    pool: Pick<Pool, "query">,
    input: {
      unitId: string;
      parentId: number | null;
      section: string;
      name: string;
      category: string | null | undefined;
      excludePanelId?: number;
    },
  ) {
    const schema = await this.getMasterPanelInventorySchema(pool);
    const params: unknown[] = [
      input.unitId,
      input.section.trim(),
      input.name.trim(),
      toNullableText(input.category) ?? "Lainnya",
    ];
    if (schema.hasParent) params.push(input.parentId);
    const excludeClause = input.excludePanelId ? "AND id <> ?" : "";
    if (input.excludePanelId) {
      params.push(input.excludePanelId);
    }

    const [rows] = await pool.query<AggregateCountPacket[]>(
      `
        SELECT COUNT(*) AS total
        FROM master_panels
        WHERE car_id = ?
          AND TRIM(COALESCE(panel_name, '')) = ?
          AND TRIM(COALESCE(name_part, '')) = ?
          AND COALESCE(NULLIF(TRIM(component_name), ''), 'Lainnya') = ?
          ${schema.hasParent ? "AND parent_id <=> ?" : ""}
          ${excludeClause}
      `,
      params,
    );

    if (Number(rows[0]?.total ?? 0) > 0) {
      throw new Error("UNIT_PANEL_DUPLICATE");
    }
  }

  private async withUnitPanelTransaction<T>(unitId: string, action: (connection: PoolConnection) => Promise<T>,operation?:BusinessOperation): Promise<T> {
    const perform=async(connection:PoolConnection)=>{
      const [units]=await connection.query<Array<RowDataPacket & {id:string}>>("SELECT id FROM cars WHERE id = ? FOR UPDATE",[unitId]);
      if(!units.length)throw new Error("UNIT_NOT_FOUND");
      return action(connection);
    };
    if(operation)return runBusinessTransaction(this.poolFactory(),this.env,operation,perform);
    const connection = await this.poolFactory().getConnection();
    try {
      await connection.beginTransaction();
      const result = await perform(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  private async assertUnitPanelParent(
    connection: PoolConnection,
    unitId: string,
    parentId: number | null,
    panelId?: number,
  ): Promise<void> {
    const schema = await this.getMasterPanelInventorySchema(connection);
    if (!schema.hasParent) {
      if (parentId !== null) throw new Error("UNIT_PANEL_PARENT_SCHEMA_REQUIRED");
      return;
    }
    if (parentId === null) return;
    const [rows] = await connection.query<Array<RowDataPacket & { id: number; parentId: number | null }>>(
      "SELECT id, parent_id AS parentId FROM master_panels WHERE car_id = ? FOR UPDATE", [unitId],
    );
    const parents = new Map(rows.map((row) => [Number(row.id), row.parentId === null ? null : Number(row.parentId)]));
    const visited = new Set<number>();
    let current: number | null = parentId;
    while (current !== null) {
      if (current === panelId || visited.has(current)) throw new Error("UNIT_PANEL_PARENT_CYCLE");
      visited.add(current);
      const next = parents.get(current);
      if (next === undefined) throw new Error("UNIT_PANEL_PARENT_NOT_FOUND");
      current = next;
    }
  }

  async createUnitPanel(
    params: ScopeParams & {
      unitId: string;
      actorId: string;
      input: CreateUnitPanelRequest;
    },
  ): Promise<UnitPanelRecord> {
    const unitSummary = await this.findUnitSummary(params);
    if (!unitSummary || unitSummary.unitType === "VIRTUAL") {
      throw new Error("UNIT_NOT_FOUND");
    }
    const {operationKey,businessEventKey,...document}=params.input;
    return this.withUnitPanelTransaction(params.unitId, async (pool) => {
      const schema = await this.getMasterPanelInventorySchema(pool);
      const input = normalizeUnitPanelInventoryInput(params.input);
      const parentId = input.parentId ?? null;
      await this.assertUnitPanelParent(pool, params.unitId, parentId);

      await this.assertUnitPanelNotDuplicate(pool, {
        unitId: params.unitId,
        parentId,
        section: input.section,
        name: input.name,
        category: input.category,
      });

      const inventoryColumns = [
        schema.hasQty ? "qty" : null,
        schema.hasParent ? "parent_id" : null,
      ].filter(Boolean);
      const inventoryValues = [
        schema.hasQty ? input.qty : undefined,
        schema.hasParent ? parentId : undefined,
      ].filter((value) => value !== undefined);

      const columns = [
        "car_id", "component_name", "panel_name", "name_part", "alias_name", "part_number",
        "location", "initial_condition", "current_status", ...inventoryColumns,
        "notes", "created_by", "updated_by",
      ];
      const values = [
        params.unitId,
        toNullableText(input.category),
        input.section.trim(),
        input.name.trim(),
        toNullableText(input.aliasName),
        toNullableText(input.partNumber),
        toNullableText(input.location) ?? input.defaultLocationType,
        toNullableText(input.initialCondition) ?? input.defaultConditionType,
        toNullableText(input.currentStatus) ?? input.defaultStockStatus,
        ...inventoryValues,
        toNullableText(input.notes),
        params.actorId,
        params.actorId,
      ];
      let panelId: number;
      try {
        const [result] = await pool.execute<ResultSetHeader>(
          `INSERT INTO master_panels (${columns.join(", ")}) VALUES (${values.map(() => "?").join(", ")})`,
          values,
        );
        panelId = Number(result.insertId);
      } catch (error) {
        const mysqlError = error as { code?: string; sqlMessage?: string };
        if (mysqlError.code !== "ER_NO_DEFAULT_FOR_FIELD" || !mysqlError.sqlMessage?.includes("'id'")) throw error;
        const [ids] = await pool.query<Array<RowDataPacket & { nextId: number }>>(
          "SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM master_panels FOR UPDATE",
        );
        panelId = Number(ids[0]?.nextId);
        if (!Number.isSafeInteger(panelId) || panelId <= 0) throw new Error("MASTER_PANEL_ID_UNAVAILABLE");
        await pool.execute(
          `INSERT INTO master_panels (id, ${columns.join(", ")}) VALUES (?, ${values.map(() => "?").join(", ")})`,
          [panelId, ...values],
        );
      }

      await recordLegacyPanelFinding(pool, panelId, params.actorId, input.notes, `panel-create:${panelId}`);
      if(parentId!==null)await registerAdditionalPartMaster(pool,this.env,{actorId:params.actorId,unitId:params.unitId,name:input.name.trim(),partNumber:toNullableText(input.partNumber),masterPanelId:panelId});
      const row = await this.findUnitPanelRow(pool, params.unitId, panelId);
      if (!row) {
        throw new Error("UNIT_PANEL_NOT_FOUND");
      }

      return mapUnitPanelRecord(row);
    },operationKey&&businessEventKey?{operationKey,businessEventKey,actorId:params.actorId,operationType:"unit_panel.create",request:{unitId:params.unitId,...document}}:undefined);
  }

  async listPanelFindings(params: ScopeParams & { unitId: string; panelId: number; access: FindingAccess }) {
    if (!await this.findUnitSummary(params)) throw new Error("UNIT_NOT_FOUND");
    return new PanelFindingsRepository(this.poolFactory).list(params.unitId, params.panelId, params.access);
  }

  async savePanelFinding(params: ScopeParams & { unitId: string; panelId: number; access: FindingAccess; input: PanelFindingInput }) {
    if (!await this.findUnitSummary(params)) throw new Error("UNIT_NOT_FOUND");
    return new PanelFindingsRepository(this.poolFactory).save(params.unitId, params.panelId, params.input, params.access);
  }

  async updateUnitPanelSurvey(params: ScopeParams & {
    unitId: string; panelId: number; actorId: string;
    input: UpdateUnitPanelSurveyRequest;
  }): Promise<{ before: UnitPanelRecord; after: UnitPanelRecord }> {
    const unit = await this.findUnitSummary(params);
    if (!unit || unit.unitType === "VIRTUAL") throw new Error("UNIT_NOT_FOUND");
    return this.withUnitPanelTransaction(params.unitId, async connection => {
      const [locked] = await connection.query<Array<RowDataPacket & { notes: string | null }>>(
        "SELECT notes FROM master_panels WHERE id = ? AND car_id = ? FOR UPDATE", [params.panelId, params.unitId],
      );
      if (!locked.length) throw new Error("UNIT_PANEL_NOT_FOUND");
      if (createHash("sha256").update(JSON.stringify(locked[0].notes ?? null)).digest("hex") !== params.input.expectedNotesVersion) throw new Error("UNIT_PANEL_SURVEY_CONFLICT");
      const before = await this.findUnitPanelRow(connection, params.unitId, params.panelId);
      if (!before) throw new Error("UNIT_PANEL_NOT_FOUND");
      if (params.input.expectedSurveyVersion && mapUnitPanelRecord(before).surveyVersion !== params.input.expectedSurveyVersion) throw new Error("UNIT_PANEL_SURVEY_CONFLICT");
      const fields = ["notes = ?"];
      const values: Array<string | number | null> = [params.input.notes?.trim() || null];
      for (const [field, column] of [["partNumber", "part_number"], ["qty", "qty"], ["initialCondition", "initial_condition"], ["currentStatus", "current_status"]] as const) {
        if (params.input[field] !== undefined) { fields.push(`${column} = ?`); values.push(params.input[field]); }
      }
      await connection.execute(
        `UPDATE master_panels SET ${fields.join(", ")}, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND car_id = ?`,
        [...values, params.actorId, params.panelId, params.unitId],
      );
      await recordLegacyPanelFinding(connection, params.panelId, params.actorId, params.input.notes, `panel-survey:${params.panelId}`);
      const after = await this.findUnitPanelRow(connection, params.unitId, params.panelId);
      if (!after) throw new Error("UNIT_PANEL_NOT_FOUND");
      return { before: mapUnitPanelRecord(before), after: mapUnitPanelRecord(after) };
    });
  }

  async updateUnitPanel(
    params: ScopeParams & {
      unitId: string;
      panelId: number;
      actorId: string;
      input: UpdateUnitPanelRequest;
    },
  ): Promise<{ before: UnitPanelRecord; after: UnitPanelRecord }> {
    const unitSummary = await this.findUnitSummary(params);
    if (!unitSummary) {
      throw new Error("UNIT_NOT_FOUND");
    }

    return this.withUnitPanelTransaction(params.unitId, async (pool) => {
      const schema = await this.getMasterPanelInventorySchema(pool);
      const input = normalizeUnitPanelInventoryInput(params.input);
      const currentRow = await this.findUnitPanelRow(pool, params.unitId, params.panelId);
      if (!currentRow) {
        throw new Error("UNIT_PANEL_NOT_FOUND");
      }

      const before = mapUnitPanelRecord(currentRow);
      const parentId = input.parentId === undefined ? before.parentId : input.parentId;
      await this.assertUnitPanelParent(pool, params.unitId, parentId, params.panelId);

      await this.assertUnitPanelNotDuplicate(pool, {
        unitId: params.unitId,
        parentId,
        section: input.section,
        name: input.name,
        category: input.category,
        excludePanelId: params.panelId,
      });
      const inventoryAssignments = [
        schema.hasQty ? "qty = ?" : null,
        schema.hasParent ? "parent_id = ?" : null,
      ].filter(Boolean);
      const inventoryValues = [
        schema.hasQty ? input.qty : undefined,
        schema.hasParent ? parentId : undefined,
      ].filter((value) => value !== undefined);

      await pool.execute(
        `
          UPDATE master_panels
          SET
            component_name = ?,
            panel_name = ?,
            name_part = ?,
            alias_name = ?,
            part_number = ?,
            location = ?,
            initial_condition = ?,
            current_status = ?,
            ${inventoryAssignments.length ? `${inventoryAssignments.join(",\n          ")},` : ""}
            notes = ?,
            updated_by = ?
          WHERE id = ?
            AND car_id = ?
          LIMIT 1
        `,
        [
          toNullableText(input.category),
          input.section.trim(),
          input.name.trim(),
          toNullableText(input.aliasName),
          toNullableText(input.partNumber),
          toNullableText(input.location) ?? input.defaultLocationType,
          toNullableText(input.initialCondition) ?? input.defaultConditionType,
          toNullableText(input.currentStatus) ?? input.defaultStockStatus,
          ...inventoryValues,
          toNullableText(input.notes),
          params.actorId,
          params.panelId,
          params.unitId,
        ],
      );

      await recordLegacyPanelFinding(pool, params.panelId, params.actorId, input.notes, `panel-edit:${params.panelId}`);
      const updatedRow = await this.findUnitPanelRow(pool, params.unitId, params.panelId);
      if (!updatedRow) {
        throw new Error("UNIT_PANEL_NOT_FOUND");
      }

      return {
        before,
        after: mapUnitPanelRecord(updatedRow),
      };
    });
  }

  async renameUnitPanelCategory(
    params: ScopeParams & {
      unitId: string;
      actorId: string;
      fromCategory: string;
      toCategory: string;
    },
  ): Promise<{ updatedCount: number }> {
    const unitSummary = await this.findUnitSummary(params);
    if (!unitSummary) {
      throw new Error("UNIT_NOT_FOUND");
    }

    const pool = this.poolFactory();
    const [result] = await pool.execute<ResultSetHeader>(
      `
        UPDATE master_panels
        SET
          component_name = ?,
          updated_by = ?
        WHERE car_id = ?
          AND COALESCE(NULLIF(TRIM(component_name), ''), 'Lainnya') = ?
      `,
      [
        toNullableText(params.toCategory),
        params.actorId,
        params.unitId,
        params.fromCategory.trim(),
      ],
    );

    return { updatedCount: Number(result.affectedRows ?? 0) };
  }

  async deleteUnitPanel(
    params: ScopeParams & {
      unitId: string;
      panelId: number;
    },
  ): Promise<UnitPanelRecord> {
    const unitSummary = await this.findUnitSummary(params);
    if (!unitSummary) {
      throw new Error("UNIT_NOT_FOUND");
    }

    return this.withUnitPanelTransaction(params.unitId, async (pool) => {
      const currentRow = await this.findUnitPanelRow(pool, params.unitId, params.panelId);
      if (!currentRow) {
        throw new Error("UNIT_PANEL_NOT_FOUND");
      }

      const current = mapUnitPanelRecord(currentRow);

      if (current.childCount > 0) {
        throw new Error("UNIT_PANEL_HAS_CHILDREN");
      }

      if (current.countdownUsageCount > 0 || current.statusUsageCount > 0) {
        throw new Error("UNIT_PANEL_IN_USE");
      }

      await pool.execute(
        `
          DELETE FROM master_panels
          WHERE id = ?
            AND car_id = ?
          LIMIT 1
        `,
        [params.panelId, params.unitId],
      );

      return current;
    });
  }

  async upsertWarehouseStockCardFromPanel(
    params: ScopeParams & { unitId: string; record: UnitPanelRecord },
  ): Promise<void> {
    const unit = await this.findUnitSummary(params);
    if (!unit) throw new Error("UNIT_NOT_FOUND");
    await this.poolFactory().execute(
      `UPDATE ${qualifyTable(this.warehouseDb, "wh_stock_card")}
       SET car_name=?,panel_section=?,part_name=?,updated_at=CURRENT_TIMESTAMP
       WHERE car_id=? AND part_code=?`,
      [unit.unitName,params.record.section,params.record.name,params.unitId,`MP-${params.record.id}`],
    );
  }

  async markWarehouseStockCardLostForPanel(
    _params: ScopeParams & { unitId: string; panelId: number },
  ): Promise<void> {
    throw new Error("INVENTORY_INCIDENT_COMMAND_REQUIRED");
  }

}
