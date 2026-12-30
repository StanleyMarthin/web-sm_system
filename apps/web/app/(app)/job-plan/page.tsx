import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { permissionCodes } from "@smsystem/permissions";
import { fetchJobPlanGrid } from "@/shared/api/job-plan/job-plan";
import { fetchCurrentUser } from "@/shared/auth/server";
import { JobPlanPlannerShell } from "@/modules/job-plan/components/job-plan-planner-shell";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";

interface JobPlanPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function resolveSingleSearchParam(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value;
  return value?.[0] ?? null;
}

async function JobPlanPageContent({ searchParams }: JobPlanPageProps) {
  const resolvedSearchParams = await searchParams;
  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get("cookie") ?? "";
  const coreId = resolveSingleSearchParam(resolvedSearchParams.coreId);
  const requestedDate = resolveSingleSearchParam(resolvedSearchParams.date);
  const requestedModeParam = resolveSingleSearchParam(resolvedSearchParams.mode);
  const requestedWorkModeParam = resolveSingleSearchParam(resolvedSearchParams.workMode) ?? requestedModeParam;

  const [{ payload, status }, { user, status: userStatus }] = await Promise.all([
    fetchJobPlanGrid(cookieHeader, resolvedSearchParams, "all"),
    fetchCurrentUser(cookieHeader),
  ]);

  if (status === 401 || userStatus === 401) redirect("/login");
  if (status === 403 || userStatus === 403) redirect("/forbidden");

  if (!payload || !user) {
    return (
      <ModuleUnavailableState
        module="Rencana Pekerjaan"
        title="Rencana pekerjaan belum bisa dimuat"
        message="Data rencana belum terbaca saat ini. Coba muat ulang beberapa saat lagi."
      />
    );
  }

  return (
    <JobPlanPlannerShell
      userId={user.employeeId}
      canCreatePanel={[permissionCodes.viewUnits, permissionCodes.unitDetailView].every((code) => user.permissions.includes(code))
        && [permissionCodes.unitPanelManage, permissionCodes.countdownCreate].some((code) => user.permissions.includes(code))}
      canCreate={user.permissions.includes(permissionCodes.createTask)}
      canCreateNonTechnical={user.permissions.some((code) => code === permissionCodes.taskExecute || code === permissionCodes.taskSubmit)}
      ownRequestsOnly={!user.permissions.includes(permissionCodes.createTask)}
      canApprove={user.permissions.includes(permissionCodes.reviewTask)}
      canReduceTarget={user.permissions.includes(permissionCodes.countdownReduceTarget)}
      canRequestRevision={user.permissions.includes(permissionCodes.countdownRequestRevision)}
      initialCoreId={coreId}
      initialReplan={resolveSingleSearchParam(resolvedSearchParams.replan) === "1"}
      initialCreate={resolveSingleSearchParam(resolvedSearchParams.create) === "1"}
      initialEmployeeId={resolveSingleSearchParam(resolvedSearchParams.employeeId)}
      initialDivisionId={user.divisionId == null ? null : String(user.divisionId)}
      initialDate={requestedDate}
      initialMode={requestedModeParam}
      initialWorkMode={requestedWorkModeParam}
      initialDraftRows={payload.data.filter((row) => row.status === "DRAFT")}
      defaultDivisionName={!user.scope.canViewAllUnits ? user.divisionName : null}
      countdowns={payload.references.countdowns}
      employees={payload.references.employees.some((item) => item.value === user.employeeId) ? payload.references.employees : [...payload.references.employees, {
        value: user.employeeId, label: user.fullName, divisionId: user.divisionId, divisionName: user.divisionName,
      }]}
      divisions={user.divisionId == null || payload.references.divisions.some((item) => item.value === String(user.divisionId)) ? payload.references.divisions : [...payload.references.divisions, {
        value: String(user.divisionId), label: user.divisionName || "Divisi saya",
      }]}
      panels={payload.references.panels}
      jobTypes={payload.references.jobTypes}
    />
  );
}


export default function JobPlanPage(props: JobPlanPageProps) {
  return <JobPlanPageContent {...props} />;
}
