import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { fetchCurrentUser } from "@/shared/auth/server";
import { RequestsListShell } from "@/modules/requests/components/requests-list-shell";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { loadRequestFeeds } from "@/modules/requests/load-request-feeds";

async function RequestsListPageContent() {
  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get("cookie") ?? "";

  const { user } = await fetchCurrentUser(cookieHeader);

  if (!user) {
    redirect("/login");
  }

  const feeds = await loadRequestFeeds(cookieHeader, user.permissions, "all");
  if (!feeds.hasAccess || feeds.failures.length) {
    return <ModuleUnavailableState module="Procurement" title={feeds.hasAccess ? "Monitoring belum dapat dimuat" : "Akses permintaan dibatasi"}
      message={feeds.hasAccess ? `Data ${feeds.failures.map((feed) => `${feed.label} (HTTP ${feed.status})`).join(", ")} belum tersedia. Daftar kosong tidak digunakan sebagai pengganti kegagalan API.` : "Anda belum mempunyai izin membaca WO, PR, atau WOV."} />;
  }

  return (
    <div className="space-y-3"><p className="text-sm text-muted-foreground">Data sesuai akses: {feeds.visibleFeeds}.</p><RequestsListShell
      user={user}
      woPayload={feeds.woPayload}
      prPayload={feeds.prPayload}
      vendorPayload={feeds.vendorPayload}
    /></div>
  );
}


export default function RequestsListPage() {
  return <RequestsListPageContent />;
}
