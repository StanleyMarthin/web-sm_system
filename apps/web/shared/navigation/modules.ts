import { inventoryNavigation } from "@/modules/warehouse/inventory-navigation";
import { purchaseNavigation } from "@/modules/purchase/config";
import { unitTabHref, type UnitTab } from "@/modules/units/unit-navigation";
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
  activeHrefs?: string[];
  subItems?: NavigationSubItem[];
}

export interface NavigationItem {
  id: string;
  label: string;
  href?: string;
  permission?: PermissionCode;
  icon: NavigationIcon;
  activeHrefs?: string[];
  subItems?: NavigationSubItem[];
  group?: string;
}

const warehouseOverview = getWarehouseSectionDefinition("overview");
const warehouseItems = getWarehouseSectionDefinition("stock-items");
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
    subItems: [
      { id: "unit-data", label: "Data Unit", href: "/units", permission: permissionCodes.viewUnits },
      { id: "unit-catalog", label: "Catalog & Pendataan", href: "/units?tab=catalog", permission: permissionCodes.unitCatalogView },
      { id: "unit-master-panel", label: "Tracking Panel & Part", href: "/units?tab=master-panel", permission: permissionCodes.viewUnits },
      { id: "unit-countdown", label: "Countdown", href: "/units?tab=countdown", permission: permissionCodes.viewCountdown },
    ],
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
    label: "Procurement",
    href: "/requests/outstanding",
    permission: permissionCodes.profileView,
    icon: "grid",
    group: "Operational",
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
    id: "field-warehouse", label: "Warehouse Request", href: "/warehouse/requests", permission: permissionCodes.warehouseRequestViewOwn, icon: "grid", group: "Operational",
    subItems: [
      { id: "field-warehouse-requests", label: "Permintaan & Riwayat", href: "/warehouse/requests", permission: permissionCodes.warehouseRequestViewOwn },
      { id: "field-warehouse-loans", label: "Pinjaman & Deadline", href: "/warehouse/requests?engine=loans", permission: permissionCodes.warehouseRequestViewOwn },
    ],
  },
  {
    id: "purchase", label: "Purchase", href: "/purchase", permission: permissionCodes.purchaseView, icon: "grid", group: "Purchasing",
    subItems: purchaseNavigation.map(item=>({id:`purchase-${item.sections[0]}`,label:item.label,href:`/purchase?section=${item.sections[0]}`,activeHrefs:item.sections.map(section=>`/purchase?section=${section}`),permission:permissionCodes.purchaseView})),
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
      ...inventoryNavigation.map(group=>({id:`inventory-${group.sections[0]}`,label:group.label,href:`/warehouse?engine=${group.sections[0]}`,activeHrefs:group.sections.map(section=>`/warehouse?engine=${section}`),permission:permissionCodes.inventoryView})),
      {
        id: "warehouse-dashboard",
        label: warehouseOverview.label,
        href: warehouseOverview.href,
        permission: warehouseOverview.permission,
      },
      {
        id: "warehouse-items",
        label: warehouseItems.label,
        href: warehouseItems.href,
        permission: warehouseItems.permission,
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
    permissionCodes.unitCatalogCreate,
    permissionCodes.unitCatalogSurvey,
    permissionCodes.unitCatalogManage,
    permissionCodes.countdownCreate,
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
    return [permissionCodes.createTask, permissionCodes.reviewTask, permissionCodes.taskView,
      permissionCodes.taskExecute, permissionCodes.taskSubmit].some(code => permissions.includes(code));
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

  if (item.id.startsWith("field-warehouse")) {
    return permissions.includes(permissionCodes.warehouseRequestViewOwn) || permissions.includes(permissionCodes.warehouseRequest);
  }
  if (item.id.startsWith("inventory-")) {
    return permissions.includes(permissionCodes.inventoryView) || permissions.includes(permissionCodes.warehouseView);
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

export function scopeUnitsNavigation(navigation: NavigationItem[], unitId: string | null): NavigationItem[] {
  if (!unitId) return navigation;
  const tabs: Record<string, UnitTab> = {
    "unit-catalog": "catalog",
    "unit-master-panel": "master-panel",
    "unit-countdown": "countdown",
  };
  return navigation.map(item => item.id !== "units" ? item : {
    ...item,
    subItems: (item.subItems ?? []).flatMap(subItem => subItem.id === "unit-data"
      ? [subItem, { id: "unit-summary", label: "Summary", href: unitTabHref("summary", unitId), permission: permissionCodes.viewUnits }]
      : [{ ...subItem, href: tabs[subItem.id] ? unitTabHref(tabs[subItem.id], unitId) : subItem.href }]),
  });
}
