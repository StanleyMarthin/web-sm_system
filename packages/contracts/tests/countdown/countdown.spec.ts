import { describe, expect, it } from "bun:test";
import {
  countdownBoardEnvelopeSchema,
  countdownBoardRowSchema,
  countdownCreateRequestSchema,
  countdownDetailEntrySchema,
  countdownDetailSchema,
  countdownRevisionHistoryEntrySchema,
  countdownRevisionDecisionSchema,
  countdownRevisionRequestSchema,
  countdownUpdateRequestSchema,
} from "../../src/countdown/countdown";

describe("countdown manual entry schema", () => {
  it("retains the component name in countdown API payloads", () => {
    const row = {
      countdownId: "CD-1", carId: "UNIT-1", unitName: "Unit 1", customerName: null,
      divisionId: 7, divisionName: "Mekanik", panelId: 42, panelName: "TIMING COVER",
      sectionName: "Mesin", taskCategory: "MAIN", jobTypeId: null, jobTypeName: null,
      targetHoursInitial: 8, timeExtensionHours: 0, targetHoursRevised: 8,
      totalActualHours: 2, remainingHours: 6, actualProgressPercent: 25, status: "PROSES",
      extensionRequestStatus: null, requestedExtensionHours: 0, requestedDeadline: null,
      revisionReason: null, countRevision: 0, startDate: null, deadlineDate: null,
      createdAt: null, updatedAt: null, isOverdue: false,
    };
    expect(countdownBoardRowSchema.parse({ ...row, componentName: "ENGINE" }).componentName).toBe("ENGINE");
    expect(countdownBoardRowSchema.parse({ ...row, componentName: null }).componentName).toBe(null);
    expect(countdownBoardRowSchema.safeParse(row).success).toBe(true);
  });

  it("accepts PIC and grade from the existing references", () => {
    const parsed = countdownCreateRequestSchema.parse({
      carId: "CAR-1",
      divisionId: 10,
      sectionName: "BODY WORK",
      targetHoursInitial: 8,
      deadlineDate: "2026-09-30",
      picPlan: "SM-09.002",
      requiredGrade: "TK. II",
    });

    expect(parsed.picPlan).toBe("SM-09.002");
    expect(parsed.requiredGrade).toBe("TK. II");
    expect(countdownCreateRequestSchema.parse({
      carId: "CAR-1",
      divisionId: 10,
      sectionName: "BODY WORK",
      targetHoursInitial: 8,
      deadlineDate: "2026-09-30",
      picPlan: null,
      requiredGrade: null,
    })).toMatchObject({ picPlan: null, requiredGrade: null });
  });

  it("carries employee and grade references for the manual form", () => {
    const parsed = countdownBoardEnvelopeSchema.parse({
      success: true,
      message: "ok",
      data: [],
      meta: { page: 1, limit: 25, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
      query: {
        page: 1,
        limit: 25,
        search: "",
        sortBy: "updatedAt",
        sortDirection: "desc",
        view: null,
        filters: [],
      },
      references: {
        divisions: [],
        units: [],
        panels: [],
        jobTypes: [],
        employees: [{ label: "NANA HERMAWAN", value: "SM-09.002", divisionId: 10, grade: "BODY WORK" }],
        grades: [{ label: "TK. II", value: "TK. II" }],
      },
    });

    expect(parsed.references?.employees).toEqual([
      { label: "NANA HERMAWAN", value: "SM-09.002", divisionId: 10, grade: "BODY WORK" },
    ]);
    expect(parsed.references?.grades).toEqual([{ label: "TK. II", value: "TK. II" }]);
  });
});

describe("countdown update schema", () => {
  it("accepts null to clear every clearable field", () => {
    const cleared = countdownUpdateRequestSchema.parse({
      panelId: null,
      jobTypeId: null,
      startDate: null,
      prerequisiteCoreId: null,
      refWoId: null,
      picPlan: null,
      requiredGrade: null,
      note: null,
      temuanAwal: null,
      keterangan: null,
    });

    expect(Object.values(cleared).every((value) => value === null)).toBe(true);
  });

  it("rejects null for required identity fields", () => {
    for (const field of [
      "carId",
      "divisionId",
      "sectionName",
      "targetHoursInitial",
      "deadlineDate",
      "taskCategory",
      "status",
    ] as const) {
      expect(countdownUpdateRequestSchema.safeParse({ [field]: null }).success).toBe(false);
    }
  });

  it("keeps an empty payload invalid", () => {
    expect(countdownUpdateRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe("countdown detail entry schema", () => {
  const entry = {
    detailId: "detail-1",
    entryType: "ACTUAL",
    employeeId: "employee-1",
    employeeName: "Budi",
    employeeRole: "PIC",
    workDate: "2026-08-10",
    startTime: "08:00:00",
    finishTime: "10:00:00",
    billedHours: 2,
    progressPercent: 50,
    taskStatus: "PROSES",
    dailyNotes: "Melepas kondensor dan membersihkan dudukan.",
  };

  it("accepts the linked actual and its work documentation", () => {
    expect(countdownDetailEntrySchema.parse({
      ...entry,
      actualId: "actual-1",
      photos: [{
        photoId: "photo-1",
        type: "PROCESS",
        url: "https://example.com/process.jpg",
        caption: "Pengerjaan panel kiri",
        uploader: "Budi",
        time: "2026-08-10 09:00:00",
      }],
    })).toMatchObject({
      actualId: "actual-1",
      dailyNotes: "Melepas kondensor dan membersihkan dudukan.",
      photos: [{ type: "PROCESS", uploader: "Budi" }],
    });
  });

  it("accepts entries without an actual or documentation", () => {
    expect(countdownDetailEntrySchema.parse({
      ...entry,
      actualId: null,
      dailyNotes: null,
      photos: [],
    })).toMatchObject({ actualId: null, photos: [] });
  });

  it("keeps an unknown billed duration distinct from zero", () => {
    expect(countdownDetailEntrySchema.parse({
      ...entry,
      billedHours: null,
      actualId: "actual-historical-1",
      photos: [],
    }).billedHours).toBe(null);
  });
});

describe("countdown revision schemas", () => {
  const revision = {
    revisionId: "9007199254740993", countdownId: "CD-1", revisionType: "REDUCTION",
    reasonCode: "TARGET_REDUCTION", oldTargetHours: 10, newTargetHours: 8, deltaHours: -2,
    oldDeadlineDate: null, newDeadlineDate: "2026-12-15", reasonDetail: "Scope reduced",
    changedBy: "EMP-1", employeeName: "Reviewer", createdAt: "2026-12-14 10:00:00",
    referenceType: "MO_REVIEW", referenceId: "REQUEST-1", approvalStatus: "REQUESTED", status: "MO_REVIEW",
  };

  it("defaults additive read fields for older detail payloads", () => {
    const parsed = countdownDetailSchema.parse({
      countdownId: "CD-1", carId: "UNIT-1", unitName: "Unit 1", customerName: null,
      divisionId: 7, divisionName: "Mekanik", panelId: null, panelName: null,
      sectionName: "Mesin", taskCategory: "MAIN", jobTypeId: null, jobTypeName: null,
      targetHoursInitial: 8, timeExtensionHours: 0, targetHoursRevised: 8,
      totalActualHours: 10, remainingHours: 0, actualProgressPercent: 25, status: "PROSES",
      extensionRequestStatus: null, requestedExtensionHours: 0, requestedDeadline: null,
      revisionReason: null, countRevision: 0, startDate: null, deadlineDate: null,
      createdAt: null, updatedAt: null, isOverdue: false, details: [],
    });
    expect(parsed).toMatchObject({ timeReductionHours: 0, overrunHours: 0, revisionHistory: [] });
    for (const field of ["timeReductionHours", "overrunHours", "revisionHistory"]) {
      expect(countdownDetailSchema.safeParse({ ...parsed, [field]: null }).success).toBe(false);
    }
    expect(countdownDetailSchema.safeParse({ ...parsed, timeReductionHours: -1 }).success).toBe(false);
    expect(countdownDetailSchema.safeParse({ ...parsed, overrunHours: "2" }).success).toBe(false);
    expect(countdownDetailSchema.parse({ ...parsed, revisionHistory: [revision] }).revisionHistory).toEqual([revision]);
  });

  it("keeps signed deltas, nullable source values, and stored versus effective stages distinct", () => {
    expect(countdownRevisionHistoryEntrySchema.parse(revision)).toEqual(revision);
    expect(countdownRevisionHistoryEntrySchema.parse({
      ...revision, oldTargetHours: null, newTargetHours: null, deltaHours: null,
      changedBy: null, employeeName: null, reasonDetail: null, referenceType: null, referenceId: null,
    })).toMatchObject({ oldTargetHours: null, newTargetHours: null, deltaHours: null, employeeName: null });
    for (const invalid of [
      { revisionType: "UNKNOWN" }, { approvalStatus: "MO_REVIEW" }, { status: "UNKNOWN" },
      { oldTargetHours: "10" }, { deltaHours: "-2" }, { revisionId: 42 },
    ]) {
      expect(countdownRevisionHistoryEntrySchema.safeParse({ ...revision, ...invalid }).success).toBe(false);
    }
  });

  it("accepts a valid revision request and trims its reason", () => {
    expect(countdownRevisionRequestSchema.parse({
      requestedHours: 4.5,
      requestedDeadline: "2026-08-20",
      reason: "  Perbaikan membutuhkan waktu tambahan  ",
    })).toEqual({
      requestedHours: 4.5,
      requestedDeadline: "2026-08-20",
      reason: "Perbaikan membutuhkan waktu tambahan",
    });
  });

  it("accepts zero hours so deadline-only revisions can be submitted", () => {
    expect(countdownRevisionRequestSchema.parse({
      requestedHours: 0,
      requestedDeadline: "2026-08-21",
      reason: "Deadline perlu digeser tanpa tambahan jam.",
    })).toMatchObject({
      requestedHours: 0,
      requestedDeadline: "2026-08-21",
    });
  });

  it("rejects negative hours, malformed dates, and blank reasons", () => {
    expect(countdownRevisionRequestSchema.safeParse({
      requestedHours: -1,
      requestedDeadline: "20-08-2026",
      reason: " ",
    }).success).toBe(false);
  });

  it("requires a complete approval decision", () => {
    expect(countdownRevisionDecisionSchema.safeParse({
      isApproved: false,
      approvedHours: 0,
      approvedDeadline: "2026-08-20",
    }).success).toBe(true);
    expect(countdownRevisionDecisionSchema.safeParse({
      isApproved: true,
      approvedHours: -1,
    }).success).toBe(false);
  });
});
