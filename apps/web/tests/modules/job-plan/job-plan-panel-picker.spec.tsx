import { expect, test } from "bun:test";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { jobPlanPanelPath, searchJobPlanPanels } from "@/modules/job-plan/components/job-plan-panel-picker";
import { buildUnitPanelCreateInput } from "@/modules/units/components/master-panel-create-form";

const records = [
  { id: 1, parentId: null, category: "INTERIOR", section: "PINTU DEPAN", name: "DOOR", children: [] },
  { id: 2, parentId: 1, category: "INTERIOR", section: "PINTU DEPAN", name: "DOORTRIM", children: [] },
  { id: 3, parentId: 2, category: "INTERIOR", section: "PINTU DEPAN", name: "RH", aliasName: "KANAN", partNumber: "PN-123", children: [] },
  { id: 4, parentId: 2, category: "INTERIOR", section: "PINTU DEPAN", name: "LH", children: [] },
] as UnitPanelRecord[];

test("panel picker searches full hierarchy, number and alias without losing the actual record ID", () => {
  expect(jobPlanPanelPath(records, records[2]!)).toBe("INTERIOR / PINTU DEPAN / DOOR / DOORTRIM / RH · PN-123");
  for (const query of ["doortrim rh", "PN-123", "kanan", "pintu RH"]) expect(searchJobPlanPanels(records, query).map(item => item.id)).toEqual([3]);
  expect(searchJobPlanPanels(records, "")).toHaveLength(4);
  expect(searchJobPlanPanels(records, "tidak ada")).toEqual([]);
});

test("new root uses a separate section and child inherits the same canonical Panel/Part context", () => {
  const values = { parentId: null, category: "INTERIOR", section: "JOK DEPAN", name: "DUDUKAN RH", partNumber: "ABC", qty: "1", initialCondition: "BEKAS", currentStatus: "UNKNOWN", notes: "Temuan anggota" };
  expect(buildUnitPanelCreateInput(values, null)).toMatchObject({ parentId: null, section: "JOK DEPAN", name: "DUDUKAN RH", category: "INTERIOR", partNumber: "ABC", notes: "Temuan anggota" });
  expect(buildUnitPanelCreateInput({ ...values, parentId: 2, category: "ENGINE", section: "SALAH", name: "BAUT" }, records[1]!)).toMatchObject({ parentId: 2, category: "INTERIOR", section: "PINTU DEPAN", name: "BAUT" });
  expect(() => buildUnitPanelCreateInput({ ...values, parentId: 99 }, records[1]!)).toThrow("Induk panel/part tidak tersedia");
});
