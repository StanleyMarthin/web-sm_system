import { expect, test } from "bun:test";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { buildPartTree, flattenParts, partGroupSummary, partHours, partMatchesSearch } from "@/modules/units/part-tree";

function part(id: number, values: Partial<UnitPanelRecord> = {}): UnitPanelRecord {
  return { id, category: "INTERIOR", section: "DOORTRIM", name: "Bracket", children: [], totalHours: 0, remainingHours: 0, operationalStatus: "MENUNGGU", progressPercent: 0, ...values } as UnitPanelRecord;
}
test("tree preserves unique stable IDs, explicit parents and same-name parts", () => {
  const child = part(2, { parentId: 1 });
  const root = part(1, { children: [child] });
  const tree = buildPartTree([root, child, part(3, { category: "ENGINE" })]);
  expect(flattenParts([root, child])).toHaveLength(2);
  expect(tree.map(group => group.category)).toEqual(["ENGINE", "INTERIOR"]);
  expect(tree[1].sections[0].parts.map(part => part.id)).toEqual([1, 2]);
  expect(tree[1].count).toBe(2);
});
test("progress uses recorded percentage weighted by target; zero-progress and completed rows count", () => {
  const parts = [part(1, { totalHours: 8, remainingHours: 1, progressPercent: 50, operationalStatus: "PROSES" }), part(2, { totalHours: 2, progressPercent: 0 })];
  expect(partGroupSummary(parts)).toMatchObject({ progress: 40, status: "Proses", totalHours: 10, remainingHours: 1 });
  expect(partGroupSummary([part(1, { progressPercent: 100, operationalStatus: "SELESAI" })]).status).toBe("Selesai");
  expect(buildPartTree([])).toEqual([]);
});
test("work hours retain minutes and unknown values remain unknown", () => {
  expect(partHours(7.5)).toBe("7:30");
  expect(partHours(0)).toBe("0:00");
  expect(partHours(null)).toBe("-");
  expect(partHours("bad")).toBe("-");
  expect(partHours(true)).toBe("-");
  expect(partHours(" ")).toBe("-");
  expect(partGroupSummary([part(1)]).totalActualHours).toBe(undefined);
});

test("deep search retains the ancestor chain and tolerates circular legacy parents", () => {
  const parts = [part(1), part(2, { parentId: 1 }), part(3, { parentId: 2, name: "KANCING KHUSUS" })];
  expect(partMatchesSearch(parts[0], parts, "kancing")).toBe(true);
  expect(partMatchesSearch(parts[0], parts, "not found")).toBe(false);
  expect(partMatchesSearch(part(1, { parentId: 2 }), [part(1, { parentId: 2 }), part(2, { parentId: 1 })], "absent")).toBe(false);
  expect(partGroupSummary([part(1, { totalHours: 8, remainingHours: 1, totalActualHours: 4 })]).totalActualHours).toBe(4);
});
