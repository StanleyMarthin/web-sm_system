import assert from "node:assert/strict";
import { describe, it } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import type { WebSession } from "@/services/auth/session.service";
import { UnitCatalogService } from "@/services/units/unit-catalog.service";

const minimalSession = {
  user: {
    employeeId: "EMP-CATALOG-1",
    permissions: [permissionCodes.unitCatalogSurvey],
    scope: {
      canViewAllUnits: false,
      canViewAssignedUnits: true,
    },
  },
} as unknown as WebSession;

describe("UnitCatalogService virtual unit exclusion", () => {
  it("rejects virtual unit getOverview and createAdditionalItem before repository calls", async () => {
    let listOverviewCalls = 0;
    let createAdditionalItemCalls = 0;

    const fakeCatalogRepo = {
      listOverview: async () => {
        listOverviewCalls += 1;
        return { unitId: "UNIT-VIRT", items: [] };
      },
      createAdditionalItem: async () => {
        createAdditionalItemCalls += 1;
        return { id: 1 };
      },
    };

    const fakeUnitsRepo = {
      findUnitSummary: async () => ({
        unitId: "UNIT-VIRT",
        unitType: "VIRTUAL" as const,
      }),
    };

    const service = new UnitCatalogService(fakeCatalogRepo as never, fakeUnitsRepo as never);

    await assert.rejects(
      () => service.getOverview(minimalSession, "UNIT-VIRT"),
      { message: "UNIT_NOT_FOUND" },
    );
    await assert.rejects(
      () => service.createAdditionalItem(minimalSession, "UNIT-VIRT", {} as never),
      { message: "UNIT_NOT_FOUND" },
    );

    assert.equal(listOverviewCalls, 0);
    assert.equal(createAdditionalItemCalls, 0);
  });

  it("delegates physical unit getOverview and preserves repository return value", async () => {
    const expectedOverview = { unitId: "UNIT-PHYS", components: [{ id: 10, name: "Engine" }] };
    let calledWithUnitId: string | null = null;

    const fakeCatalogRepo = {
      listOverview: async (unitId: string) => {
        calledWithUnitId = unitId;
        return expectedOverview;
      },
    };

    const fakeUnitsRepo = {
      findUnitSummary: async () => ({
        unitId: "UNIT-PHYS",
        unitType: "PHYSICAL" as const,
      }),
    };

    const service = new UnitCatalogService(fakeCatalogRepo as never, fakeUnitsRepo as never);
    const result = await service.getOverview(minimalSession, "UNIT-PHYS");

    assert.equal(calledWithUnitId, "UNIT-PHYS");
    assert.deepEqual(result, expectedOverview);
  });
});
