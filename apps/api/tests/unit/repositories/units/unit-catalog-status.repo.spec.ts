import { expect, test } from "bun:test";
import { UnitCatalogRepository } from "../../../../src/repositories/units/unit-catalog.repo";

test("Catalog reads physical statuses from survey JSON without losing condition", async () => {
  for (const availability of ["AVAILABLE", "NOT_AVAILABLE", "INSTALLED", "REMOVED", "STORED"]) {
    const db = { query: async (sql: string) => [sql.includes("FROM unit_catalog uc") ? [{ id: 1, promotedPanelId: null, aliasName: null, code: null, partNumber: "PN-1", itemName: "DOORTRIM", position: null, qtyNormal: 1, isRestoration: 0, surveyData: JSON.stringify({ availability, condition: "GOOD" }), createdAt: null, updatedAt: null }] : []] };
    const repo = new UnitCatalogRepository(() => db as never, {} as never);
    const item = await repo.getItem("CAR", 1);
    expect(item?.availabilityStatus).toBe(availability);
    expect(item?.conditionStatus).toBe("GOOD");
  }
});
