import { saveWorkHoursControlSchema, workHoursDateSchema, workHoursWeekDates, type SaveWorkHoursControl, type WorkHoursControl, type WorkHoursMetadata, type MonitoringHistoryEntry } from "@smsystem/contracts/monitoring";
import type { WebSession } from "@/services/auth/session.service";
import { DefaultCalendarService, type CalendarService } from "@/services/calendar/calendar.service";
import { MySqlWorkHoursRepository, WorkHoursError, canManageEmployeeHours, canManageWorkHours, type WorkHoursRepository } from "@/repositories/monitoring/work-hours.repo";

export interface WorkHoursService {
  getMetadata(session: WebSession, date: string): Promise<WorkHoursMetadata>;
  getMonitoringHistory(session: WebSession, planId: string): Promise<MonitoringHistoryEntry[]>;
  saveControl(session: WebSession, input: SaveWorkHoursControl): Promise<WorkHoursControl>;
  deleteControl(session: WebSession, id: string, expectedVersion: number): Promise<void>;
}

export class DefaultWorkHoursService implements WorkHoursService {
  constructor(
    private readonly repository: WorkHoursRepository = new MySqlWorkHoursRepository(),
    private readonly calendar: Pick<CalendarService, "getWorkingDays"> = new DefaultCalendarService(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async getMetadata(session: WebSession, date: string): Promise<WorkHoursMetadata> {
    const dates = workHoursWeekDates(date);
    const [employees, units, stored, schedule, monitoring] = await Promise.all([
      this.repository.listEmployees(session, dates[0]!, dates[6]!), this.repository.listUnits(session),
      this.repository.listControls(session, dates[0]!, dates[6]!),
      this.calendar.getWorkingDays(session, { startDate: dates[0]!, endDate: dates[6]!, includeOvertime: false }),
      this.repository.listMonitoring(session, { start: dates[0]!, end: dates[6]! }),
    ]);
    return {
      weekStartDate: dates[0]!, dates,
      defaultNormalMinutes: Object.fromEntries(schedule.days.map((day) => [day.date, Math.min(1440, Math.round(day.workingHours * 60))])),
      employees: employees.map((employee) => ({ employeeId: employee.employeeId, employeeName: employee.employeeName,
        divisionId: employee.divisionId, divisionName: employee.divisionName,
        canManageHours: stored.storageAvailable && canManageEmployeeHours(session, employee) })),
      units, controls: stored.controls, monitoring, canManageControlHours: stored.storageAvailable && canManageWorkHours(session),
      storageAvailable: stored.storageAvailable,
    };
  }

  getMonitoringHistory(session: WebSession, planId: string) {
    return this.repository.listMonitoring(session, { planId });
  }

  async saveControl(session: WebSession, input: SaveWorkHoursControl) {
    const parsed = saveWorkHoursControlSchema.parse(input);
    const today = new Date(this.now().getTime() + 7 * 3600_000).toISOString().slice(0, 10);
    if (workHoursDateSchema.parse(parsed.workDate) > today) throw new WorkHoursError("WORK_HOURS_FUTURE_DATE", 400, "Jam aktual tidak dapat diisi untuk tanggal mendatang.");
    return this.repository.saveControl(session, parsed);
  }

  deleteControl(session: WebSession, id: string, expectedVersion: number) {
    return this.repository.deleteControl(session, id, expectedVersion);
  }
}
