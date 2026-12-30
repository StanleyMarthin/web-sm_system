import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { fetchCurrentUser } from "@/shared/auth/server";
import { InventoryWorkspaceContent } from "@/modules/warehouse/components/inventory-workspace-content";

export default async function WarehouseRequestsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const cookie = (await headers()).get("cookie") ?? "";
  const { user } = await fetchCurrentUser(cookie);
  if (!user) redirect("/login");
  return <InventoryWorkspaceContent cookie={cookie} permissions={user.permissions} section={params.engine} params={params} own />;
}
