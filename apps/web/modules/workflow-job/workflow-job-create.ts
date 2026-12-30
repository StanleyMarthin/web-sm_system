"use client";

import type { CreatePrInput } from "@smsystem/contracts/pr";
import type { CountdownBatchCreateRequest } from "@smsystem/contracts/countdown";

import {
  createCountdownRecord,
  createCountdownBatch,
  updateCountdownRecord,
} from "@/shared/api/countdown/countdown";
import { createPr, updatePr } from "@/shared/api/pr/pr";
import { createVendor, updateVendor } from "@/shared/api/vendor/vendor";
import { createWo, updateWo } from "@/shared/api/wo/wo";
import { parseHHMMToDecimal } from "@/shared/format/time";

export type WorkflowCreateType = "COUNTDOWN" | "WO" | "PR" | "WOV";

export interface WorkflowJobReferenceOption {
  value: string;
  label: string;
  parentId?: number | null;
  parentName?: string | null;
  parentCode?: string | null;
  description?: string | null;
  divisionId?: number | null;
}

export interface WorkflowJobCreateReferences {
  divisions: WorkflowJobReferenceOption[];
  sections: WorkflowJobReferenceOption[];
  jobTypes: WorkflowJobReferenceOption[];
}

export interface WorkflowJobCreateContext {
  carId: string;
  panelId?: number | null;
  panelName: string;
  sectionName?: string | null;
  panelCategory?: string | null;
  divisionId?: string | null;
  divisionName?: string | null;
  initialFindings?: string | null;
  workDescription?: string | null;
  findingId?: string | null;
}

export interface WorkflowJobCreateFormState {
  countdownItems?: Array<{ jobTypeId: string; targetHours: string }>;
  operationKey?: string;
  expectedDocumentVersion?: number;
  prItems?: CreatePrInput["items"];
  type: WorkflowCreateType;
  divisionId: string;
  sectionName: string;
  jobTypeId: string;
  title: string;
  targetHours: string;
  startDate: string;
  targetDate: string;
  qty: string;
  uom: string;
  vendorName: string;
  notes: string;
  temuanAwal: string;
  keterangan: string;
  workDescription?: string;
  workSteps?: Array<{ instruction: string }>;
  estimatedHours: string;
  estimatedPrice: string;
  prIntent?:"PURCHASE"|"HUNTING"|"PRICE_CHECK";
  estimatedCost: string;
  goodsConditionOut: string;
  photoUrl: string;
  isPriority: boolean;
  priority: "NORMAL" | "URGENT";
  taskCategory: "MAIN" | "ADDITIONAL";
}

export interface CreatedWorkflowJob {
  type: WorkflowCreateType;
  title: string;
  meta: string;
  idSuffix: string;
}

export function todayDate() {
  return new Date().toISOString().slice(0, 10);
}

export function createWorkflowJobForm(
  context: WorkflowJobCreateContext,
  defaultType: WorkflowCreateType = "COUNTDOWN",
): WorkflowJobCreateFormState {
  return {
    type: defaultType,
    divisionId: context.divisionId ?? "",
    sectionName:
      context.sectionName ?? "",
    jobTypeId: "",
    title: context.panelName,
    targetHours: "01:00",
    startDate: todayDate(),
    targetDate: todayDate(),
    qty: "1",
    uom: "pcs",
    vendorName: "",
    notes: "",
    temuanAwal: context.initialFindings ?? "",
    keterangan: "",
    workDescription: context.workDescription ?? "",
    estimatedHours: "",
    estimatedPrice: "",
    prIntent: "PURCHASE",
    estimatedCost: "",
    goodsConditionOut: "",
    photoUrl: "",
    isPriority: false,
    priority: "NORMAL",
    taskCategory: "ADDITIONAL",
  };
}

export function visibleWorkflowJobTypes(
  references: WorkflowJobCreateReferences,
  selectedDivisionId: string,
) {
  if (!selectedDivisionId) return references.jobTypes;
  const selectedDivisionOption = references.divisions.find(
    (division) => division.value === selectedDivisionId,
  );
  const selectedParentId = selectedDivisionOption?.parentId ?? null;
  return references.jobTypes.filter((jobType) => {
    if (jobType.divisionId === null || jobType.divisionId === undefined)
      return true;
    if (String(jobType.divisionId) === selectedDivisionId) return true;
    return jobType.divisionId === selectedParentId;
  });
}

export async function submitWorkflowJobCreate(input: {
  form: WorkflowJobCreateFormState;
  context: WorkflowJobCreateContext;
  references: WorkflowJobCreateReferences;
}): Promise<
  | { success: true; created: CreatedWorkflowJob }
  | { success: false; message: string }
> {
  const { form, context, references } = input;
  const divisionValue = form.divisionId || context.divisionId || "";
  const division = references.divisions.find(
    (item) => item.value === divisionValue,
  );
  const divisionId = Number(divisionValue);
  const divisionName = division?.label ?? context.divisionName ?? "";
  const title = form.title.trim() || context.panelName;
  const targetDate = form.targetDate || todayDate();
  const qty = Number(form.qty || 1);
  const normalizedQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
  const meta = `${context.panelName} - ${divisionName || "Divisi mengikuti request"}`;

  if (!title.trim())
    return { success: false, message: "Nama pekerjaan wajib diisi." };
  if (!Number.isFinite(divisionId) && form.type !== "WOV") {
    return { success: false, message: "Divisi wajib dipilih." };
  }

  if (form.type === "COUNTDOWN") {
    if (form.countdownItems) {
      if (!divisionValue || !Number.isInteger(divisionId) || divisionId <= 0) return { success: false, message: "Divisi wajib dipilih." };
      if (!form.operationKey || !form.countdownItems.length || form.countdownItems.length > 25) return { success: false, message: "Isi 1 sampai 25 pekerjaan." };
      const selected = new Set<string>();
      const items: CountdownBatchCreateRequest["items"] = [];
      for (const [index, row] of form.countdownItems.entries()) {
        const job = visibleWorkflowJobTypes(references, divisionValue).find(item => item.value === row.jobTypeId);
        if (!job) return { success: false, message: `Pilih jobdesc pada pekerjaan ${index + 1}.` };
        if (selected.has(job.value)) return { success: false, message: "Jobdesc yang sama cukup diisi sekali." };
        if (!/^\d{1,5}:[0-5]\d$/u.test(row.targetHours.trim())) return { success: false, message: `Target pekerjaan ${index + 1} harus jam:menit, misalnya 03:00.` };
        const hours = parseHHMMToDecimal(row.targetHours, true);
        if (!Number.isFinite(hours) || hours <= 0) return { success: false, message: `Target pekerjaan ${index + 1} harus lebih dari nol.` };
        selected.add(job.value);
        items.push({ carId: context.carId, divisionId, panelId: context.panelId ?? null, findingId: context.findingId ?? null,
          taskCategory: form.taskCategory, sectionName: context.sectionName?.trim() || undefined, jobTypeId: job.value,
          targetHoursInitial: hours, startDate: form.startDate || null, deadlineDate: targetDate,
          temuanAwal: form.temuanAwal.trim() || null,
          workDescription: form.workDescription?.trim() || null,
          keterangan: form.keterangan.trim() || null, workSteps: form.workSteps, status: "PLAN" as const });
      }
      const result = await createCountdownBatch({ operationKey: form.operationKey, items });
      if (!result.success) return { success: false, message: result.message };
      return { success: true, created: { type: "COUNTDOWN", title: items.length === 1 ? references.jobTypes.find(job => job.value === items[0].jobTypeId)!.label : `${items.length} pekerjaan`, meta, idSuffix: result.countdownIds[0] } };
    }
    const targetHoursInitial = parseHHMMToDecimal(
      form.targetHours || "0:00",
      true,
    );
    if (!form.jobTypeId.trim())
      return {
        success: false,
        message: "Jobdesc wajib dipilih dari master jobdesc.",
      };
    if (!Number.isFinite(targetHoursInitial) || targetHoursInitial < 0) {
      return { success: false, message: "Target jam wajib format HHH:MM." };
    }

    const result = await createCountdownRecord({
      carId: context.carId,
      divisionId,
      panelId: context.panelId ?? null,
      findingId: context.findingId ?? null,
      taskCategory: form.taskCategory,
      sectionName: context.sectionName?.trim() || undefined,
      jobTypeId: form.jobTypeId.trim(),
      targetHoursInitial,
      startDate: form.startDate || null,
      deadlineDate: targetDate,
      temuanAwal: form.temuanAwal.trim() || null,
      workDescription: form.workDescription?.trim() || null,
          keterangan: form.keterangan.trim() || null, workSteps: form.workSteps,
      status: "PLAN",
    });

    if (!result.success) return { success: false, message: result.message };
    const idSuffix = String(
      result.payload.data.countdown.countdownId ?? Date.now(),
    );
    return {
      success: true,
      created: { type: form.type, title, meta, idSuffix },
    };
  }

  if (form.type === "WO") {
    const result = await createWo({
      operationKey: form.operationKey,
      carId: context.carId,
      toDivisionId: divisionId,
      requestDate: targetDate,
      isPriority: form.isPriority,
      panelName: null,
      jobDetail: null,
      estimatedHours: null,
      notes: null,
      items: [
        {
          jobDetail: title,
          panelName: context.panelName,
          sectionName: context.sectionName ?? context.panelName,
          panelCategory: context.panelCategory ?? null,
          addPanelToMaster: false,
          estimatedHours: form.estimatedHours
            ? Number(form.estimatedHours)
            : null,
          notes: form.notes.trim() || null,
          issueNote: form.temuanAwal.trim() || null,
          mediaUrl: form.photoUrl.trim() || null,
          mediaType: form.photoUrl.trim()
            ? form.photoUrl.trim().toLowerCase().endsWith(".mp4")
              ? "video"
              : "image"
            : null,
        },
      ],
    });

    if (!result.success) return { success: false, message: result.message };
    return {
      success: true,
      created: {
        type: form.type,
        title,
        meta,
        idSuffix: String(result.result.woId),
      },
    };
  }

  if (form.type === "PR") {
    const result = await createPr({
      operationKey: form.operationKey,
      businessEventKey: form.operationKey,
      carId: context.carId,
      panelId: context.panelId ?? null,
      divisionName: divisionName || null,
      targetDivisionId: divisionId > 0 ? divisionId : undefined,
      targetDate: targetDate || null,
      priority: form.priority || "NORMAL",
      notes: form.notes.trim() || null,
      items: [
        {
          itemName: context.panelName,
          description: title,
          originType: "LOKAL",
          intent:form.prIntent??"PURCHASE",
          qty: normalizedQty,
          uom: form.uom.trim() || "pcs",
          estimatedPrice: form.estimatedPrice
            ? Number(form.estimatedPrice)
            : null,
          photoUrl: form.photoUrl.trim() || null,
        },
      ],
    });

    if (!result.success) return { success: false, message: result.message };
    return {
      success: true,
      created: {
        type: form.type,
        title,
        meta,
        idSuffix: String(result.result.prId),
      },
    };
  }

  const result = await createVendor({
    operationKey: form.operationKey,
    businessEventKey: form.operationKey,
    carId: context.carId,
    masterPanelId: context.panelId ?? null,
    targetDivisionId: divisionId > 0 ? divisionId : undefined,
    coreId: null,
    prId: null,
    vendorId: null,
    vendorName: form.vendorName.trim() || null,
    picVendor: null,
    itemName: null,
    quantity: null,
    uom: null,
    goodsConditionOut: null,
    targetDateReturn: targetDate || null,
    estimatedCost: null,
    remarks: form.notes.trim() || null,
    items: [
      {
        itemName: title || context.panelName,
        quantity: normalizedQty,
        uom: form.uom.trim() || null,
        goodsConditionOut: form.goodsConditionOut.trim() || null,
        estimatedCost: form.estimatedCost ? Number(form.estimatedCost) : null,
      },
    ],
  });

  if (!result.success) return { success: false, message: result.message };
  return {
    success: true,
    created: {
      type: form.type,
      title,
      meta,
      idSuffix: String(result.result.wovId),
    },
  };
}

export async function submitWorkflowJobUpdate(input: {
  id: string;
  form: WorkflowJobCreateFormState;
  context: WorkflowJobCreateContext;
  references: WorkflowJobCreateReferences;
}): Promise<{ success: true } | { success: false; message: string }> {
  const { id, form, context, references } = input;
  const divisionValue = form.divisionId || context.divisionId || "";
  const division = references.divisions.find(
    (item) => item.value === divisionValue,
  );
  const divisionId = Number(divisionValue);
  const divisionName = division?.label ?? context.divisionName ?? "";
  const title = form.title.trim() || context.panelName;
  const targetDate = form.targetDate || todayDate();
  const qty = Number(form.qty || 1);
  const normalizedQty = Number.isFinite(qty) && qty > 0 ? qty : 1;

  if (!title.trim())
    return { success: false, message: "Nama pekerjaan wajib diisi." };
  if (!Number.isFinite(divisionId) && form.type !== "WOV") {
    return { success: false, message: "Divisi wajib dipilih." };
  }

  if (form.type === "COUNTDOWN") {
    const targetHoursInitial = parseHHMMToDecimal(
      form.targetHours || "0:00",
      true,
    );
    if (!form.jobTypeId.trim())
      return {
        success: false,
        message: "Jobdesc wajib dipilih dari master jobdesc.",
      };
    if (!Number.isFinite(targetHoursInitial) || targetHoursInitial < 0) {
      return { success: false, message: "Target jam wajib format HHH:MM." };
    }
    const result = await updateCountdownRecord(id, {
      carId: context.carId,
      divisionId,
      panelId: context.panelId ?? null,
      findingId: context.findingId ?? null,
      taskCategory: form.taskCategory,
      sectionName: context.sectionName?.trim() || undefined,
      jobTypeId: form.jobTypeId.trim(),
      targetHoursInitial,
      startDate: form.startDate || null,
      deadlineDate: targetDate,
      temuanAwal: form.temuanAwal.trim() || null,
      workDescription: form.workDescription?.trim() || null,
          keterangan: form.keterangan.trim() || null, workSteps: form.workSteps,
      status: "PLAN",
    });
    return result.success
      ? { success: true }
      : { success: false, message: result.message };
  }

  if (form.type === "WO") {
    const result = await updateWo(id, {
      operationKey: form.operationKey,
      expectedDocumentVersion: form.expectedDocumentVersion,
      carId: context.carId,
      toDivisionId: divisionId,
      requestDate: targetDate,
      isPriority: form.isPriority,
      panelName: null,
      jobDetail: null,
      estimatedHours: null,
      notes: null,
      items: [
        {
          jobDetail: title,
          panelName: context.panelName,
          sectionName: context.sectionName ?? context.panelName,
          panelCategory: context.panelCategory ?? null,
          addPanelToMaster: false,
          estimatedHours: form.estimatedHours
            ? Number(form.estimatedHours)
            : null,
          notes: form.notes.trim() || null,
          issueNote: form.temuanAwal.trim() || null,
          mediaUrl: form.photoUrl.trim() || null,
          mediaType: form.photoUrl.trim()
            ? form.photoUrl.trim().toLowerCase().endsWith(".mp4")
              ? "video"
              : "image"
            : null,
        },
      ],
    });
    return result.success
      ? { success: true }
      : { success: false, message: result.message };
  }

  if (form.type === "PR") {
    const result = await updatePr(id, {
      operationKey: form.operationKey,
      businessEventKey: form.operationKey,
      expectedVersion: form.expectedDocumentVersion,
      carId: context.carId,
      panelId: context.panelId ?? null,
      divisionName: divisionName || null,
      targetDivisionId: divisionId > 0 ? divisionId : undefined,
      targetDate: targetDate || null,
      priority: form.priority || "NORMAL",
      notes: form.notes.trim() || null,
      items: [
        {
          ...form.prItems?.[0],
          itemName: form.prItems?.[0]?.itemName ?? context.panelName,
          description: title,
          originType: form.prItems?.[0]?.originType ?? "LOKAL",
          intent:form.prIntent??form.prItems?.[0]?.intent??"PURCHASE",
          qty: normalizedQty,
          uom: form.uom.trim() || "pcs",
          estimatedPrice: form.estimatedPrice
            ? Number(form.estimatedPrice)
            : null,
          photoUrl: form.photoUrl.trim() || null,
        },
        ...(form.prItems?.slice(1) ?? []),
      ],
    });
    return result.success
      ? { success: true }
      : { success: false, message: result.message };
  }

  const result = await updateVendor(id, {
    operationKey: form.operationKey,
    businessEventKey: form.operationKey,
    expectedVersion: form.expectedDocumentVersion,
    carId: context.carId,
    masterPanelId: context.panelId ?? null,
    targetDivisionId: divisionId > 0 ? divisionId : undefined,
    coreId: null,
    prId: null,
    vendorId: null,
    vendorName: form.vendorName.trim() || null,
    picVendor: null,
    itemName: null,
    quantity: null,
    uom: null,
    goodsConditionOut: null,
    targetDateReturn: targetDate || null,
    estimatedCost: null,
    remarks: form.notes.trim() || null,
    items: [
      {
        itemName: title || context.panelName,
        quantity: normalizedQty,
        uom: form.uom.trim() || null,
        goodsConditionOut: form.goodsConditionOut.trim() || null,
        estimatedCost: form.estimatedCost ? Number(form.estimatedCost) : null,
      },
    ],
  });
  return result.success
    ? { success: true }
    : { success: false, message: result.message };
}
