import { parseGridFilterToken } from "@smsystem/contracts/grid";
import type { UnitBoardRow } from "@smsystem/contracts/unit";

export const unitTabs = ["summary", "catalog", "master-panel", "countdown"] as const;
export type UnitTab = (typeof unitTabs)[number];
export type UnitSearchParams = Record<string, string | string[] | undefined>;

export function unitScopeOptions(units: UnitBoardRow[]): Array<{ value: string; label: string }> {
  const counts = new Map<string, number>();
  for (const unit of units) counts.set(unit.unitName, (counts.get(unit.unitName) ?? 0) + 1);
  return units.map(unit => {
    const suffix = counts.get(unit.unitName)! > 1 ? unit.customerName || unit.policeNumber || unit.plateNumber : null;
    return { value: unit.unitId, label: suffix ? `${unit.unitName} · ${suffix}` : unit.unitName };
  });
}

export function singleUnitParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function resolveUnitTab(value: string | null | undefined): UnitTab | null {
  if (value === "parts-panels") return "master-panel";
  return unitTabs.includes(value as UnitTab) ? value as UnitTab : null;
}

export function unitScopeFromUrl(pathname: string, searchParams: Pick<URLSearchParams, "get">): string | null {
  if (pathname === "/units") return searchParams.get("unitId") || null;
  const segment = /^\/units\/([^/]+)(?:\/|$)/u.exec(pathname)?.[1];
  if (!segment) return null;
  try { return decodeURIComponent(segment); } catch { return null; }
}

export function unitTabHref(tab: UnitTab | null, unitId?: string | null): string {
  if (!tab) return unitId ? `/units?${new URLSearchParams({ unitId })}` : "/units";
  if (!unitId && tab === "summary") return "/units";
  const path = unitId ? `/units/${encodeURIComponent(unitId)}` : "/units";
  return `${path}?${new URLSearchParams({ tab })}`;
}

export function unitCountdownQuery(searchParams: UnitSearchParams, unitId?: string | null): UnitSearchParams {
  const requested = searchParams.filter;
  const filters = (Array.isArray(requested) ? requested : requested ? [requested] : [])
    .filter(token => !["unitId", "carId"].includes(parseGridFilterToken(token)?.field ?? ""));
  return {
    ...searchParams,
    unitId: undefined,
    filter: unitId ? [`unitId:eq:${unitId}`, ...filters] : filters,
  };
}
