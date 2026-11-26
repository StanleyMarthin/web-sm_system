import type { PermissionCode } from "@smsystem/permissions";
import { permissionCodes, canManageRoleMatrix } from "@smsystem/permissions";
import { isSystemSuperadminEmployee } from "@smsystem/contracts/auth";
import {
  getWarehouseSectionDefinition,
} from "@/modules/warehouse/config/workspace";

export type NavigationIcon = "dashboard" | "grid" | "units" | "countdown" | "users" | "roles";
export interface NavigationSubItem {
  id: string;
  label: string;
  href?: string;
  permission?: PermissionCode;
  subItems?: NavigationSubItem[];
}

export interface NavigationItem {
  id: string;
  label: string;
  href?: string;
  permission?: PermissionCode;
  icon: NavigationIcon;
  subItems?: NavigationSubItem[];
  group?: string;
}

const warehouseOverview = getWarehouseSectionDefinition("overview");
const warehouseTransactions = getWarehouseSectionDefinition("stock-movements");
const warehouseStockCard = getWarehouseSectionDefinition("stock-card");
const warehouseLocations = getWarehouseSectionDefinition("reference-locations");

const navigationModules: NavigationItem[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    href: "/dashboard",
    permission: permissionCodes.profileView,
    icon: "dashboard",
  },
  {
    id: "units",
    label: "Units",
    href: "/units",
    permission: permissionCodes.viewUnits,
    icon: "units",
    group: "Production",
  },
  {
    id: "planning",
    label: "Planning",
    icon: "grid",
    group: "Production",
    subItems: [
      {
        id: "planning-workspace",
        label: "Planning & ETA",
        href: "/planning",
        permission: permissionCodes.listCarProgress,
      },
      {
        id: "planning-spk",
        label: "SPK",
        href: "/spk",
        permission: permissionCodes.updatePlan,
      },
      {
        id: "planning-spl",
        label: "Rekomendasi SPL",
        href: "/planning/spl",
        permission: permissionCodes.listCarProgress,
      },
      {
        id: "planning-evaluation",
        label: "Review Plan",
        href: "/planning/evaluation",
        permission: permissionCodes.listCarProgress,
      },
    ],
  },
  {
    id: "monitoring",
    label: "Monitoring",
    href: "/monitoring",
    permission: permissionCodes.listCarProgress,
    icon: "grid",
    group: "Operations",
    subItems: [
      {
        id: "job-plan",
        label: "Job Plan",
        href: "/job-plan",
        permission: permissionCodes.updatePlan,
      },
      {
        id: "monitoring-list",
        label: "Job Actual",
        href: "/monitoring/employee",
        permission: permissionCodes.listCarProgress,
      },
      {
        id: "monitoring-work-hours",
        label: "Jam Karyawan",
        href: "/monitoring/work-hours",
        permission: permissionCodes.listCarProgress,
      },
      {
        id: "gallery",
        label: "Gallery",
        href: "/gallery",
        permission: permissionCodes.galleryView,
      },
    ],
  },
  {
    id: "spf",
    label: "SPF Client Portal",
    icon: "grid",
    group: "Operations",
    subItems: [
      {
        id: "spf-periods",
        label: "Periode SPF",
        href: "/spf/periods",
        permission: permissionCodes.spfAdmin,
      },
      {
        id: "spf-clients",
        label: "Client",
        href: "/spf/clients",
        permission: permissionCodes.spfAdmin,
      },
    ],
  },
  {
    id: "qa",
    label: "QA",
    href: "/qc/dashboard",
    permission: permissionCodes.qcView,
    icon: "grid",
    group: "Operations",
    subItems: [
      {
        id: "qa-dashboard",
        label: "Dashboard",
        href: "/qc/dashboard",
        permission: permissionCodes.qcView,
      },
      {
        id: "qa-history",
        label: "Riwayat",
        href: "/qc/history",
        permission: permissionCodes.qcView,
      },
      {
        id: "issues",
        label: "Pembahasan",
        href: "/issues",
        permission: permissionCodes.qcView,
      },
    ],
  },
  {
    id: "requests",
    label: "WO / WOV / PR",
    href: "/requests/outstanding",
    permission: permissionCodes.profileView,
    icon: "grid",
    group: "Procurement",
    subItems: [
      {
        id: "requests-outstanding",
        label: "Dashboard",
        href: "/requests/outstanding",
        permission: permissionCodes.profileView,
      },
      {
        id: "requests-board",
        label: "Request",
        href: "/requests/board",
        permission: permissionCodes.profileView,
      },
      {
        id: "requests-list",
        label: "Monitoring List",
        href: "/requests/list",
        permission: permissionCodes.profileView,
      },
    ],
  },
  {
    id: "reports",
    label: "Rekapan",
    href: "/reports",
    permission: permissionCodes.reportView,
    icon: "grid",
    group: "Procurement",
    subItems: [
      { id: "reports-summary", label: "Rekapan", href: "/reports", permission: permissionCodes.reportView },
      { id: "reports-division", label: "Per Divisi", href: "/monitoring/division", permission: permissionCodes.listCarProgress },
      { id: "reports-unit", label: "Unit", href: "/monitoring/unit", permission: permissionCodes.listCarProgress },
      { id: "reports-materials", label: "Bahan", href: "/warehouse?tab=usage", permission: permissionCodes.warehouseView },
      { id: "reports-bubut", label: "Rekap Bubut", href: "/invoice/wo-bubut", permission: permissionCodes.bubutInvoiceView },
    ],
  },
  {
    id: "warehouse",
    label: "Warehouse",
    href: warehouseOverview.href,
    permission: permissionCodes.warehouseView,
    icon: "grid",
    group: "Inventory",
    subItems: [
      {
        id: "warehouse-dashboard",
        label: warehouseOverview.label,
        href: warehouseOverview.href,
        permission: warehouseOverview.permission,
      },
      {
        id: "warehouse-transactions",
        label: warehouseTransactions.label,
        href: warehouseTransactions.href,
        permission: warehouseTransactions.permission,
      },
      {
        id: "warehouse-stock-card",
        label: warehouseStockCard.label,
        href: warehouseStockCard.href,
        permission: warehouseStockCard.permission,
      },
      {
        id: "warehouse-locations",
        label: warehouseLocations.label,
        href: warehouseLocations.href,
        permission: warehouseLocations.permission,
      },
    ],
  },
  {
    id: "users",
    label: "User Management",
    href: "/dashboard/users",
    permission: permissionCodes.manageUsers,
    icon: "users",
    group: "Admin",
    subItems: [
      {
        id: "users-list",
        label: "Users",
        href: "/dashboard/users",
        permission: permissionCodes.manageUsers,
      },
      {
        id: "roles-matrix",
        label: "Role Matrix",
        href: "/dashboard/roles",
        permission: permissionCodes.manageUsers,
      },
      {
        id: "divisions-management",
        label: "Divisi",
        href: "/dashboard/divisions",
        permission: permissionCodes.manageUsers,
      },
    ],
  },
];

function hasRequestAccess(permissions: readonly string[]) {
  return (
    permissions.includes(permissionCodes.woView) ||
    permissions.includes(permissionCodes.prView) ||
    permissions.includes(permissionCodes.vendorView)
  );
}

function hasUnitCatalogAccess(permissions: readonly string[]) {
  return [
    permissionCodes.unitCatalogView,
    permissionCodes.unitCatalogSurvey,
    permissionCodes.unitCatalogManage,
    permissionCodes.unitCatalogCreateJobdesc,
  ].some((permission) => permissions.includes(permission));
}

interface NavigationContext {
  roleName?: string;
  employeeId?: string;
}

function hasNodePermission(
  item: Pick<NavigationItem, "id" | "permission">,
  permissions: readonly string[],
  context: NavigationContext,
) {
  if (item.id === "roles-matrix") {
    return canManageRoleMatrix(context.roleName ?? "", permissions);
  }
  if (item.id === "job-plan") {
    return [permissionCodes.createTask, permissionCodes.reviewTask, permissionCodes.taskView].some(code => permissions.includes(code));
  }
  if (["users", "users-list", "divisions-management"].includes(item.id)) {
    return isSystemSuperadminEmployee(context.employeeId);
  }
  if (item.id === "units") {
    return permissions.includes(permissionCodes.viewUnits) || hasUnitCatalogAccess(permissions);
  }

  if (item.id === "requests" || item.id.startsWith("requests-")) {
    return hasRequestAccess(permissions);
  }

  if (item.id === "spf" || item.id === "spf-periods") {
    return [permissionCodes.spfAdmin, permissionCodes.spfApprove, permissionCodes.spfPublish].some((permission) => permissions.includes(permission));
  }

  if (item.id === "spf-clients") {
    return [permissionCodes.spfAdmin, permissionCodes.spfPublish].some((permission) => permissions.includes(permission));
  }

  if (item.id === "unit-catalog") {
    return hasUnitCatalogAccess(permissions);
  }

  if (item.permission) {
    return permissions.includes(item.permission);
  }

  return false;
}

function firstNavigableHref(items: NavigationSubItem[] | undefined): string | undefined {
  for (const item of items ?? []) {
    if (item.href) {
      return item.href;
    }

    const nestedHref = firstNavigableHref(item.subItems);
    if (nestedHref) {
      return nestedHref;
    }
  }

  return undefined;
}

function filterSubItems(
  items: NavigationSubItem[] | undefined,
  permissions: readonly string[],
  context: NavigationContext,
): NavigationSubItem[] {
  const filteredItems: NavigationSubItem[] = [];

  for (const item of items ?? []) {
    const filteredSubItems = filterSubItems(item.subItems, permissions, context);
    const selfAllowed = hasNodePermission(item, permissions, context);

    if (!selfAllowed && filteredSubItems.length === 0) {
      continue;
    }

    filteredItems.push({
      ...item,
      href: selfAllowed ? item.href ?? firstNavigableHref(filteredSubItems) : firstNavigableHref(filteredSubItems),
      subItems: filteredSubItems.length > 0 ? filteredSubItems : undefined,
    });
  }

  return filteredItems;
}

export function buildNavigation(
  permissions: readonly string[],
  context: NavigationContext = {},
): NavigationItem[] {
  const filteredItems: NavigationItem[] = [];

  for (const item of navigationModules) {
    const filteredSubItems = filterSubItems(item.subItems, permissions, context);
    const selfAllowed = hasNodePermission(item, permissions, context);

    if (!selfAllowed && filteredSubItems.length === 0) {
      continue;
    }

    filteredItems.push({
      ...item,
      href: selfAllowed ? item.href ?? firstNavigableHref(filteredSubItems) : firstNavigableHref(filteredSubItems),
      subItems: filteredSubItems.length > 0 ? filteredSubItems : undefined,
    });
  }

  return filteredItems;
}
