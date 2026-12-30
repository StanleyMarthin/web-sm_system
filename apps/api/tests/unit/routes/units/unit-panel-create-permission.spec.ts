import { describe, expect, it } from "bun:test";
import { handleUnitPanelsRoute, handleUnitPanelDetailRoute } from "@/routes/units/units.routes";

const readPermissions = ["VIEW_UNITS", "CAR_PROGRESS_DETAIL"];
const auth = (permissions: string[]) => ({ async getCurrentSession() {
  return { user: { employeeId: "KD-1", permissions, scope: { canViewAllUnits: false, divisionIds: [7], unitIds: ["CAR-1"] } } };
} }) as never;

describe("panel creation for Countdown authors", () => {
  for (const permission of ["COUNTDOWN_CREATE", "unit_panel.manage"]) {
    it(`allows scoped creation using ${permission} without depending on the role name`, async () => {
      let actor: string | undefined;
      const response = await handleUnitPanelsRoute(new Request("http://api.test/api/units/CAR-1/master-panels", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ section: "Jok depan", name: "Bracket", category: "Interior", parentId: 1 }),
      }), "CAR-1", auth([...readPermissions, permission]), { async createUnitPanel(session: { user: { employeeId: string } }) {
        actor = session.user.employeeId;
        return { id: 2, name: "Bracket", parentId: 1 };
      } } as never);
      expect(response.status).toBe(201);
      expect(actor).toBe("KD-1");
    });
  }

  it("retains update/delete permission and unit detail read requirements", async () => {
    for (const method of ["PUT", "DELETE"]) {
      const response = await handleUnitPanelDetailRoute(new Request("http://api.test/api/units/CAR-1/master-panels/2", { method }),
        "CAR-1", 2, auth([...readPermissions, "COUNTDOWN_CREATE"]), {} as never);
      expect(response.status).toBe(403);
    }
    for (const permissions of [readPermissions, ["VIEW_UNITS", "COUNTDOWN_CREATE"]]) {
      const response = await handleUnitPanelsRoute(new Request("http://api.test/api/units/CAR-1/master-panels", { method: "POST" }),
        "CAR-1", auth(permissions), {} as never);
      expect(response.status).toBe(403);
    }
  });

  it("preserves repository rejection for units outside the author's scope", async () => {
    const response = await handleUnitPanelsRoute(new Request("http://api.test/api/units/FOREIGN/master-panels", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ section: "Panel", name: "Part" }),
    }), "FOREIGN", auth([...readPermissions, "COUNTDOWN_CREATE"]), { async createUnitPanel() { throw new Error("SCOPE_FORBIDDEN"); } } as never);
    expect(response.status).toBe(403);
    expect((await response.json()).errorCode).toBe("SCOPE_FORBIDDEN");
  });
});

for (const permission of ["UNIT_CATALOG_SURVEY", "UNIT_CATALOG_MANAGE"]) {
  it(`allows ${permission} to read and add scoped parts without generic unit access`, async () => {
    const user = auth([permission]);
    const scope = { canViewAllUnits: false, divisionIds: [7], unitIds: ["CAR-1"] };
    const seen: unknown[] = [];
    const service = {
      async getUnitPanels(session: { user: { scope: unknown } }) { seen.push(session.user.scope); return { tree: [] }; },
      async getUnitPanelDetail(session: { user: { scope: unknown } }) { seen.push(session.user.scope); return { panel: { id: 2 } }; },
      async createUnitPanel(session: { user: { scope: unknown } }) { seen.push(session.user.scope); return { id: 2 }; },
    } as never;
    expect((await handleUnitPanelsRoute(new Request("http://api.test/api/units/CAR-1/master-panels"), "CAR-1", user, service)).status).toBe(200);
    expect((await handleUnitPanelDetailRoute(new Request("http://api.test/api/units/CAR-1/master-panels/2"), "CAR-1", 2, user, service)).status).toBe(200);
    expect((await handleUnitPanelsRoute(new Request("http://api.test/api/units/CAR-1/master-panels", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ section: "PINTU", name: "DOORTRIM" }),
    }), "CAR-1", user, service)).status).toBe(201);
    expect(seen).toEqual([scope, scope, scope]);
    for (const method of ["PUT", "DELETE"]) {
      expect((await handleUnitPanelDetailRoute(new Request("http://api.test", { method }), "CAR-1", 2, user, {} as never)).status).toBe(403);
    }
    const denied = await handleUnitPanelsRoute(new Request("http://api.test", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ section: "Panel", name: "Part" }),
    }), "FOREIGN", user, { async createUnitPanel() { throw Error("SCOPE_FORBIDDEN"); } } as never);
    expect(denied.status).toBe(403);
  });
}
