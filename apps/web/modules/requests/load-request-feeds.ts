import { permissionCodes } from "@smsystem/permissions";
import { fetchWoGrid } from "@/shared/api/wo/wo";
import { fetchPrGrid } from "@/shared/api/pr/pr";
import { fetchVendorGrid } from "@/shared/api/vendor/vendor";

export async function loadRequestFeeds(
  cookieHeader: string,
  permissions: readonly string[],
  viewMode: "active" | "all",
  clients = { wo: fetchWoGrid, pr: fetchPrGrid, vendor: fetchVendorGrid },
) {
  const allowed = {
    wo: permissions.includes(permissionCodes.woView),
    pr: permissions.includes(permissionCodes.prView),
    vendor: permissions.includes(permissionCodes.vendorView),
  };
  const query = { limit: "100", viewMode };
  const denied = { payload: null, status: 403 };
  const [wo, pr, vendor] = await Promise.all([
    allowed.wo ? clients.wo(cookieHeader, query) : Promise.resolve(denied),
    allowed.pr ? clients.pr(cookieHeader, query) : Promise.resolve(denied),
    allowed.vendor ? clients.vendor(cookieHeader, query) : Promise.resolve(denied),
  ]);
  const failures = [
    { label: "WO", allowed: allowed.wo, ...wo },
    { label: "PR", allowed: allowed.pr, ...pr },
    { label: "WOV", allowed: allowed.vendor, ...vendor },
  ].filter((feed) => feed.allowed && !feed.payload);

  return {
    woPayload: wo.payload,
    prPayload: pr.payload,
    vendorPayload: vendor.payload,
    failures,
    hasAccess: Object.values(allowed).some(Boolean),
    visibleFeeds: [allowed.wo && "WO", allowed.pr && "PR", allowed.vendor && "WOV"].filter(Boolean).join(", "),
  };
}
