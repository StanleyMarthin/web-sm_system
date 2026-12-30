import { describe, expect, test } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import { canOpenUnitTab } from "@/modules/units/unit-access";
import { resolveUnitTab, unitCountdownQuery, unitScopeFromUrl, unitScopeOptions, unitTabHref, unitTabs } from "@/modules/units/unit-navigation";
import type { UnitBoardRow } from "@smsystem/contracts/unit";

describe("unit scope URLs", () => {
  test("retired diagram links resolve to Parts without offering a second canvas menu", () => {
    expect(unitTabs).not.toContain("parts-panels");
    expect(resolveUnitTab("parts-panels")).toBe("master-panel");
    expect(resolveUnitTab("unknown")).toBeNull();
  });
  test("unit labels use names and disambiguate duplicates without exposing UUIDs", () => {
    const options = unitScopeOptions([
      { unitId: "uuid-a", unitName: "Mercedes", customerName: "Pemilik A" },
      { unitId: "uuid-b", unitName: "Mercedes", customerName: "Pemilik B" },
      { unitId: "uuid-c", unitName: "Volvo", customerName: "Pemilik C" },
    ] as UnitBoardRow[]);
    expect(options.map(option => option.label)).toEqual(["Mercedes · Pemilik A", "Mercedes · Pemilik B", "Volvo"]);
  });
  test("detail links enter Summary and unit scope follows only the current URL", () => {
    expect(unitScopeFromUrl("/units/MB%20500/panels/12", new URLSearchParams())).toBe("MB 500");
    expect(unitScopeFromUrl("/units", new URLSearchParams())).toBeNull();
    expect(unitScopeFromUrl("/dashboard", new URLSearchParams("unitId=OLD"))).toBeNull();
    expect(unitScopeFromUrl("/units/%broken", new URLSearchParams())).toBeNull();
    expect(unitScopeFromUrl("/units", new URLSearchParams("unitId=UNIT-A"))).toBe("UNIT-A");
  });

  test("changing or clearing a unit changes the path for every submenu", () => {
    for (const tab of unitTabs) {
      const selected = unitTabHref(tab, "MB 500/A");
      expect(new URL(selected, "http://local").pathname).toBe("/units/MB%20500%2FA");
      expect(new URL(selected, "http://local").searchParams.get("tab")).toBe(tab);
      expect(unitTabHref(tab, null)).toBe(tab === "summary" ? "/units" : `/units?tab=${tab}`);
      expect(unitTabHref(tab, "UNIT-B")).not.toContain("UNIT-A");
    }
    expect(unitTabHref(null)).toBe("/units");
    expect(unitTabHref(null, "UNIT-A")).toBe("/units?unitId=UNIT-A");
  });

  test("the path wins over stale countdown unit filters, including repeated values", () => {
    const query = { unitId: "STALE", filter: ["unitId:eq:OLD", "carId:eq:OTHER", "unitId:eq:THIRD", "status:eq:PLAN"] };
    expect(unitCountdownQuery(query, "CURRENT").filter).toEqual(["unitId:eq:CURRENT", "status:eq:PLAN"]);
    expect(unitCountdownQuery(query).filter).toEqual(["status:eq:PLAN"]);
    expect(unitCountdownQuery(query).unitId).toBeUndefined();
    expect(query.filter).toHaveLength(4);
  });

  test("catalog grants remain independent from countdown and Data Unit grants", () => {
    expect(canOpenUnitTab([permissionCodes.unitCatalogSurvey], "catalog")).toBe(true);
    expect(canOpenUnitTab([permissionCodes.unitCatalogSurvey], "master-panel")).toBe(true);
    expect(canOpenUnitTab([permissionCodes.unitCatalogSurvey], "summary")).toBe(false);
    expect(canOpenUnitTab([permissionCodes.unitCatalogSurvey], "countdown")).toBe(false);
    expect(canOpenUnitTab([permissionCodes.viewUnits], "catalog")).toBe(false);
    expect(canOpenUnitTab([permissionCodes.viewUnits], "countdown")).toBe(false);
    expect(canOpenUnitTab([permissionCodes.viewCountdown], "countdown")).toBe(true);
  });
});
