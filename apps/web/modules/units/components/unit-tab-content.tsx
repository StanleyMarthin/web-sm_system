"use client";

import { MasterPanelManager } from "./master-panel-manager";
import { UnitCatalogTab } from "./unit-catalog-tab";
import type { UnitSurfacePermissions } from "../unit-access";

export type UnitContentTab = "catalog" | "master-panel";

export function UnitTabContent({ tab, unitId, unitName, permissions }: {
  tab: UnitContentTab;
  unitId: string;
  unitName: string;
  permissions: UnitSurfacePermissions;
}) {
  if (tab === "catalog") return <UnitCatalogTab key={unitId} unitId={unitId} unitName={unitName} canManageCatalog={permissions.canManageCatalog} canCreateCatalog={permissions.canCreateCatalog} />;
  return <MasterPanelManager key={unitId} unitId={unitId} canManage={permissions.canManagePanels} canCreatePanel={permissions.canCreatePanels} canCreateCountdown={permissions.canCreateCountdown} canCreateWo={permissions.canCreateWo} canCreatePr={permissions.canCreatePr} canCreateVendor={permissions.canCreateVendor} />;
}
