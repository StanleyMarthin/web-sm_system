import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { permissionCodes } from "@smsystem/permissions";
import { z } from "zod";
import { purchaseSectionSchema } from "@smsystem/contracts/purchase";
import { fetchCurrentUser } from "@/shared/auth/server";
import { fetchPurchaseWorkspace } from "@/shared/api/purchase/purchase";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { PurchaseWorkspaceShell } from "@/modules/purchase/components/purchase-workspace-shell";
import { PurchaseReportsContent } from "@/modules/purchase/components/purchase-reports-content";

export default async function PurchasePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const section = purchaseSectionSchema.catch("overview").parse(params.section);
  const cookie = (await headers()).get("cookie") ?? "";
  const { user } = await fetchCurrentUser(cookie);
  if (!user) redirect("/login");
  if (!user.permissions.includes(permissionCodes.purchaseView)) redirect("/forbidden");
  if(section==="reports")return <PurchaseReportsContent cookie={cookie} params={params}/>;
  const rawOffset = Array.isArray(params.offset) ? params.offset[0] : params.offset;
  const offset = rawOffset && /^\d{1,7}$/u.test(rawOffset) ? Number(rawOffset) : 0;
  const queue=z.enum(["all","incoming","mine"]).catch(section==="requests"?"incoming":"all").parse(params.queue);
  const filters=Object.fromEntries(["search","status","sortBy","sortDirection"].flatMap(key=>typeof params[key]==="string"?[[key,params[key]]]:[])) as import("@/shared/ui/server-list-query").ServerListQuery;
  const response = await fetchPurchaseWorkspace(cookie, section, { offset, limit: 25,...filters },queue);
  if (response.status === 401) redirect("/login");
  if (response.status === 403) redirect("/forbidden");
  if (!response.data) return <ModuleUnavailableState module="Purchase" title="Workspace Purchase belum bisa dimuat" message={response.message} backHref="/purchase" backLabel="Muat ulang" />;
  return <PurchaseWorkspaceShell key={`${section}:${offset}:${queue}:${JSON.stringify(filters)}`} section={section} queue={queue} filters={filters} workspace={response.data} permissions={user.permissions} currentEmployeeId={user.employeeId} />;
}
