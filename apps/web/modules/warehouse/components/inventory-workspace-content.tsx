import { redirect } from "next/navigation";
import { permissionCodes } from "@smsystem/permissions";
import { fetchInventoryWorkspace } from "@/shared/api/warehouse/inventory";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { inventorySections, type InventorySection } from "../inventory-command-form";
import { InventoryWorkspaceShell } from "./inventory-workspace-shell";
import { InventoryReportsContent } from "./inventory-reports-content";

export async function InventoryWorkspaceContent({ cookie, permissions, section: input, own = false, params={} }: { cookie: string; permissions: string[]; section: string | string[] | undefined; own?: boolean;params?:Record<string,string|string[]|undefined> }) {
  const raw = Array.isArray(input) ? input[0] : input;
  if(raw==="storage"&&!own)redirect("/warehouse?engine=movements");
  const section: InventorySection = inventorySections.includes(raw as InventorySection) ? raw as InventorySection : "requests";
  const allowed = own ? [permissionCodes.warehouseRequestViewOwn, permissionCodes.warehouseRequest].some(permission => permissions.includes(permission)) : [permissionCodes.inventoryView, permissionCodes.warehouseView].some(permission => permissions.includes(permission));
  if (!allowed || own && section !== "requests" && section !== "loans") redirect("/forbidden");
  if(section==="reports")return <InventoryReportsContent cookie={cookie} params={params}/>;
  const offset=typeof params.offset==="string"&&/^\d{1,7}$/u.test(params.offset)?Number(params.offset):0;
  const filters=Object.fromEntries(["catalog","search","status","sortBy","sortDirection"].flatMap(key=>typeof params[key]==="string"?[[key,params[key]]]:[])) as import("@/shared/ui/server-list-query").ServerListQuery;
  const response = await fetchInventoryWorkspace(cookie, section, own,offset,filters);
  if (response.status === 401) redirect("/login");
  if (response.status === 403) redirect("/forbidden");
  if (!response.data) return <ModuleUnavailableState module="Warehouse" title="Data warehouse belum bisa dimuat" message={response.message} backHref={`${own ? "/warehouse/requests" : "/warehouse"}?engine=${section}`} backLabel="Muat ulang" />;
  return <InventoryWorkspaceShell key={`${section}:${offset}:${JSON.stringify(filters)}`} filters={filters} section={section} workspace={response.data} permissions={permissions} own={own} />;
}
