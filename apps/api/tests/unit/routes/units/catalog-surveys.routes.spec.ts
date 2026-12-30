import { expect, it } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import { handleUnitCatalogSurveysRoute } from "../../../../src/routes/units/unit-catalog.routes";
import { UnitCatalogService } from "../../../../src/services/units/unit-catalog.service";

const user = { employeeId: "MIS", permissions: [permissionCodes.unitCatalogView], scope: { canViewAllUnits: true } };
const session = { user };
it("requires a valid session and Catalog permission before reading surveys", async () => {
  let called = false;
  const service = { listSurveys: async () => { called = true; return []; } } as never;
  for (const [current, status] of [[null, 401], [{ user: { ...user, permissions: [] } }, 403]] as const) {
    const response = await handleUnitCatalogSurveysRoute(new Request("http://localhost/api/units/U/catalog/surveys"), "U", { getCurrentSession: async () => current } as never, service);
    expect(response.status).toBe(status);
  }
  expect(called).toBe(false);
});
it("passes the authenticated session and exact unit to the read service", async () => {
  const response = await handleUnitCatalogSurveysRoute(new Request("http://localhost/api/units/U/catalog/surveys"), "U", { getCurrentSession: async () => session } as never, { listSurveys: async (actual: unknown, id: string) => { expect(actual).toBe(session); expect(id).toBe("U"); return []; } } as never);
  expect(response.status).toBe(200);
  expect((await response.json()).data.items).toEqual([]);
});
it("does not expose surveys of an inaccessible or virtual unit", async () => {
  for (const unit of [null, { unitType: "VIRTUAL" }]) {
    let called = false;
    const service = new UnitCatalogService({ listSurveys: async () => { called = true; return []; } } as never, { findUnitSummary: async () => unit } as never);
    const failure = await service.listSurveys(session as never, "OTHER").catch((error: unknown) => error);
    expect(failure instanceof Error ? failure.message : null).toBe("UNIT_NOT_FOUND");
    expect(called).toBe(false);
  }
});
