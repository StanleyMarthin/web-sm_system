import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { permissionCodes } from "@smsystem/permissions";
import { fetchCurrentUser } from "@/shared/auth/server";
import { fetchCountdownBoard } from "@/shared/api/countdown/countdown";
import { CountdownRevisionsShell } from "@/modules/countdown/components/countdown-revisions-shell";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { singleUnitParam } from "@/modules/units/unit-navigation";

export default async function CountdownRevisionsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const cookie = (await headers()).get("cookie") ?? "";
  const { user, status } = await fetchCurrentUser(cookie);
  if (status === 401) redirect("/login");
  if (!user) return <ModuleUnavailableState module="Countdown" title="Sesi belum bisa dimuat" message="Muat ulang halaman untuk mencoba kembali." />;
  const canRequest = user.permissions.includes(permissionCodes.countdownRequestRevision);
  if (!user.permissions.includes(permissionCodes.viewCountdown) || (!canRequest && !user.permissions.some(code => [permissionCodes.countdownSubmitApproval, permissionCodes.countdownApproveRevisionFinal].includes(code as never)))) redirect("/forbidden");
  const requestedStage = singleUnitParam(params.stage) ?? "";
  const stage = ["REQUESTED", "MO_REVIEW", "APPROVED", "REJECTED"].includes(requestedStage) ? requestedStage : "REQUESTED";
  const unitId = singleUnitParam(params.unitId) ?? "";
  const divisionId = singleUnitParam(params.divisionId) ?? "";
  const search = singleUnitParam(params.search) ?? "";
  const filter = [
    `extensionRequestStatus:eq:${stage}`,
    ...(unitId ? [`unitId:eq:${unitId}`] : []),
    ...(divisionId ? [`divisionId:eq:${divisionId}`] : []),
  ];
  const result = await fetchCountdownBoard(cookie, { filter, search, page: singleUnitParam(params.page), limit: "25" });
  if (result.status === 401) redirect("/login");
  if (result.status === 403) redirect("/forbidden");
  if (!result.payload) return <ModuleUnavailableState module="Countdown" title="Pengajuan belum bisa dimuat" message="Muat ulang halaman untuk mencoba kembali." />;
  return <CountdownRevisionsShell key={`${stage}:${unitId}:${divisionId}:${search}:${result.payload.meta.page}`}
    rows={result.payload.data} meta={result.payload.meta} units={result.payload.references?.units ?? []}
    divisions={result.payload.references?.divisions ?? []} stage={stage} unitId={unitId} divisionId={divisionId} search={search} canRequest={canRequest} />;
}
