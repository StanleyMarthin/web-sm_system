import { describe, expect, it } from "bun:test";
import { createPrRequestSchema, prItemRecordSchema } from "../../src/pr/pr";

describe("PR origin awaiting purchasing", () => {
  it("reads an item without an origin and still rejects unknown origins", () => {
    const item = {
      itemId: "ITEM-1", prId: "PR-1", itemName: "Bracket", description: null,
      originType: null, qty: 1, uom: "pcs", estimatedPrice: null, actualPrice: null,
      vendorId: null, vendorName: null, photoUrl: null, status: null,
      huntingNotes: null, arrivalDate: null,
    };
    expect(prItemRecordSchema.parse(item).originType).toBeNull();
    expect(prItemRecordSchema.safeParse({ ...item, originType: "UNKNOWN" }).success).toBe(false);
  });
});

describe("create PR request", () => {
  it("accepts an optional master panel reference for unit-preparation PRs", () => {
    const result = createPrRequestSchema.parse({
      carId: "UNIT-1",
      panelId: 123,
      targetDate: "2026-09-01",
      items: [
        {
          itemName: "Oil Dipstick",
          qty: 1,
          uom: "pcs",
        },
      ],
    });

    expect(result.panelId).toBe(123);
    expect(result.items[0]?.originType).toBeNull();
  });
});
