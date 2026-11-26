import { z } from "zod";
import { jobPlanRecapEnvelopeSchema, jobPlanRecapRequestSchema } from "@smsystem/contracts/job-plan-runtime";

const receiptSchema = z.object({
  success: z.literal(true),
  data: z.object({ ledgerId: z.string().min(1), alreadySubmitted: z.boolean() }),
});

export async function submitActualRecap(input: {
  planId: string;
  actualId?: string | null;
  prepare?: { userId: string; commandId: string; expectedVersion: number };
}) {
  async function post(path: string, body?: object) {
    const response = await fetch(path, {
      method: "POST", credentials: "include",
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.success !== true) throw new Error(typeof payload?.message === "string" ? payload.message : "Rekap belum terkonfirmasi. Coba lagi.");
    return payload;
  }

  let actualId = input.actualId;
  if (input.prepare) {
    const payload = jobPlanRecapEnvelopeSchema.safeParse(await post(
      `/api/job-plan-runtime/${encodeURIComponent(input.planId)}/recap`,
      jobPlanRecapRequestSchema.parse(input.prepare),
    ));
    if (!payload.success) throw new Error("Format aktual belum sesuai. Muat ulang sebelum memasukkan rekap.");
    actualId = payload.data.data.actualId;
  }
  if (!actualId) throw new Error("Aktual belum tersedia untuk direkap.");
  const receipt = receiptSchema.safeParse(await post(`/api/monitoring/actual/${encodeURIComponent(actualId)}/ledger`));
  if (!receipt.success) throw new Error("Hasil rekap belum terkonfirmasi. Muat ulang sebelum mencoba lagi.");
  return receipt.data.data;
}
