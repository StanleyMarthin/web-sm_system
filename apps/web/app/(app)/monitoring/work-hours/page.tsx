import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { permissionCodes } from "@smsystem/permissions";
import { fetchCurrentUser } from "@/shared/auth/server";
import { WorkHoursShell } from "@/modules/monitoring/components/work-hours-shell";

export default async function WorkHoursPage() {
  const { user, status } = await fetchCurrentUser((await headers()).get("cookie") ?? "");
  if (status === 401 || !user) redirect("/login");
  if (status === 403 || !user.permissions.includes(permissionCodes.listCarProgress)) redirect("/forbidden");
  return <WorkHoursShell userId={user.employeeId} />;
}
