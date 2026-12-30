import { expect, test } from "bun:test";
import { permissionCodes } from "@smsystem/permissions";
import { unitSurfacePermissions } from "@/modules/units/unit-access";
import { createWorkflowJobForm } from "@/modules/workflow-job/workflow-job-create";
import { buildUnitPanelCreateInput } from "@/modules/units/components/master-panel-create-form";
import { joinPartSurveyNotes, splitPartSurveyNotes } from "@/modules/units/components/part-survey-notes";
import { PartSurveyTable } from "@/modules/units/components/part-survey-table";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("survey displays findings and repair steps in separate table cells", () => {
  const panel = { id: 7, carId: "CAR", name: "DOORTRIM", notes: joinPartSurveyNotes("Cover sobek.", "Ganti kain blacu.") } as UnitPanelRecord;
  const html = renderToStaticMarkup(createElement(PartSurveyTable, { panel, canEdit: true, onSaved() {} }));
  expect(html).toContain('scope="col"');
  expect(html).toContain(">Temuan awal</th>");
  expect(html).toContain(">Langkah perbaikan</th>");
  expect(html).toContain('Cover sobek.</td>');
  expect(html).toContain('Ganti kain blacu.</td>');
  expect(html).not.toContain("Langkah perbaikan:");
  expect(html).not.toContain("Buat Countdown");
});

test("Countdown finding seed excludes repair steps and remains editable", () => {
  const notes = joinPartSurveyNotes("Cover sobek.", "Ganti kain blacu.");
  const form = createWorkflowJobForm({ carId: "CAR", panelName: "PART", initialFindings: splitPartSurveyNotes(notes).finding });
  expect(form.temuanAwal).toBe("Cover sobek.");
  form.temuanAwal = "Temuan dikoreksi";
  expect(splitPartSurveyNotes(notes).repair).toBe("Ganti kain blacu.");
});

test("finding and optional repair steps roundtrip through existing notes without losing legacy text", () => {
  for (const finding of ["Retak pada cover.\nPeriksa dengan KD.", "", "Temuan: retak."]) {
    for (const repair of ["", "Repair cover.\nFitting ulang."]) {
      expect(splitPartSurveyNotes(joinPartSurveyNotes(finding, repair))).toEqual({ finding, repair });
    }
  }
  expect(splitPartSurveyNotes(null)).toEqual({ finding: "", repair: "" });
  expect(splitPartSurveyNotes("Temuan lama\r\nLANGKAH PERBAIKAN: Repair lama")).toEqual({ finding: "Temuan lama", repair: "Repair lama" });
});

test("pendataan permission stays separate from creating Countdown and editing the part structure", () => {
  const permissions = unitSurfacePermissions([permissionCodes.viewUnits, permissionCodes.unitDetailView, permissionCodes.unitCatalogSurvey]);
  expect(permissions).toMatchObject({ canSurveyPanels: true, canManagePanels: false, canCreateCountdown: false });
  expect(unitSurfacePermissions([permissionCodes.unitCatalogSurvey])).toMatchObject({
    canSurveyPanels: true, canCreatePanels: true, canManagePanels: false,
    canCreateCountdown: false, canCreateWo: false, canCreatePr: false, canCreateVendor: false,
  });
  expect(unitSurfacePermissions(["TASK_EXECUTE"]).canSurveyPanels).toBe(false);
  expect(unitSurfacePermissions([permissionCodes.viewUnits, permissionCodes.unitDetailView, permissionCodes.countdownCreate]).canSurveyPanels).toBe(false);
});

test("new child parts preserve findings even without a Catalog or jobdesc", () => {
  const input = buildUnitPanelCreateInput({ parentId: null, category: "INTERIOR", section: "PINTU", name: "DOORTRIM", partNumber: "123", qty: "1", initialCondition: "BEKAS", currentStatus: "UNKNOWN", notes: "Temuan: gelombang.\nLangkah perbaikan: bahas KD." }, null);
  expect(input.notes).toBe("Temuan: gelombang.\nLangkah perbaikan: bahas KD.");
  expect(input.partNumber).toBe("123");
});

test("part findings prefill editable Countdown state without changing the saved findings", () => {
  const context = { carId: "CAR", panelId: 7, panelName: "PART", initialFindings: "Gelombang; bahas KD" };
  const form = createWorkflowJobForm(context);
  expect(form.temuanAwal).toBe(context.initialFindings);
  form.temuanAwal = "Temuan dikoreksi";
  expect(context.initialFindings).toBe("Gelombang; bahas KD");
  expect(createWorkflowJobForm({ carId: "CAR", panelName: "PART" }).temuanAwal).toBe("");
});
