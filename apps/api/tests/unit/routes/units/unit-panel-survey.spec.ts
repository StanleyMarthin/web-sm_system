import { expect, test } from "bun:test";
import { handleUnitPanelDetailRoute } from "@/routes/units/units.routes";

const read = ["VIEW_UNITS", "CAR_PROGRESS_DETAIL"];
const auth = (permissions: string[]) => ({ getCurrentSession: async () => ({ user: { employeeId: "PIC", permissions, scope: { unitIds: ["CAR"] } } }) }) as never;
const request = (body: unknown = { notes: "Temuan: busa retak.\nLangkah perbaikan: bahas KD.", expectedNotesVersion: "a".repeat(64) }) => new Request("http://api.test/api/units/CAR/master-panels/7", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("pendataan grants permit notes-only edits without Countdown or panel management", async () => {
  for (const grant of ["UNIT_CATALOG_SURVEY", "UNIT_CATALOG_MANAGE", "unit_panel.manage"]) {
    let saved: unknown;
    const response = await handleUnitPanelDetailRoute(request(), "CAR", 7, auth(grant === "unit_panel.manage" ? [...read, grant] : [grant]), {
      updateUnitPanelSurvey: async (_session: unknown, unit: string, id: number, input: unknown) => { saved = { unit, id, input }; return { id }; },
    } as never);
    expect(response.status).toBe(200);
    expect(saved).toMatchObject({ unit: "CAR", id: 7, input: { notes: "Temuan: busa retak.\nLangkah perbaikan: bahas KD." } });
  }
});

test("survey edits retain scope failures and structural update/delete guards", async () => {
  for (const permissions of [[], read, [...read, "COUNTDOWN_CREATE"], ["TASK_EXECUTE"]]) {
    expect((await handleUnitPanelDetailRoute(request(), "CAR", 7, auth(permissions), {} as never)).status).toBe(403);
  }
  for (const method of ["PUT", "DELETE"]) {
    expect((await handleUnitPanelDetailRoute(new Request("http://api.test", { method }), "CAR", 7, auth(["UNIT_CATALOG_SURVEY"]), {} as never)).status).toBe(403);
  }
  for (const [error, status] of [["UNIT_NOT_FOUND", 404], ["UNIT_PANEL_NOT_FOUND", 404], ["UNIT_PANEL_SURVEY_CONFLICT", 409], ["SCOPE_FORBIDDEN", 403]] as const) {
    const response = await handleUnitPanelDetailRoute(request(), "CAR", 7, auth(["UNIT_CATALOG_SURVEY"]), { updateUnitPanelSurvey: async () => { throw Error(error); } } as never);
    expect(response.status).toBe(status);
  }
});

test("survey boundary rejects structural fields, missing version and excessive notes", async () => {
  for (const body of [{ notes: "x" }, { notes: "x", expectedNotesVersion: "bad" }, { notes: "x".repeat(2001), expectedNotesVersion: "a".repeat(64) }, { notes: "x", expectedNotesVersion: "a".repeat(64), parentId: 999 }]) {
    expect((await handleUnitPanelDetailRoute(request(body), "CAR", 7, auth(["UNIT_CATALOG_SURVEY"]), {} as never)).status).toBe(400);
  }
});

test("survey can save part details including zero quantity without allowing structural changes", async () => {
  const input = { notes: "Retak\n\nLangkah perbaikan:\nRepair", expectedNotesVersion: "a".repeat(64), expectedSurveyVersion: "b".repeat(64), partNumber: "PN-7", qty: 0, initialCondition: "DAMAGED", currentStatus: "REMOVED" };
  let saved: unknown;
  let calls = 0;
  const service = { updateUnitPanelSurvey: async (_s: unknown, _u: string, _id: number, body: unknown) => { saved = body; calls++; return { id: 7 }; } } as never;
  const response = await handleUnitPanelDetailRoute(request(input), "CAR", 7, auth(["UNIT_CATALOG_SURVEY"]), service);
  expect(response.status).toBe(200); expect(saved).toEqual(input);
  for (const change of [
    { qty: -1 }, { qty: Infinity }, { qty: null }, { qty: "0" }, { qty: 100_001 },
    { partNumber: "x".repeat(101) }, { initialCondition: "x".repeat(51) }, { currentStatus: "x".repeat(51) },
    { expectedSurveyVersion: "bad" }, { expectedSurveyVersion: null },
    { parentId: 99 }, { name: "RENAME" }, { carId: "OTHER" }, { sourcePart: "CATALOG" },
  ]) {
    expect((await handleUnitPanelDetailRoute(request({ ...input, ...change }), "CAR", 7, auth(["UNIT_CATALOG_SURVEY"]), service)).status).toBe(400);
  }
  expect(calls).toBe(1);
});

test("survey preserves explicit nulls, trims text, and does not synthesize omitted metadata", async () => {
  const inputs: unknown[] = [];
  const service = { updateUnitPanelSurvey: async (_s: unknown, _u: string, _id: number, body: unknown) => { inputs.push(body); return { id: 7 }; } } as never;
  const credentials = auth(["UNIT_CATALOG_SURVEY"]);
  const expectedNotesVersion = "a".repeat(64);
  for (const body of [
    { notes: null, expectedNotesVersion, partNumber: null, initialCondition: null, currentStatus: null },
    { notes: "  Retak  ", expectedNotesVersion, partNumber: "  PN-7  ", initialCondition: "  GOOD  ", currentStatus: "  INSTALLED  ", qty: 0.001 },
    { notes: "Catatan saja", expectedNotesVersion },
  ]) {
    expect((await handleUnitPanelDetailRoute(request(body), "CAR", 7, credentials, service)).status).toBe(200);
  }
  expect(inputs).toEqual([
    { notes: null, expectedNotesVersion, partNumber: null, initialCondition: null, currentStatus: null },
    { notes: "Retak", expectedNotesVersion, partNumber: "PN-7", initialCondition: "GOOD", currentStatus: "INSTALLED", qty: 0.001 },
    { notes: "Catatan saja", expectedNotesVersion },
  ]);
});

test("survey version supplements rather than replaces the mandatory notes version", async () => {
  let calls = 0;
  const service = { updateUnitPanelSurvey: async () => { calls++; return { id: 7 }; } } as never;
  const credentials = auth(["UNIT_CATALOG_SURVEY"]);
  for (const body of [
    { notes: "Retak", expectedSurveyVersion: "b".repeat(64), qty: 0 },
    { expectedNotesVersion: "a".repeat(64), expectedSurveyVersion: "b".repeat(64), qty: 0 },
  ]) {
    expect((await handleUnitPanelDetailRoute(request(body), "CAR", 7, credentials, service)).status).toBe(400);
  }
  expect(calls).toBe(0);
});
