import {
  jobPlanInstructionHistoryEnvelopeSchema,
  type JobPlanInstructionHistoryItem,
} from "@smsystem/contracts/job-plan-runtime";

export type { JobPlanInstructionHistoryItem } from "@smsystem/contracts/job-plan-runtime";

export async function fetchJobPlanInstructionHistory(input: { userId: string; coreId: string }): Promise<
  { success: true; items: JobPlanInstructionHistoryItem[] } | { success: false; message: string }
> {
  const fallback = "Riwayat instruksi belum bisa dimuat. Coba lagi.";
  try {
    const response = await fetch(`/api/job-plan-runtime/instruction-history?${new URLSearchParams(input)}`, {
      credentials: "include", cache: "no-store",
    });
    const raw = await response.json().catch(() => null);
    if (!response.ok || raw?.success !== true) {
      return { success: false, message: typeof raw?.message === "string" ? raw.message : fallback };
    }
    const parsed = jobPlanInstructionHistoryEnvelopeSchema.safeParse(raw);
    if (!parsed.success) return { success: false, message: fallback };
    return { success: true, items: parsed.data.data.items };
  } catch {
    return { success: false, message: fallback };
  }
}
