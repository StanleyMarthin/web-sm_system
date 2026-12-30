import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { permissionCodes } from "@smsystem/permissions";
import { fetchCurrentUser } from "@/shared/auth/server";
import { fetchUnitBoard } from "@/shared/api/units/units";
import { fetchCountdownBoard } from "@/shared/api/countdown/countdown";
import { CountdownBoardShell } from "@/modules/countdown/components/countdown-board-shell";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { canOpenUnitTab, unitSurfacePermissions } from "../unit-access";
import { singleUnitParam, unitCountdownQuery, unitScopeOptions, type UnitSearchParams, type UnitTab } from "../unit-navigation";
import { UnitScopeFilter } from "./unit-scope-filter";
import { UnitAllUnitsShell } from "./unit-all-units-shell";
import { UnitTabContent } from "./unit-tab-content";

const labels = {
  catalog: "Catalog & Pendataan",
  "master-panel": "Tracking Panel & Part",
  countdown: "Countdown",
};

export async function UnitSurfacePage({ tab, unitId, searchParams }: {
  tab: Exclude<UnitTab, "summary">;
  unitId?: string;
  searchParams: UnitSearchParams;
}) {
  const cookieHeader = (await headers()).get("cookie") ?? "";
  const { user, status: authStatus } = await fetchCurrentUser(cookieHeader);
  if (authStatus === 401) redirect("/login");
  if (!user) return <ModuleUnavailableState module="Units" title="Sesi belum bisa dimuat" message="Muat ulang halaman untuk mencoba kembali." />;
  if (!canOpenUnitTab(user.permissions, tab)) redirect("/forbidden");
  const canDiscoverUnits = user.permissions.includes(permissionCodes.viewUnits);
  const permissions = unitSurfacePermissions(user.permissions);
  const title = <h1 className="sr-only">{labels[tab]}</h1>;

  if (tab === "countdown") {
    const { payload, status } = await fetchCountdownBoard(cookieHeader, unitCountdownQuery(searchParams, unitId));
    if (status === 401) redirect("/login");
    if (status === 403) redirect("/forbidden");
    const options = payload?.references?.units ?? [];
    return <div className="space-y-3">
      {title}
      <UnitScopeFilter key={`scope:${unitId ?? "all"}`} tab={tab} unitId={unitId} unitName={options.find(unit => unit.value === unitId)?.label} options={options} canDiscoverUnits={canDiscoverUnits} />
      {payload ? <CountdownBoardShell key={unitId ?? "all"} rows={payload.data} references={payload.references ?? { divisions: [], units: [], panels: [], sections: [], jobTypes: [], taskCategories: [] }} canManage={payload.canManage ?? false} canCreate={payload.canCreate ?? false} canUpdate={payload.canUpdate ?? false} canDelete={payload.canDelete ?? false} canImport={payload.canImport ?? false} canExport={payload.canExport ?? false} meta={payload.meta} state={payload.query} />
        : <ModuleUnavailableState module="Units" title="Countdown belum bisa dimuat" message="Muat ulang halaman untuk mencoba kembali." backHref="/units" backLabel="Data Unit" />}
    </div>;
  }

  if (unitId) {
    const discovery = canDiscoverUnits ? await fetchUnitBoard(cookieHeader, { search: unitId, limit: "25" }) : null;
    if (discovery?.status === 401) redirect("/login");
    const unit = discovery?.payload?.data.find(candidate => candidate.unitId === unitId);
    const unitName = unit?.unitName ?? unitId;
    return <div className="space-y-3">
      <h1 className="text-xl font-semibold text-foreground">{labels[tab]} · {unitName}</h1>
      <UnitScopeFilter key={`scope:${unitId}`} tab={tab} unitId={unitId} unitName={unitName} options={unit ? unitScopeOptions([unit]) : []} canDiscoverUnits={canDiscoverUnits} />
      <UnitTabContent key={`${tab}:${unitId}`} tab={tab} unitId={unitId} unitName={unitName} permissions={permissions} />
    </div>;
  }

  if (!canDiscoverUnits) return <div className="space-y-3">
    {title}
    <UnitScopeFilter tab={tab} canDiscoverUnits={false} />
    <ModuleUnavailableState module="Units" title="Daftar unit memerlukan izin Data Unit" message="Akses catalog per unit tetap tersedia melalui tautan unit. Hubungi admin untuk akses daftar unit." />
  </div>;

  const search = singleUnitParam(searchParams.search) ?? "";
  const { payload, status } = await fetchUnitBoard(cookieHeader, {
    page: singleUnitParam(searchParams.page), limit: "10", search,
  });
  if (status === 401) redirect("/login");
  if (status === 403) redirect("/forbidden");
  return <div className="space-y-3">
    {title}
    <UnitScopeFilter key={`scope:${tab}:${payload?.meta.page}:${search}`} tab={tab} options={payload ? unitScopeOptions(payload.data) : []} canDiscoverUnits={canDiscoverUnits} />
    {payload ? <UnitAllUnitsShell key={`${tab}:${payload.meta.page}:${search}`} tab={tab} rows={payload.data} meta={payload.meta} search={search} permissions={permissions} />
      : <ModuleUnavailableState module="Units" title="Daftar unit belum bisa dimuat" message="Muat ulang halaman untuk mencoba kembali." backHref="/units" backLabel="Data Unit" />}
  </div>;
}
