import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { permissionCodes } from "@smsystem/permissions";
import { gridQueryStateSchema } from "@smsystem/contracts/grid";
import { UnitBoardShell } from "@/modules/units/components/unit-board-shell";
import { fetchUnitBoard, fetchUnitDetail } from "@/shared/api/units/units";
import { fetchCurrentUser } from "@/shared/auth/server";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { UnitScopeFilter } from "@/modules/units/components/unit-scope-filter";
import { UnitSurfacePage } from "@/modules/units/components/unit-surface-page";
import { resolveUnitTab, singleUnitParam, unitScopeOptions, unitTabHref } from "@/modules/units/unit-navigation";
import { canOpenUnitTab } from "@/modules/units/unit-access";

interface UnitsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

async function UnitsPageContent({ searchParams }: UnitsPageProps) {
  const resolvedSearchParams = await searchParams;
  const requestedTab = singleUnitParam(resolvedSearchParams.tab);
  const tab = resolveUnitTab(requestedTab);
  const unitId = singleUnitParam(resolvedSearchParams.unitId)?.trim();
  if (tab && tab !== requestedTab) redirect(unitTabHref(tab, unitId));
  if (tab && tab !== "summary") {
    if (unitId) redirect(unitTabHref(tab, unitId));
    return <UnitSurfacePage tab={tab} searchParams={resolvedSearchParams} />;
  }
  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get("cookie") ?? "";
  const { user } = await fetchCurrentUser(cookieHeader);
  if (user && !user.permissions.includes(permissionCodes.viewUnits) && canOpenUnitTab(user.permissions, "catalog")) redirect(unitTabHref("catalog"));
  const { payload, status } = unitId
    ? await fetchUnitDetail(cookieHeader, unitId).then(result => ({
        status: result.status,
        payload: result.payload ? {
          data: [result.payload.data.unit],
          meta: { page: 1, limit: 25, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
          query: gridQueryStateSchema.parse({ sortBy: "targetDeliveryDate" }),
        } : null,
      }))
    : await fetchUnitBoard(cookieHeader, resolvedSearchParams);

  if (status === 401) {
    redirect("/login");
  }

  if (status === 403) {
    redirect("/forbidden");
  }

  if (!payload || !user) {
    return (
      <ModuleUnavailableState
        module="Modul Unit Board"
        title="Unit board belum bisa dimuat"
        message="Data unit atau sesi aktif belum terbaca saat ini. Coba muat ulang beberapa saat lagi."
      />
    );
  }

  return (
    <div className="space-y-3">
      <UnitScopeFilter key={`scope:${unitId ?? "all"}`} tab={null} unitId={unitId} unitName={unitId ? payload.data[0]?.unitName : undefined} options={unitScopeOptions(payload.data)} canDiscoverUnits={user.permissions.includes(permissionCodes.viewUnits)} />
      <div className="sr-only">
        <h1>Unit Board</h1>
        <p>
          Main operational workspace dengan summary progress, countdown, WO, issue,
          dan delivery risk.
        </p>
      </div>

      <UnitBoardShell
        key={unitId ?? "all"}
        rows={payload.data}
        meta={payload.meta}
        state={payload.query}
        user={user}
      />
    </div>
  );
}


export default function UnitsPage(props: UnitsPageProps) {
  return <UnitsPageContent {...props} />;
}
