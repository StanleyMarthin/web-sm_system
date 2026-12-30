import { expect, test } from "bun:test";
import { handleUnitPanelFindingsRoute } from "@/routes/units/units.routes";
import { canWriteFinding } from "@/repositories/units/panel-findings.repo";

const auth = (permissions: string[]) => ({ getCurrentSession: async () => ({ user: { employeeId: "PIC", permissions } }) }) as never;
const input = { id: "6cac0783-2899-4cd9-8954-748f506b1908", divisionId: 12, initialFinding: "Retak", workDescription: "Repair", photoIds: [] };
const request = (body: unknown) => new Request("http://api.test/api/units/CAR/master-panels/7/findings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("survey permission saves a finding without creating a Countdown and validates the complete payload", async () => {
  let calls = 0;
  const service = { savePanelFinding: async (_s: unknown, unit: string, panel: number, body: unknown) => { calls++; expect([unit, panel, body]).toEqual(["CAR", 7, input]); return { id: input.id }; } } as never;
  expect((await handleUnitPanelFindingsRoute(request(input), "CAR", 7, auth(["UNIT_CATALOG_SURVEY"]), service)).status).toBe(200);
  for (const change of [{ initialFinding: " " }, { divisionId: 0 }, { photoIds: ["1", "1"] }, { photoIds: ["wrong"] }, { expectedVersion: 0 }, { createdBy: "OTHER" }]) {
    expect((await handleUnitPanelFindingsRoute(request({ ...input, ...change }), "CAR", 7, auth(["UNIT_CATALOG_SURVEY"]), service)).status).toBe(400);
  }
  expect(calls).toBe(1);
});

test("finding writes retain division ownership and report conflicts without logging a user out", async () => {
  expect(canWriteFinding({ actorId: "PIC", allowedDivisionIds: [12] }, 7)).toBe(false);
  expect(canWriteFinding({ actorId: "PIC", allowedDivisionIds: [12] }, null)).toBe(false);
  expect(canWriteFinding({ actorId: "MIS", allowedDivisionIds: null }, null)).toBe(true);
  for (const [code, status] of [["PANEL_FINDING_FORBIDDEN", 403], ["PANEL_FINDING_CONFLICT", 409], ["PANEL_FINDING_PHOTO_ASSIGNED", 409], ["PANEL_FINDING_PHOTO_INVALID", 400], ["UNIT_NOT_FOUND", 404]] as const) {
    const response = await handleUnitPanelFindingsRoute(request(input), "CAR", 7, auth(["UNIT_CATALOG_SURVEY"]), { savePanelFinding: async () => { throw Error(code); } } as never);
    expect(response.status).toBe(status);
  }
  expect((await handleUnitPanelFindingsRoute(request(input), "CAR", 7, auth(["VIEW_UNITS", "CAR_PROGRESS_DETAIL"]), {} as never)).status).toBe(403);
});
