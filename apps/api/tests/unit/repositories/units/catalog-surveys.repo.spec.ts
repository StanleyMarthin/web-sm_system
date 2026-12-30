import { expect, it } from "bun:test";
import { UnitCatalogRepository } from "../../../../src/repositories/units/unit-catalog.repo";

it("lists surveyed Catalog and direct parts once, without mistaking work-only parts for surveys", async () => {
  const calls: { sql: string; values: unknown[] }[] = [];
  const data = [
    [
      { id: 7, catalogItemId: 1, itemName: "Surveyed master", notes: "Retak\n\nLangkah perbaikan:\nRepair", surveyData: { surveyedAt: "2026-12-29", photos: ["https://photos/a.jpg"] } },
      { id: 8, itemName: "Only Countdown", notes: null, surveyData: null },
      { id: 9, itemName: "Direct photo", notes: null, surveyData: null },
      { id: 10, itemName: "Direct notes", notes: "Perlu dicek", surveyData: null },
    ],
    [{ id: 2, itemName: "Reference", surveyData: JSON.stringify({ actualName: "Survey alias", notes: "Hilang", photos: [{ fileUrl: "https://photos/b.jpg", caption: "Awal" }] }) }, { id: 3, surveyData: "invalid" }],
    [{ panelId: 7, url: "https://photos/a.jpg", caption: "Crack" }, { panelId: 9, url: "https://photos/direct.jpg", caption: null }],
  ];
  const repo = new UnitCatalogRepository(() => ({ query: async (sql: string, values: unknown[]) => { calls.push({ sql, values }); return [data[calls.length - 1]]; } }) as never, {} as never);
  const rows = await repo.listSurveys("UNIT-1");
  expect(rows.map(row => row.id)).toEqual(["part-7", "part-9", "part-10", "catalog-2"]);
  expect(rows[0].photos).toEqual([{ url: "https://photos/a.jpg", caption: "Crack" }]);
  expect(rows[0].notes).toContain("Langkah perbaikan");
  expect(rows[1].masterPanelId).toBe(9);
  expect(rows[3]).toMatchObject({ itemName: "Survey alias", notes: "Hilang", masterPanelId: null, catalogItemId: 2 });
  expect(rows[3].photos[0].caption).toBe("Awal");
  expect(calls.length).toBe(3);
  for (const call of calls) { expect(call.values).toEqual(["UNIT-1"]); expect(call.sql).toContain("car_id = ?"); }
  expect(calls[1].sql).toContain("NOT EXISTS");
});

it("Catalog pendataan shows each canonical finding and only its own photos", async () => {
  const data = [[
    { id: 7, findingId: "F1", initialFinding: "Retak", workDescription: "Sanding", notes: "Old shared cache", itemName: "Part yang sama", surveyData: { photos: ["https://photos/reference.jpg"] } },
    { id: 7, findingId: "F2", initialFinding: "Kabel putus", workDescription: "Repair kabel", notes: "Old shared cache", itemName: "Part yang sama", surveyData: {} },
  ], [], [
    { panelId: 7, findingId: "F1", url: "https://photos/interior.jpg", caption: null },
    { panelId: 7, findingId: "F2", url: "https://photos/mechanic.jpg", caption: null },
  ]];
  let index = 0;
  const repo = new UnitCatalogRepository(() => ({ query: async () => [data[index++]] }) as never, {} as never);
  const rows = await repo.listSurveys("UNIT-1");
  expect(rows.map(row => row.id)).toEqual(["finding-F1", "finding-F2"]);
  expect(rows[0].notes).toBe("Retak\n\nLangkah perbaikan:\nSanding");
  expect(rows[1].notes).toBe("Kabel putus\n\nLangkah perbaikan:\nRepair kabel");
  expect(rows[0].photos.map(photo => photo.url)).toEqual(["https://photos/interior.jpg"]);
  expect(rows[1].photos.map(photo => photo.url)).toEqual(["https://photos/mechanic.jpg"]);
});
