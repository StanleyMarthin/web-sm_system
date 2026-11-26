import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import { ZodError } from "zod";
import { deleteWorkHoursControlSchema, saveWorkHoursControlSchema, workHoursEnvelopeSchema, workHoursWeekDates, type SaveWorkHoursControl } from "@smsystem/contracts/monitoring";
import { fetchJobPlanRuntimeList } from "@/shared/api/job-plan/job-plan-runtime";

export const workHoursChangedEvent = "sms-work-hours-changed";

export function notifyWorkHoursChanged() {
  window.dispatchEvent(new Event(workHoursChangedEvent));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(workHoursChangedEvent);
    channel.postMessage("refresh");
    channel.close();
  }
}

async function checkResponse(response: Response) {
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success !== true) throw new Error(typeof payload?.message === "string" ? payload.message : "Jam kerja belum bisa dimuat. Coba lagi.");
  return payload;
}

export async function fetchWorkHoursMetadata(date: string) {
  const response = await fetch(`/api/monitoring/work-hours?${new URLSearchParams({ date })}`, { credentials: "include", cache: "no-store" });
  const payload = workHoursEnvelopeSchema.safeParse(await checkResponse(response));
  if (!payload.success) throw new Error("Format data jam karyawan belum sesuai. Coba muat ulang.");
  return payload.data.data;
}

export async function fetchWorkHoursPlans(userId: string, date: string) {
  const plans: JobPlanRuntimeReadItem[] = [];
  const seen = new Set<string>();
  for (const workDate of workHoursWeekDates(date)) {
    for (let page = 1; ; page++) {
      const result = await fetchJobPlanRuntimeList({ userId, view: "execution", date: workDate, workMode: "all", page, limit: 200 }).catch((error: unknown) => {
        if (error instanceof ZodError) throw new Error("Format data aktual belum sesuai. Coba muat ulang.");
        throw error;
      });
      if (!result.success) throw new Error(result.message);
      const items = result.result.items;
      for (const item of items) {
        if (item.task_date !== workDate || seen.has(item.plan_id)) throw new Error("Daftar jam kerja berubah. Muat ulang agar semua data terbaca.");
        seen.add(item.plan_id);
        plans.push(item);
      }
      if (items.length < 200) break;
    }
  }
  return plans;
}

export async function saveWorkHoursControl(input: SaveWorkHoursControl) {
  const body = saveWorkHoursControlSchema.parse(input);
  const response = await fetch("/api/monitoring/work-hours/control", { method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await checkResponse(response);
}

export async function deleteWorkHoursControl(id: string, expectedVersion: number) {
  const body = deleteWorkHoursControlSchema.parse({ expectedVersion });
  const response = await fetch(`/api/monitoring/work-hours/control/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await checkResponse(response);
}
