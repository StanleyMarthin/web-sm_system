import { describe, expect, it } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import { buildNavigation, scopeUnitsNavigation } from "../../../shared/navigation/modules";

const spfItems = (permissions: string[]) =>
  buildNavigation(permissions)
    .find((item) => item.id === "spf")
    ?.subItems?.map((item) => item.id);

it("weekly hours live under Monitoring while Actual remains a separate route", () => {
  const nav = buildNavigation([permissionCodes.listCarProgress, permissionCodes.reportView]);
  const monitoring = nav.find((item) => item.id === "monitoring")?.subItems ?? [];
  expect(monitoring.find((item) => item.id === "monitoring-work-hours")?.href).toBe("/monitoring/work-hours");
  expect(monitoring.find((item) => item.id === "monitoring-list")?.href).toBe("/monitoring/employee");
  expect(nav.find((item) => item.id === "reports")?.subItems?.some((item) => item.id === "reports-employee")).toBe(false);
  expect(buildNavigation([permissionCodes.reportView]).find((item) => item.id === "monitoring")).toBeUndefined();
});

describe("SPF navigation permissions", () => {
  it("hides SPF without permission", () => {
    expect(spfItems([])).toBeUndefined();
  });

  it("shows only the workflows allowed by each SPF permission", () => {
    expect(spfItems([permissionCodes.spfApprove])).toEqual(["spf-periods"]);
    expect(spfItems([permissionCodes.spfPublish])).toEqual(["spf-periods", "spf-clients"]);
    expect(spfItems([permissionCodes.spfAdmin])).toEqual(["spf-periods", "spf-clients"]);
  });

  it("shows administration only for the identity-bound superadmin", () => {
    expect(
      buildNavigation([permissionCodes.manageUsers], { employeeId: "SM-03.004", roleName: "mis" })
        .find((item) => item.id === "users")
        ?.subItems?.map((item) => item.id),
    ).toEqual(["users-list", "roles-matrix", "divisions-management"]);
    expect(buildNavigation([], { employeeId: "SM-03.005" }).find((item) => item.id === "users")).toBeUndefined();
  });
});

describe("Unit catalog navigation permissions", () => {
  it("shows Units when the user only has catalog access", () => {
    expect(
      buildNavigation([permissionCodes.unitCatalogView])
        .find((item) => item.id === "units")
        ?.label,
    ).toBe("Units");
  });

  it("exposes Data Unit and all permitted submenus before opening a detail", () => {
    const nav = buildNavigation([permissionCodes.viewUnits, permissionCodes.unitCatalogSurvey, permissionCodes.viewCountdown]);
    const units = nav.find(item => item.id === "units")!;
    expect(units.href).toBe("/units");
    expect(units.subItems?.map(item => item.href)).toEqual([
      "/units", "/units?tab=catalog", "/units?tab=master-panel", "/units?tab=countdown",
    ]);
  });

  it("scopes permitted links, retains the Data Unit reset and forgets scope on /units", () => {
    const base = buildNavigation([permissionCodes.viewUnits, permissionCodes.unitCatalogView]);
    const scoped = scopeUnitsNavigation(base, "UNIT A").find(item => item.id === "units")!;
    expect(scoped.subItems?.find(item => item.id === "unit-data")?.href).toBe("/units");
    expect(scoped.subItems?.find(item => item.id === "unit-summary")?.href).toBe("/units/UNIT%20A?tab=summary");
    expect(scoped.subItems?.find(item => item.id === "unit-catalog")?.href).toBe("/units/UNIT%20A?tab=catalog");
    expect(scoped.subItems?.some(item => item.id === "unit-countdown")).toBe(false);
    expect(scopeUnitsNavigation(base, null)).toEqual(base);
    expect(base.find(item => item.id === "units")?.subItems?.some(item => item.href?.includes("UNIT%20A"))).toBe(false);
  });

  it("catalog-only navigation adds no unauthorized unit or countdown destinations", () => {
    const units = scopeUnitsNavigation(buildNavigation([permissionCodes.unitCatalogView]), "UNIT-A").find(item => item.id === "units")!;
    expect(units.subItems?.map(item => item.id)).toEqual(["unit-catalog"]);
  });
});


describe("MIS role matrix and operational grants", () => {
  it("shows the matrix to MIS with a DB grant without granting superadmin identity", () => {
    const user = buildNavigation([permissionCodes.manageUsers], {employeeId: "MIS-OTHER", roleName: "mis"});
    expect(user.find(item => item.id === "users")?.subItems?.map(item => item.id)).toContain("roles-matrix");
    expect(buildNavigation([permissionCodes.manageUsers], {employeeId: "MIS-OTHER", roleName: "qa"})
      .find(item => item.id === "users")?.subItems?.some(item => item.id === "roles-matrix")).not.toBe(true);
  });
  it("CREATE_TASK opens Job Plan navigation without UPDATE_PLAN", () => {
    expect(buildNavigation([permissionCodes.createTask]).find(item => item.id === "monitoring")?.subItems?.some(item => item.id === "job-plan")).toBe(true);
  });
  it("self activity permissions expose Job Plan without granting monitoring or administration", () => {
    for (const permission of [permissionCodes.taskExecute, permissionCodes.taskSubmit]) {
      const nav = buildNavigation([permission]);
      expect(nav.find(item => item.id === "monitoring")?.subItems?.map(item => item.id)).toEqual(["job-plan"]);
      expect(nav.find(item => item.id === "users")).toBeUndefined();
    }
    expect(buildNavigation([]).find(item => item.id === "monitoring")).toBeUndefined();
  });
});


it("Purchase and Warehouse expose each canonical destination once",()=>{
 const nav=buildNavigation([permissionCodes.purchaseView,permissionCodes.warehouseView,permissionCodes.inventoryView,permissionCodes.warehouseStockCardView]);
 for(const id of ["purchase","warehouse"]){
  const items=nav.find(item=>item.id===id)!.subItems!;
  expect(new Set(items.map(item=>item.href)).size).toBe(items.length);
  const represented=items.flatMap(item=>item.activeHrefs??(item.href?[item.href]:[]));
  expect(new Set(represented).size).toBe(represented.length);
 }
 const warehouse=nav.find(item=>item.id==="warehouse")!.subItems!;
 expect(warehouse.some(item=>item.href?.includes("section=stock-card"))).toBe(false);
 expect(warehouse.some(item=>item.activeHrefs?.includes("/warehouse?engine=stock-cards"))).toBe(true);
 expect(warehouse.some(item=>item.href?.includes("section=stock-items"))).toBe(true);
});
