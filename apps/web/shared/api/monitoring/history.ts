import { monitoringHistoryEnvelopeSchema } from "@smsystem/contracts/monitoring";

export async function fetchMonitoringHistory(planId: string) {
  const response = await fetch(`/api/monitoring/history?${new URLSearchParams({ planId })}`, { credentials: "include", cache: "no-store" });
  const raw = await response.json().catch(() => null);
  if (!response.ok || raw?.success !== true) throw new Error(typeof raw?.message === "string" ? raw.message : "Riwayat monitoring belum bisa dimuat. Coba lagi.");
  const payload = monitoringHistoryEnvelopeSchema.safeParse(raw);
  if (!payload.success) throw new Error("Format hasil monitoring belum sesuai. Coba muat ulang.");
  return payload.data.data.entries;
}
