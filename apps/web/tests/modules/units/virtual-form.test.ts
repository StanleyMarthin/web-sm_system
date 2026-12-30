import { expect, test } from "bun:test";
import { createUnitRequestSchema } from "@smsystem/contracts/unit";
import { buildCreateUnitInput, emptyUnitForm } from "@/modules/units/components/unit-mutation-dialog";

test("unit form carries explicit virtual identity without inventing a project manager", () => {
  const form = { ...emptyUnitForm(), unitType: "VIRTUAL" as const, unitId: "SYN-OFFICE", unitName: "Synthetic Office" };
  const parsed = createUnitRequestSchema.parse(buildCreateUnitInput(form));
  expect(parsed.unitType).toBe("VIRTUAL");
  expect(parsed.kpId).toBeUndefined();
  expect(createUnitRequestSchema.safeParse(buildCreateUnitInput({ ...form, unitType: "PHYSICAL" })).success).toBe(false);
});
