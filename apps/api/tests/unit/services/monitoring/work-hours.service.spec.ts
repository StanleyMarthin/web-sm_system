import { expect, test } from "bun:test";
import type { WorkHoursRepository } from "@/repositories/monitoring/work-hours.repo";
import { DefaultWorkHoursService } from "../../../../src/services/monitoring/work-hours.service";
import type { CalendarService } from "@/services/calendar/calendar.service";
import type { WebSession } from "@/services/auth/session.service";

const session = { user: { employeeId: "KD", permissions: ["TASK_CHECKPOINT"], roleProfile: { webEnabled: true, approvalRank: 1 } } } as WebSession;
function setup(storageAvailable = true) {
  const calls: unknown[] = [];
  const repo = {
    listEmployees: async () => [{ employeeId: "KD", employeeName: "Rina", divisionId: 12, divisionName: "Interior", approvalRank: 1 }, { employeeId: "PM", employeeName: "Atasan", divisionId: 12, divisionName: "Interior", approvalRank: 9 }],
    listUnits: async () => [], listControls: async () => ({ storageAvailable, controls: [] }),
    listMonitoring: async () => [],
    saveControl: async (_: unknown, input: unknown) => { calls.push(input); return input; }, deleteControl: async () => {},
  } as unknown as WorkHoursRepository;
  const calendar = { getWorkingDays: async () => ({ days: [{ date: "2026-11-16", workingHours: 8 }, { date: "2026-11-21", workingHours: 5 }, { date: "2026-11-22", workingHours: 0 }] }) } as unknown as CalendarService;
  return { service: new DefaultWorkHoursService(repo, calendar, () => new Date("2026-11-17T18:00:00Z")), calls };
}
test("metadata uses calendar suggestions without creating actual hours and honors target ranks", async () => {
  const { service } = setup();
  const data = await service.getMetadata(session, "2026-11-18");
  expect(data.defaultNormalMinutes).toEqual({ "2026-11-16": 480, "2026-11-21": 300, "2026-11-22": 0 });
  expect(data.controls).toEqual([]);
  expect(data.employees.map((employee) => employee.canManageHours)).toEqual([true, false]);
  const missing = await setup(false).service.getMetadata(session, "2026-11-18");
  expect(missing.canManageControlHours).toBe(false);
  expect(missing.employees.every((employee) => !employee.canManageHours)).toBe(true);
});
test("future actual input is rejected using WIB date before writing", async () => {
  const { service, calls } = setup();
  const input = { employeeId: "KD", workDate: "2026-11-19", normalMinutes: 480, overtimeMinutes: 0, note: "Kontrol", expectedVersion: null };
  const error = await service.saveControl(session, input).then(() => null, (failure: unknown) => failure);
  expect(error as Record<string, unknown>).toMatchObject({ code: "WORK_HOURS_FUTURE_DATE" });
  expect(calls).toEqual([]);
  await service.saveControl(session, { ...input, workDate: "2026-11-18" });
  expect(calls.length).toBe(1);
});
