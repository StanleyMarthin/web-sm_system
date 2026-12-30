import { expect, test } from "bun:test";
import { createWorkflowJobForm, submitWorkflowJobCreate } from "@/modules/workflow-job/workflow-job-create";

test("one and multiple jobs use one request, each keeps its own duration and editable finding", async () => {
  const original = globalThis.fetch, writes: Array<{ url: string; body: any }> = [];
  const context = { carId: "CAR", panelId: 12, panelName: "PART", sectionName: "DEPAN", divisionId: "12", initialFindings: "Catatan asal" };
  const references = { divisions: [{ value: "12", label: "INTERIOR" }], sections: [], jobTypes: [{ value: "1", label: "SANDING", divisionId: 12 }, { value: "2", label: "PEMASANGAN", divisionId: 12 }] };
  const form = { ...createWorkflowJobForm(context), operationKey: "same-retry-key", temuanAwal: "Temuan form diubah", workDescription: "Deskripsi khusus", keterangan: "Catatan anggota", workSteps: [{ instruction: "Periksa" }, { instruction: "Kerjakan" }], countdownItems: [{ jobTypeId: "1", targetHours: "03:00" }, { jobTypeId: "2", targetHours: "08:00" }] };
  globalThis.fetch = (async (url, init) => { writes.push({ url: String(url), body: JSON.parse(String(init?.body)) }); return Response.json({ success: true, message: "ok", data: { countdownIds: ["CD-1", "CD-2"] } }); }) as typeof fetch;
  try {
    expect((await submitWorkflowJobCreate({ form, context, references })).success).toBe(true);
    expect(writes[0].body.items.every((item: any) => item.workDescription === "Deskripsi khusus" && item.keterangan === "Catatan anggota" && item.workSteps.length === 2 && !Object.hasOwn(item, "note"))).toBe(true);
    expect(writes.length).toBe(1); expect(writes[0].url).toEndWith("/api/countdown/batch");
    expect(writes[0].body.items.map((item: any) => item.targetHoursInitial)).toEqual([3, 8]);
    expect(writes[0].body.items.every((item: any) => item.temuanAwal === "Temuan form diubah" && item.panelId === 12)).toBe(true);
    await submitWorkflowJobCreate({ form: { ...form, countdownItems: [form.countdownItems[0]] }, context, references });
    expect(writes[1].body.items.length).toBe(1);
    for (const countdownItems of [[{ jobTypeId: "1", targetHours: "03:90" }], [{ jobTypeId: "1", targetHours: "00:00" }], [form.countdownItems[0], form.countdownItems[0]]]) expect((await submitWorkflowJobCreate({ form: { ...form, countdownItems }, context, references })).success).toBe(false);
    expect(writes.length).toBe(2); expect(context.initialFindings).toBe("Catatan asal");
  } finally { globalThis.fetch = original; }
});
