import { expect, test } from "bun:test";
import { saveWorkHoursControlSchema, workHoursDateSchema, workHoursWeekDates } from "../../src/monitoring/work-hours";

test("weekly hours are Monday through Sunday across months and years", () => {
  expect(workHoursWeekDates("2027-01-01")).toEqual(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
  expect(workHoursDateSchema.safeParse("2026-02-30").success).toBe(false);
});

test("manual daily total validates minutes, reason and concurrent version", () => {
  const input = { employeeId: "EMP", workDate: "2026-11-18", normalMinutes: 480, overtimeMinutes: 120, note: "Kontrol divisi", expectedVersion: null };
  expect(saveWorkHoursControlSchema.safeParse(input).success).toBe(true);
  for (const invalid of [{ normalMinutes: -1 }, { normalMinutes: 1440, overtimeMinutes: 1 }, { note: " " }, { expectedVersion: 0 }]) {
    expect(saveWorkHoursControlSchema.safeParse({ ...input, ...invalid }).success).toBe(false);
  }
});
