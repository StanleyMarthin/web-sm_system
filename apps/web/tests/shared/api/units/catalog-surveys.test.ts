import { afterEach, expect, it } from "bun:test";
import { fetchUnitCatalogSurveys } from "@/shared/api/units/unit-catalog";
const original = global.fetch;
afterEach(() => { global.fetch = original; });
it("keeps credentials, encoded unit scope and nullable tracking IDs", async () => {
  global.fetch = (async (input, init) => {
    expect(String(input)).toContain('/api/units/UNIT%2F1/catalog/surveys');
    expect(init?.credentials).toBe('include');
    return Response.json({ data: { items: [{ id: 'catalog-1', catalogItemId: 1, masterPanelId: null, componentName: 'BODY', panelName: 'DOOR', itemName: 'BOLT', partNumber: null, notes: 'Retak', photos: [{ url: 'https://photos/1.jpg', caption: null }] }] } });
  }) as typeof fetch;
  const rows = await fetchUnitCatalogSurveys('UNIT/1');
  expect(rows[0].masterPanelId).toBeNull();
  expect(rows[0].photos).toHaveLength(1);
});
it("rejects failure or malformed payload instead of showing a misleading empty table", async () => {
  global.fetch = (async () => Response.json({ message: 'Akses ditolak' }, { status: 403 })) as typeof fetch;
  await expect(fetchUnitCatalogSurveys('U')).rejects.toThrow('Akses ditolak');
  global.fetch = (async () => Response.json({ data: { items: [{ id: 'bad' }] } })) as typeof fetch;
  await expect(fetchUnitCatalogSurveys('U')).rejects.toThrow();
});
