import { permissionCodes } from "@smsystem/permissions";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { UnitWorkspaceShell } from "@/modules/units/components/unit-workspace-shell";
import { fetchCurrentUser } from "@/shared/auth/server";
import { fetchUnitDetail, fetchUnitWorkspace } from "@/shared/api/units/units";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { UnitScopeFilter } from "@/modules/units/components/unit-scope-filter";
import { UnitSurfacePage } from "@/modules/units/components/unit-surface-page";
import { resolveUnitTab, unitTabHref } from "@/modules/units/unit-navigation";

const unitCatalogPermissions = new Set<string>([
  permissionCodes.unitCatalogView,
  permissionCodes.unitCatalogCreate,
  permissionCodes.unitCatalogSurvey,
  permissionCodes.unitCatalogManage,
  permissionCodes.countdownCreate,
]);

interface UnitDetailPageProps {
  params: Promise<{ unitId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function resolveSingleSearchParam(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value;
  return value?.[0] ?? null;
}

async function UnitDetailPageContent({ params, searchParams }: UnitDetailPageProps) {
  const { unitId } = await params;
  const resolvedSearchParams = await searchParams;
  const activeTab = resolveSingleSearchParam(resolvedSearchParams?.tab);
  const tab = resolveUnitTab(activeTab);
  if (tab && tab !== activeTab) redirect(unitTabHref(tab, unitId));
  if (tab && tab !== "summary") return <UnitSurfacePage tab={tab} unitId={unitId} searchParams={resolvedSearchParams ?? {}} />;
  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get("cookie") ?? "";
  const [
    { payload: detailPayload, status: detailStatus },
    { payload: workspacePayload, status: workspaceStatus },
    { user },
  ] =
    await Promise.all([
      fetchUnitDetail(cookieHeader, unitId),
      fetchUnitWorkspace(cookieHeader, unitId),
      fetchCurrentUser(cookieHeader),
    ]);

  if (detailStatus === 401 || workspaceStatus === 401) {
    redirect("/login");
  }

  if (detailStatus === 403 || workspaceStatus === 403) {
    redirect("/forbidden");
  }

  if (!detailPayload || !workspacePayload) {
    return (
      <ModuleUnavailableState
        module="Unit Workspace"
        title="Workspace unit belum bisa dimuat"
        message={`Data untuk unit ${unitId} belum terbaca saat ini. Coba muat ulang beberapa saat lagi.`}
        backHref="/units"
        backLabel="Kembali ke Unit Board"
        secondaryHref="/dashboard"
        secondaryLabel="Ke Dashboard"
      />
    );
  }

  return (
    <div className="space-y-6">
      <UnitScopeFilter key={`scope:${unitId}`} tab="summary" unitId={unitId} unitName={detailPayload.data.unit.unitName} canDiscoverUnits={Boolean(user?.permissions.includes(permissionCodes.viewUnits))} />
      <UnitWorkspaceShell
        key={unitId}
        unit={detailPayload.data.unit}
        workspace={workspacePayload.data}
        masterPanels={null}
        canManageUnit={Boolean(
          user && (
            user.scope.canViewAllUnits
            || user.permissions.includes(permissionCodes.viewAllUnits)
            || user.permissions.includes(permissionCodes.manageUsers)
            || user.permissions.includes(permissionCodes.unitPanelManage)
          ),
        )}
        canManagePanels={Boolean(user?.permissions.includes(permissionCodes.unitPanelManage))}
        canCreateWo={Boolean(user?.permissions.includes(permissionCodes.woCreate))}
        canCreatePr={Boolean(user?.permissions.includes(permissionCodes.prCreate))}
        canCreateVendor={Boolean(user?.permissions.includes(permissionCodes.vendorCreate))}
        canCreateCatalog={Boolean(user?.permissions.includes(permissionCodes.unitCatalogCreate))}
        canCreateCountdown={Boolean(user?.permissions.includes(permissionCodes.countdownCreate))}
        canCreatePanels={Boolean(user && [permissionCodes.viewUnits, permissionCodes.unitDetailView].every(code => user.permissions.includes(code)) && [permissionCodes.countdownCreate, permissionCodes.unitPanelManage].some(code => user.permissions.includes(code)))}
        canManageCatalog={Boolean(user?.permissions.includes(permissionCodes.unitCatalogManage))}
        canUseCatalog={Boolean(
          user?.permissions.some((permission) => unitCatalogPermissions.has(permission)),
        )}
        countdownBoard={null}
      />
    </div>
  );
}


export default function UnitDetailPage(props: UnitDetailPageProps) {
  return <UnitDetailPageContent {...props} />;
}
