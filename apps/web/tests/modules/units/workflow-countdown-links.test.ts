import { expect, test } from "bun:test";
import { createWorkflowJobForm, submitWorkflowJobCreate, submitWorkflowJobUpdate } from "@/modules/workflow-job/workflow-job-create";

test("Countdown creation and editing omit unused links and pass shared request validation", async () => {
  const original = globalThis.fetch;
  const requests: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ success: false, message: "Fixture: no write" }, { status: 409 });
  }) as typeof fetch;
  const context = { carId: "CAR", panelId: 7, panelName: "PART", sectionName: "DEPAN", divisionId: "12" };
  const references = { divisions: [{ value: "12", label: "INTERIOR" }], sections: [{ value: "DEPAN", label: "DEPAN" }], jobTypes: [{ value: "JOB", label: "PERBAIKAN" }] };
  const form = { ...createWorkflowJobForm(context), jobTypeId: "JOB" };
  try {
    expect((await submitWorkflowJobCreate({ context, references, form })).success).toBe(false);
    expect((await submitWorkflowJobUpdate({ id: "CORE", context, references, form })).success).toBe(false);
    expect(requests.length).toBe(2);
    for (const request of requests) {
      expect(request).toMatchObject({ carId: "CAR", panelId: 7, sectionName: "DEPAN" });
      expect(Object.hasOwn(request, "prerequisiteCoreId")).toBe(false);
      expect(Object.hasOwn(request, "refWoId")).toBe(false);
    }
  } finally { globalThis.fetch = original; }
});


test("Countdown fields remain separate on create/update and section follows the selected master", async () => {
  const original = globalThis.fetch;
  const writes: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_url, init) => {
    writes.push(JSON.parse(String(init?.body)));
    return Response.json({ success: false, message: "Offline fixture" }, { status: 409 });
  }) as typeof fetch;
  const context = { carId: "CAR", panelId: 7, panelName: "PART", divisionId: "12", sectionName: "PANEL SECTION" };
  const references = { divisions: [{ value: "12", label: "INTERIOR" }], sections: [], jobTypes: [{ value: "JOB", label: "SANDING" }] };
  const form = { ...createWorkflowJobForm(context), jobTypeId: "JOB", sectionName: "stale free text", workDescription: "Ratakan tepi", keterangan: "Anggota mencatat bahan", notes: "legacy duplicate", workSteps: [{ instruction: "Periksa tepi" }, { instruction: "Ratakan" }] };
  try {
    await submitWorkflowJobCreate({ context, references, form });
    await submitWorkflowJobUpdate({ id: "CD", context, references, form });
    expect(writes).toHaveLength(2);
    for (const write of writes) {
      expect(write).toMatchObject({ sectionName: "PANEL SECTION", workDescription: "Ratakan tepi", keterangan: "Anggota mencatat bahan", workSteps: form.workSteps });
      expect(Object.hasOwn(write, "note")).toBe(false);
    }
    await submitWorkflowJobCreate({ context, references, form: { ...form, workDescription: "", keterangan: "", workSteps: [] } });
    expect(writes[2]).toMatchObject({ workDescription: null, keterangan: null, workSteps: [] });
  } finally { globalThis.fetch = original; }
});
