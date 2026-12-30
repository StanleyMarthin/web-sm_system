import { expect, test } from "bun:test";
import { createWorkflowJobForm } from "@/modules/workflow-job/workflow-job-create";
import { createJobPlanRuntimeDraft, buildCreateJobPlanRuntimePayload } from "@/modules/job-plan/job-plan-planner";

test("part survey remains a form prefill until a Countdown is explicitly saved", () => {
  const context = { carId: "CAR", panelId: 12, panelName: "DOORTRIM LH", initialFindings: "Hardboard bergelombang", workDescription: "Ratakan hardboard" };
  const form = createWorkflowJobForm(context);
  expect(form.temuanAwal).toBe("Hardboard bergelombang");
  expect(form.workDescription).toBe("Ratakan hardboard");
  expect(form.keterangan).toBe("");
  expect(form.notes).toBe("");
  expect(context.workDescription).toBe("Ratakan hardboard");
});

test("Plan instructions use part, master job and work description while reasons stay separate", () => {
  const draft = createJobPlanRuntimeDraft({ value: "CD", label: "Sanding", carId: "CAR", unitName: "Unit", divisionId: 12, divisionName: "INTERIOR", panelName: "DOORTRIM LH", jobName: "Sanding", workDescription: "Tepi kiri", remainingHours: 3 });
  expect(draft.jobDescription).toBe("DOORTRIM LH · Sanding · Tepi kiri");
  const edited = { ...draft, taskDate: "2026-12-30", employeeId: "EMP", jobDescription: "Instruksi bebas KD", note: "Bahan baru tersedia" };
  const payload = buildCreateJobPlanRuntimePayload(edited, "KD", "fixture-plan-instruction");
  expect(payload.jobDescription).toBe("Instruksi bebas KD");
  expect(payload.note).toBe("Bahan baru tersedia");
});
