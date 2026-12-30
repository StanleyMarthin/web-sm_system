"use client";

import { useEffect, useMemo } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ActionButton, CompactInput, CompactSelect, CompactTextarea, FieldLabel } from "@/shared/ui/compact";
import { Save, X } from "lucide-react";
import { formatCountdownStatus } from "../../countdown-copy";

const countdownFormSchema = z.object({
  countdownId: z.string().optional(),
  carId: z.string().min(1, "Unit wajib diisi"),
  divisionId: z.string().min(1, "Divisi wajib diisi"),
  panelId: z.string().optional(),
  taskCategory: z.string().min(1, "Kategori wajib diisi"),
  sectionName: z.string(),
  workDescription: z.string().max(4000).optional(),
  workSteps: z.array(z.object({ instruction: z.string().trim().min(1, "Isi langkah pengerjaan").max(2000) })).max(100).optional(),
  jobTypeId: z.string().optional(),
  targetHoursInitial: z.string().regex(/^\d+:[0-5]\d$/, "Format jam harus HHH:MM (contoh: 120:30)"),
  startDate: z.string().optional(),
  deadlineDate: z.string().min(1, "Deadline wajib diisi"),
  prerequisiteCoreId: z.string().optional(),
  refWoId: z.string().optional(),
  temuanAwal: z.string().optional(),
  keterangan: z.string().optional(),
  status: z.string().min(1, "Status wajib diisi"),
});

export type CountdownFormValues = z.infer<typeof countdownFormSchema>;

interface ReferenceOption {
  label: string;
  value: string;
  description?: string | null;
  code?: string | null;
  carId?: string | null;
  section?: string | null;
  category?: string | null;
  parentId?: number | null;
  parentName?: string | null;
  parentCode?: string | null;
  divisionId?: number | null;
  divisionName?: string | null;
  divisionParentId?: number | null;
  divisionParentName?: string | null;
  divisionParentCode?: string | null;
}

interface CountdownReferences {
  divisions: ReferenceOption[];
  units: ReferenceOption[];
  panels: ReferenceOption[];
  sections?: ReferenceOption[];
  jobTypes: ReferenceOption[];
  taskCategories?: ReferenceOption[];
}

interface CountdownBoardFormProps {
  initialValues: CountdownFormValues | null;
  editorMode: "create" | "edit";
  references: CountdownReferences;
  isSaving: boolean;
  onCancel: () => void;
  onSubmit: (data: CountdownFormValues) => void;
}

export const emptyCountdownFormValues: CountdownFormValues = {
  countdownId: "",
  carId: "",
  divisionId: "",
  panelId: "",
  taskCategory: "ADDITIONAL",
  sectionName: "",
  workDescription: "",
  jobTypeId: "",
  targetHoursInitial: "",
  startDate: "",
  deadlineDate: "",
  prerequisiteCoreId: "",
  refWoId: "",
  temuanAwal: "",
  keterangan: "",
  status: "PLAN",
};

export function CountdownBoardForm({ initialValues, editorMode, references, isSaving, onCancel, onSubmit }: CountdownBoardFormProps) {
  const { register, control, handleSubmit, setValue, reset } = useForm<CountdownFormValues>({
    resolver: zodResolver(countdownFormSchema),
    defaultValues: initialValues || emptyCountdownFormValues,
    mode: "onChange",
  });
  const { fields: steps, append: appendStep, remove: removeStep } = useFieldArray({ control, name: "workSteps" });
  const [
    selectedDivisionId = "",
    selectedCarId = "",
    selectedPanelId = "",
    selectedJobTypeId = "",
    selectedTaskCategory = "",
    selectedStatus = "",
  ] = useWatch({
    control,
    name: ["divisionId", "carId", "panelId", "jobTypeId", "taskCategory", "status"],
  });
  const selectedDivision = references.divisions.find((division) => division.value === selectedDivisionId);
  const selectedParentId = selectedDivision?.parentId ?? null;
  const visibleJobTypes = useMemo(() => references.jobTypes.filter((jobType) => {
    if (!selectedDivisionId) return true;
    if (jobType.divisionId === null || jobType.divisionId === undefined) return true;
    if (String(jobType.divisionId) === selectedDivisionId) return true;
    return jobType.divisionId === selectedParentId;
  }), [references.jobTypes, selectedDivisionId, selectedParentId]);
  const visiblePanels = useMemo(() => references.panels.filter((panel) => {
    const matchesUnit = !selectedCarId || !panel.carId || panel.carId === selectedCarId;
    return matchesUnit;
  }), [references.panels, selectedCarId]);

  useEffect(() => {
    if (selectedPanelId && !visiblePanels.some((panel) => panel.value === selectedPanelId)) {
      setValue("panelId", "");
    }
  }, [selectedPanelId, setValue, visiblePanels]);

  useEffect(() => {
    if (selectedJobTypeId && !visibleJobTypes.some((jobType) => jobType.value === selectedJobTypeId)) {
      setValue("jobTypeId", "");
    }
  }, [selectedJobTypeId, setValue, visibleJobTypes]);

  useEffect(() => {
    reset(initialValues || emptyCountdownFormValues);
  }, [initialValues, reset]);

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="border border-border bg-background">
      <div className="space-y-5 p-4 sm:p-5">
      {/* ── Grup 1: Identitas Unit ── */}
      <div>
        <p className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-foreground/25">Identitas Unit</p>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <div>
            <FieldLabel required>Unit</FieldLabel>
            <CompactSelect {...register("carId")} value={selectedCarId}>
              <option value="">Pilih unit</option>
              {references.units.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
            </CompactSelect>
          </div>
          <div>
            <FieldLabel required>Tipe</FieldLabel>
            <CompactSelect {...register("taskCategory")} value={selectedTaskCategory}>
              <option value="MAIN">Utama</option>
              <option value="ADDITIONAL">Tambahan</option>
            </CompactSelect>
          </div>
          <div>
            <FieldLabel required>Divisi</FieldLabel>
            <CompactSelect {...register("divisionId")} value={selectedDivisionId}>
              <option value="">Pilih divisi</option>
              {references.divisions.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </CompactSelect>
          </div>
          <div>
            <FieldLabel>Bagian</FieldLabel>
            <p className="min-h-8 break-words py-1 text-sm">{references.panels.find(panel => panel.value === selectedPanelId)?.section || "-"}</p>
          </div>
          <div>
            <FieldLabel>Panel / part</FieldLabel>
            <CompactSelect {...register("panelId")} value={selectedPanelId}>
              <option value="">Pilih panel</option>
              {visiblePanels.map((panel) => <option key={panel.value} value={panel.value}>{panel.label}</option>)}
            </CompactSelect>
          </div>
        </div>
      </div>

      {/* ── Grup 2: Detail Pekerjaan ── */}
      <div>
        <p className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-foreground/25">Detail Pekerjaan</p>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <div>
            <FieldLabel required>Status</FieldLabel>
            {editorMode === "create" ? (
              <div className="flex h-[30px] items-center rounded-lg border border-success/20 bg-success/[0.06] px-2.5">
                <span className="text-[11px] font-semibold tracking-wider text-muted-foreground">{formatCountdownStatus("PLAN")}</span>
                <input type="hidden" {...register("status")} value="PLAN" />
              </div>
            ) : (
              <CompactSelect {...register("status")} value={selectedStatus}>
                <option value="PLAN">{formatCountdownStatus("PLAN")}</option>
                <option value="PROSES">{formatCountdownStatus("PROSES")}</option>
                <option value="QC_READY">{formatCountdownStatus("QC_READY")}</option>
                <option value="DONE">{formatCountdownStatus("DONE")}</option>
              </CompactSelect>
            )}
          </div>
          <div>
            <FieldLabel required>Jobdesc</FieldLabel>
            <CompactSelect {...register("jobTypeId")} value={selectedJobTypeId}>
              <option value="">Pilih jobdesc</option>
              {visibleJobTypes.map((jobType) => (
                <option key={jobType.value} value={jobType.value}>{jobType.label}</option>
              ))}
            </CompactSelect>
          </div>
          <div>
            <FieldLabel>Temuan Awal</FieldLabel>
            <CompactTextarea rows={2} {...register("temuanAwal")} />
          </div>
          <div>
            <FieldLabel>Keterangan pekerjaan</FieldLabel>
            <CompactTextarea aria-label="Keterangan pekerjaan" rows={3} maxLength={4000} {...register("workDescription")} />
          </div>
        </div>
      </div>

      {references.jobTypes.find(job => job.value === selectedJobTypeId)?.description ? <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">Referensi jenis pekerjaan: {references.jobTypes.find(job => job.value === selectedJobTypeId)?.description}</p> : null}
      <section aria-label="Langkah pengerjaan" className="space-y-3">
        <FieldLabel>Langkah pengerjaan</FieldLabel>
        {steps.map((step, index) => <div key={step.id} className="flex items-start gap-2">
          <span className="py-2 text-sm">{index + 1}.</span>
          <CompactTextarea rows={2} required maxLength={2000} aria-label={`Langkah pengerjaan ${index + 1}`} {...register(`workSteps.${index}.instruction`)} />
          <ActionButton type="button" disabled={isSaving} onClick={() => removeStep(index)} aria-label={`Hapus langkah ${index + 1}`}><X className="h-4 w-4" /></ActionButton>
        </div>)}
        <ActionButton type="button" disabled={isSaving || steps.length >= 100} onClick={() => appendStep({ instruction: "" })}>+ Tambah langkah</ActionButton>
      </section>

      {/* ── Grup 3: Jadwal & Referensi ── */}
      <div>
        <p className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-foreground/25">Jadwal dan Referensi</p>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <div>
            <FieldLabel required>Target Awal</FieldLabel>
            <CompactInput type="text" placeholder="000:00" readOnly={editorMode === "edit"} {...register("targetHoursInitial")} />
            {editorMode === "edit" ? <p className="text-xs text-muted-foreground">Target awal tetap. Gunakan revisi atau pemangkasan pada detail Countdown.</p> : null}
          </div>
          <div>
            <FieldLabel>Tanggal Mulai</FieldLabel>
            <CompactInput type="date" {...register("startDate")} />
          </div>
          <div>
            <FieldLabel required>Deadline</FieldLabel>
            <CompactInput type="date" {...register("deadlineDate")} />
          </div>
          <div>
            <FieldLabel>Catatan anggota</FieldLabel>
            <CompactTextarea aria-label="Catatan anggota" rows={2} {...register("keterangan")} />
          </div>
        </div>
      </div>

      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border bg-card px-4 py-3 sm:px-5">
        <p className="text-[11px] text-foreground/35">
          {editorMode === "edit" ? "Edit Jobdesc" : "Form baru"}
        </p>
        <div className="flex gap-1.5">
          <ActionButton onClick={onCancel} type="button" disabled={isSaving}><X className="h-3 w-3" />Batal</ActionButton>
          <ActionButton variant="success" type="submit" disabled={isSaving}>
            <Save className="h-3 w-3" />
            {isSaving ? "Menyimpan…" : editorMode === "edit" ? "Perbarui" : "Simpan"}
          </ActionButton>
        </div>
      </div>
    </form>
  );
}
