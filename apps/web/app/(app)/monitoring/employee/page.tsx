import { headers } from "next/headers";
import dynamic from "next/dynamic";
import { redirect } from "next/navigation";
import { canCorrectJobActual, permissionCodes } from "@smsystem/permissions";
import { fetchJobPlanGrid } from "@/shared/api/job-plan/job-plan";
import { fetchCurrentUser } from "@/shared/auth/server";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { JobPlanPlannerShell } from "@/modules/job-plan/components/job-plan-planner-shell";
import { PageDataSkeleton } from "@/shared/ui/page-data-skeleton";

const JobActualShell = dynamic(
  () => import("@/modules/job-plan/components/job-actual-shell").then((mod) => mod.JobActualShell),
  { loading: () => <PageDataSkeleton title="Memuat Job Actual" rows={8} /> },
);

interface JobActualPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function resolveSingleSearchParam(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value;
  return value?.[0] ?? null;
}

async function JobActualPageContent({ searchParams }: JobActualPageProps) {
  const resolvedSearchParams = await searchParams;
  const requestHeaders = await headers();
  const cookieHeader = requestHeaders.get("cookie") ?? "";
  const supplemental = resolveSingleSearchParam(resolvedSearchParams.supplemental) === "1";
  const requestedDate = resolveSingleSearchParam(resolvedSearchParams.date);

  const [{ payload, status }, { user, status: userStatus }] = await Promise.all([
    fetchJobPlanGrid(cookieHeader, resolvedSearchParams, "all"),
    fetchCurrentUser(cookieHeader),
  ]);

  if (status === 401 || userStatus === 401) redirect("/login");
  if (status === 403 || userStatus === 403) redirect("/forbidden");

  if (!payload || !user) {
    return (
      <ModuleUnavailableState
        module="Job Actual"
        title="Job Actual belum bisa dimuat"
        message="Data referensi pekerjaan belum terbaca saat ini. Coba muat ulang beberapa saat lagi."
      />
    );
  }

  if (supplemental) {
    return <JobPlanPlannerShell
      userId={user.employeeId}
      canCreate={user.permissions.some((code) => code === permissionCodes.createTask || code === permissionCodes.taskExecute || code === permissionCodes.taskSubmit)}
      canApprove={user.permissions.includes(permissionCodes.reviewTask)}
      canReduceTarget={user.permissions.includes(permissionCodes.countdownReduceTarget)}
      supplemental
      ownRequestsOnly={!user.permissions.includes(permissionCodes.createTask)}
      initialCoreId={null}
      canCreatePanel={[permissionCodes.viewUnits, permissionCodes.unitDetailView].every((code) => user.permissions.includes(code))
        && [permissionCodes.unitPanelManage, permissionCodes.countdownCreate].some((code) => user.permissions.includes(code))}
      initialEmployeeId={resolveSingleSearchParam(resolvedSearchParams.employeeId)}
      initialCarId={resolveSingleSearchParam(resolvedSearchParams.unitId)}
      initialDivisionId={resolveSingleSearchParam(resolvedSearchParams.divisionId) ?? (user.divisionId == null ? null : String(user.divisionId))}
      replacesPlanId={resolveSingleSearchParam(resolvedSearchParams.replacesPlanId)}
      replacedJobDescription={resolveSingleSearchParam(resolvedSearchParams.replacedJobDescription)}
      initialDate={requestedDate}
      initialMode="planner"
      initialWorkMode="all"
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
    />;
  }

  return (
    <JobActualShell
      userId={user.employeeId}
      canInput={user.permissions.includes(permissionCodes.taskCheckpoint)}
      canEditActual={canCorrectJobActual(user.roleName, user.permissions)}
      canRecap={user.permissions.includes(permissionCodes.taskCheckpoint) && user.permissions.includes(permissionCodes.listCarProgress)}
      canCreatePlan={user.permissions.includes(permissionCodes.createTask)}
      canRequestJobdesc={user.permissions.some((code) => code === permissionCodes.createTask || code === permissionCodes.taskExecute || code === permissionCodes.taskSubmit)}
      canMonitor={user.permissions.includes(permissionCodes.taskCheckpoint)}
      canValidate={user.permissions.includes(permissionCodes.qcSubmit) || user.permissions.includes(permissionCodes.qcValidate)}
      initialDate={requestedDate}
      countdowns={payload.references.countdowns}
      employees={payload.references.employees}
      actualRows={payload.data}
    />
  );
}

export default function JobActualPage(props: JobActualPageProps) {
  return <JobActualPageContent {...props} />;
}
