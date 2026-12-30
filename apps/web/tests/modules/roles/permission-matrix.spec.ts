import { describe, expect, test } from "bun:test";
import { describeHistoryChange, filterPermissions, permissionAction, permissionChanges, permissionLabel } from "../../../modules/roles/permission-matrix";
import { permissionCatalog } from "@smsystem/permissions";
import { permissionPresentation } from "../../../modules/roles/permission-registry";

describe("permission matrix presentation", () => {
  const permissions = [
    { id: 1, permissionCode: "view_all_units", description: null, moduleName: "shared", platforms: ["WEB", "MOBILE"] as ("WEB" | "MOBILE")[] },
    { id: 2, permissionCode: "TASK_SUBMIT", description: null, moduleName: "tasks", platforms: ["MOBILE"] as ("WEB" | "MOBILE")[] },
    { id: 3, permissionCode: "NEW_DATABASE_PERMISSION", description: "Izin dari database", moduleName: "new_module" },
  ];

  test("shows the complete database catalog by default, including scope and unfamiliar codes", () => {
    expect(filterPermissions(permissions).map((item) => item.id).sort()).toEqual([1, 2, 3]);
  });

  test("platform filters retain permissions without optional platform metadata", () => {
    expect(filterPermissions(permissions, "WEB").map((item) => item.id).sort()).toEqual([1, 3]);
    expect(filterPermissions(permissions, "MOBILE").map((item) => item.id).sort()).toEqual([1, 2, 3]);
    expect(permissions).toHaveLength(3);
  });

  test("groups action names with different separators", () => {
    expect(permissionAction("PR_VIEW")).toBe("View");
    expect(permissionAction("bubut_invoice.cancel")).toBe("Other");
    expect(permissionAction("APPROVE_WO_ADVISOR")).toBe("Approve");
    expect(permissionAction("warehouse.stock.create")).toBe("Create");
  });

  test("labels the QA approval correctly", () => {
    expect(permissionLabel({ id: 1, permissionCode: "APPROVE_WO_ADVISOR", description: "Advisor", moduleName: "WO" })).toBe("Approve WO - tahap QA");
  });

  test("places the existing Countdown creation permission in the Countdown module", () => {
    expect(permissionPresentation("COUNTDOWN_CREATE")).toEqual(["Countdown", "Create", "Buat Countdown"]);
  });

  test("reports additions and removals independently of order", () => {
    expect(permissionChanges([1, 2], [2, 3])).toEqual({ added: [3], removed: [1] });
    expect(permissionChanges([1, 2], [2, 1])).toEqual({ added: [], removed: [] });
  });

  test("all known permissions have presentation metadata", () => {
    expect(permissionCatalog.filter((code) => !permissionPresentation(code))).toEqual([]);
  });

  test("history distinguishes missing old data from a real permission diff", () => {
    const permissions = [{ id: 1, permissionCode: "PR_VIEW", description: null, moduleName: "PR" }];
    expect(describeHistoryChange(null, { permissionIds: [1] }, permissions)).toContain("Daftar izin disimpan; data sebelumnya tidak tersedia.");
    expect(describeHistoryChange(JSON.stringify({ permissionIds: [] }), JSON.stringify({ permissionIds: [1] }), permissions)).toContain("+ PR_VIEW");
  });
});
