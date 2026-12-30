import { permissionCodes } from "@smsystem/permissions";
import type { WebSession } from "@/services/auth/session.service";

export function unitSurveyScope(session: WebSession) {
  return [permissionCodes.unitCatalogSurvey, permissionCodes.unitCatalogManage].some(code => session.user.permissions.includes(code))
    ? { ...session.user.scope, canViewAllUnits: true, canViewAssignedUnits: true }
    : session.user.scope;
}
