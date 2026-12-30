import { permissionCodes } from "@smsystem/permissions";
import type { UnitTab } from "./unit-navigation";

export function canOpenUnitTab(permissions: readonly string[], tab: UnitTab): boolean {
  if (tab === "catalog") return [
    permissionCodes.unitCatalogView,
    permissionCodes.unitCatalogCreate,
    permissionCodes.unitCatalogSurvey,
    permissionCodes.unitCatalogManage,
    permissionCodes.countdownCreate,
  ].some(permission => permissions.includes(permission));
  if (tab === "master-panel" && [permissionCodes.unitCatalogSurvey, permissionCodes.unitCatalogManage].some(code => permissions.includes(code))) return true;
  return permissions.includes(tab === "countdown" ? permissionCodes.viewCountdown : permissionCodes.viewUnits);
}

export function unitSurfacePermissions(permissions: readonly string[]) {
  const canSurvey = [permissionCodes.unitCatalogSurvey, permissionCodes.unitCatalogManage].some(code => permissions.includes(code));
  return {
    canCreateCountdown: permissions.includes(permissionCodes.countdownCreate),
    canCreatePanels: canSurvey || [permissionCodes.viewUnits, permissionCodes.unitDetailView].every(code => permissions.includes(code)) && [permissionCodes.countdownCreate, permissionCodes.unitPanelManage].some(code => permissions.includes(code)),
    canManagePanels: permissions.includes(permissionCodes.unitPanelManage),
    canSurveyPanels: canSurvey || [permissionCodes.viewUnits, permissionCodes.unitDetailView].every(code => permissions.includes(code)) && [permissionCodes.unitCatalogSurvey, permissionCodes.unitCatalogManage, permissionCodes.unitPanelManage].some(code => permissions.includes(code)),
    canCreateWo: permissions.includes(permissionCodes.woCreate),
    canCreatePr: permissions.includes(permissionCodes.prCreate),
    canCreateVendor: permissions.includes(permissionCodes.vendorCreate),
    canCreateCatalog: permissions.includes(permissionCodes.unitCatalogCreate),
    canManageCatalog: permissions.includes(permissionCodes.unitCatalogManage),
  };
}
export type UnitSurfacePermissions = ReturnType<typeof unitSurfacePermissions>;
