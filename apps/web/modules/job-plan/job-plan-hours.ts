import { getNormalCapacityHours } from "@smsystem/contracts/job-plan-schedule";
import {
  compareJobPlanRows,
  jobPlanBreakMinutesForWindow,
  jobPlanEmployeeName,
  minutesToTime,
  parseClockMinutes,
  type JobPlanEmployeeOption,
  type JobPlanRuntimeDisplayRow,
} from "./job-plan-planner";
import { parseSmsDurationMinutes } from "@/shared/datagrid/parsers";
import { fetchJobPlanRuntimeList } from "@/shared/api/job-plan/job-plan-runtime";
import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";

export async function fetchJobPlanHoursRows(userId: string, date: string) {
  const items: JobPlanRuntimeReadItem[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= 25; page++) {
    const result = await fetchJobPlanRuntimeList({ userId, date, view: "browse", workMode: "all", page, limit: 200 });
    if (!result.success) return result;
    for (const item of result.result.items) {
      if (seen.has(item.plan_id)) throw new Error("Halaman Plan berulang; muat ulang jam kerja.");
      seen.add(item.plan_id);
      items.push(item);
    }
    if (result.result.items.length < 200) return { ...result, result: { ...result.result, items, count: items.length } };
  }
  throw new Error("Daftar Plan belum termuat lengkap. Jam kerja belum dapat dihitung.");
}

export interface JobPlanHoursMember {
  employeeId: string;
  employeeName: string;
  normalMinutes: number;
  overtimeMinutes: number;
  pendingMinutes: number;
  requiredMinutes: number;
  overlap: boolean;
  invalidTime: boolean;
  plans: JobPlanRuntimeDisplayRow[];
}

export interface JobPlanHoursDivision {
  key: string;
  name: string;
  members: JobPlanHoursMember[];
  normalMinutes: number;
  overtimeMinutes: number;
  pendingMinutes: number;
  fulfilledMembers: number;
}

export function jobPlanHoursStatus(member: JobPlanHoursMember) {
  if (member.invalidTime) return "Periksa jam";
  if (member.overlap) return "Jam bertumpuk";
  if (!member.requiredMinutes) return "Tanpa jam normal";
  if (member.normalMinutes > member.requiredMinutes) return "Melebihi patokan";
  if (member.normalMinutes === member.requiredMinutes) return "Terpenuhi";
  return member.plans.length ? "Belum terpenuhi" : "Belum ada Plan";
}

export function buildJobPlanHoursTree(
  rows: JobPlanRuntimeDisplayRow[],
  employees: JobPlanEmployeeOption[],
  date: string,
  divisionFilter = "",
): JobPlanHoursDivision[] {
  const requiredMinutes = Math.round(getNormalCapacityHours(date) * 60);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(requiredMinutes)) return [];
  const divisions = new Map<string, JobPlanHoursDivision>();
  function memberFor(divisionId: number | null, divisionName: string, employeeId: string, employeeName: string) {
    const name = divisionName || "Tanpa divisi";
    if (divisionFilter && name !== divisionFilter) return null;
    const key = divisionId == null ? name : String(divisionId);
    let division = divisions.get(key);
    if (!division) {
      division = { key, name, members: [], normalMinutes: 0, overtimeMinutes: 0, pendingMinutes: 0, fulfilledMembers: 0 };
      divisions.set(key, division);
    }
    let member = division.members.find(item => item.employeeId === employeeId);
    if (!member) {
      member = { employeeId, employeeName, normalMinutes: 0, overtimeMinutes: 0, pendingMinutes: 0,
        requiredMinutes, overlap: false, invalidTime: false, plans: [] };
      division.members.push(member);
    }
    return member;
  }
  for (const employee of employees) {
    memberFor(employee.divisionId, employee.divisionName ?? "Tanpa divisi", employee.value, jobPlanEmployeeName(employee.label, employee.value));
  }
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.taskDate !== date || !row.employeeId || row.approvalState === "CANCELLED" || row.approvalState === "REJECTED" || row.executionStatus === "cancel") continue;
    const id = row.planId ?? row.clientId;
    if (seen.has(id)) continue;
    seen.add(id);
    const member = memberFor(row.divisionId, row.divisionName, row.employeeId, row.employeeName);
    if (!member) continue;
    const duration = parseSmsDurationMinutes(row.durationText, "Jam Plan").value;
    const start = parseClockMinutes(row.startTime), finish = parseClockMinutes(row.finishTime);
    if (row.approvalState === "APPROVED") {
      if (duration == null || duration <= 0 || start == null || finish == null || finish <= start) member.invalidTime = true;
      if (row.workMode === "overtime") member.overtimeMinutes += duration ?? 0;
      else member.normalMinutes += duration ?? 0;
      if (row.workMode === "normal" && start != null && finish != null) {
        for (const other of member.plans.filter(plan => plan.approvalState === "APPROVED" && plan.workMode === "normal")) {
          const otherStart = parseClockMinutes(other.startTime), otherFinish = parseClockMinutes(other.finishTime);
          if (otherStart == null || otherFinish == null) continue;
          const overlapStart = Math.max(start, otherStart), overlapFinish = Math.min(finish, otherFinish);
          if (overlapFinish > overlapStart && overlapFinish - overlapStart > jobPlanBreakMinutesForWindow(date, minutesToTime(overlapStart), minutesToTime(overlapFinish))) member.overlap = true;
        }
      }
    } else member.pendingMinutes += duration ?? 0;
    member.plans.push(row);
  }
  for (const division of divisions.values()) {
    division.members.sort((left, right) => left.employeeName.localeCompare(right.employeeName, "id"));
    for (const member of division.members) {
      member.plans.sort(compareJobPlanRows);
      division.normalMinutes += member.normalMinutes;
      division.overtimeMinutes += member.overtimeMinutes;
      division.pendingMinutes += member.pendingMinutes;
      if (jobPlanHoursStatus(member) === "Terpenuhi") division.fulfilledMembers++;
    }
  }
  return [...divisions.values()].filter(division => division.members.some(member => member.plans.length > 0)).sort((left, right) => left.name.localeCompare(right.name, "id"));
}
