import { describe, expect, test } from "bun:test";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { flattenPrMasterPanels, resolvePrMasterSelection } from "../../../modules/pr/pr-master-panels";

const record = (id: number, patch: Partial<UnitPanelRecord> = {}): UnitPanelRecord => ({
  id, carId: "UNIT-1", name: `Part ${id}`, isActive: true, children: [], ...patch,
} as UnitPanelRecord);

describe("PR master choices", () => {
  test("includes nested child parts and preserves exact ids for duplicate names", () => {
    const records = flattenPrMasterPanels([record(1, { children: [record(2, {name: "Bracket"})] }), record(3, { name: "Bracket" })]);
    expect(records.map((part) => part.id)).toEqual([1, 2, 3]);
    expect(resolvePrMasterSelection("UNIT-1", [2], records)).toEqual({ names: ["Bracket"], panelId: 2 });
    expect(resolvePrMasterSelection("UNIT-1", [2, 3], records)).toEqual({ names: ["Bracket", "Bracket"], panelId: null });
  });
  test("rejects missing, foreign-unit and inactive parts", () => {
    const records = [record(1), record(2, { carId: "UNIT-2" }), record(3, { isActive: false })];
    for (const ids of [[], [null], [2], [3], [1, null]]) {
      expect(() => resolvePrMasterSelection("UNIT-1", ids, records)).toThrow();
    }
  });
});
