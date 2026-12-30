import { describe, expect, it } from "bun:test";
import { createCommandIntent } from "@/shared/api/command-intent";
import {
  buildTargetReductionCommandId,
  canReduceTargetForCountdownDetail,
  canReduceTargetFromPlanRow,
  canRequestExtensionFromMonitoring,
  executeTargetReductionSubmit,
  formatHoursAsHhmm,
  formatRevisionActor,
  formatRevisionReferenceLabel,
  formatRevisionTypeLabel,
  formatSignedDeltaHhmm,
  interpretTargetReductionResult,
  resolveCountdownReductionSummary,
  validateTargetReductionDraft,
} from "@/modules/countdown/countdown-target-reduction";

describe("countdown target reduction validation and math", () => {
  it("computes reduced target and delta from HH:mm remaining input", () => {
    const result = validateTargetReductionDraft({
      desiredRemainingText: "02:00",
      reason: "Pekerjaan lebih cepat dari estimasi awal",
      currentTargetMinutes: 240,
      currentActualMinutes: 60,
      currentRemainingMinutes: 180,
      hasPlan: false,
    });

    expect(result).toEqual({
      valid: true,
      remainingMinutes: 120,
      newTargetMinutes: 180,
      reductionMinutes: 60,
      reason: "Pekerjaan lebih cepat dari estimasi awal",
    });
  });

  it("allows 00:00 remaining for direct countdown cut but rejects 00:00 when plan is attached", () => {
    const direct = validateTargetReductionDraft({
      desiredRemainingText: "00:00",
      reason: "Sisa pekerjaan sudah selesai di tahap sebelumnya",
      currentTargetMinutes: 180,
      currentActualMinutes: 120,
      currentRemainingMinutes: 60,
      hasPlan: false,
    });
    expect(direct.valid).toBe(true);
    if (direct.valid) {
      expect(direct.remainingMinutes).toBe(0);
      expect(direct.newTargetMinutes).toBe(120);
      expect(direct.reductionMinutes).toBe(60);
    }

    const withPlan = validateTargetReductionDraft({
      desiredRemainingText: "00:00",
      reason: "Sisa pekerjaan habis",
      currentTargetMinutes: 180,
      currentActualMinutes: 120,
      currentRemainingMinutes: 60,
      hasPlan: true,
    });
    expect(withPlan.valid).toBe(false);
  });

  it("rejects non-reductions, invalid HH:mm, and blank reasons", () => {
    expect(
      validateTargetReductionDraft({
        desiredRemainingText: "03:00",
        reason: "Sama",
        currentTargetMinutes: 240,
        currentActualMinutes: 60,
        currentRemainingMinutes: 180,
        hasPlan: false,
      }).valid,
    ).toBe(false);

    expect(
      validateTargetReductionDraft({
        desiredRemainingText: "03:30",
        reason: "Lebih besar",
        currentTargetMinutes: 240,
        currentActualMinutes: 60,
        currentRemainingMinutes: 180,
        hasPlan: false,
      }).valid,
    ).toBe(false);

    expect(
      validateTargetReductionDraft({
        desiredRemainingText: "01:75",
        reason: "Format salah",
        currentTargetMinutes: 240,
        currentActualMinutes: 60,
        currentRemainingMinutes: 180,
        hasPlan: false,
      }).valid,
    ).toBe(false);

    expect(
      validateTargetReductionDraft({
        desiredRemainingText: "01:30",
        reason: "   ",
        currentTargetMinutes: 240,
        currentActualMinutes: 60,
        currentRemainingMinutes: 180,
        hasPlan: false,
      }).valid,
    ).toBe(false);
  });
});

describe("command intent stability and API outcome interpretation", () => {
  it("keeps commandId stable across retries for the same reduction intent and within 64 chars", () => {
    const intent = createCommandIntent();
    const first = buildTargetReductionCommandId(intent, {
      countdownId: "CD-1",
      remainingMinutes: 120,
      expectedTargetMinutes: 240,
      expectedActualMinutes: 60,
      reason: "Kurangi sisa",
      planId: "PLAN-1",
    });
    const retry = buildTargetReductionCommandId(intent, {
      countdownId: "CD-1",
      remainingMinutes: 120,
      expectedTargetMinutes: 240,
      expectedActualMinutes: 60,
      reason: "Kurangi sisa",
      planId: "PLAN-1",
    });
    const changed = buildTargetReductionCommandId(intent, {
      countdownId: "CD-1",
      remainingMinutes: 90,
      expectedTargetMinutes: 240,
      expectedActualMinutes: 60,
      reason: "Kurangi sisa",
      planId: "PLAN-1",
    });

    expect(first).toBe(retry);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(changed).not.toBe(first);
  });

  it("tells the truth on 503 sync-pending with saved=true instead of false success", () => {
    const outcome = interpretTargetReductionResult({
      success: false,
      status: 503,
      errorCode: "COUNTDOWN_BALANCE_SYNC_PENDING",
      message: "Target sudah tersimpan. Sinkronisasi saldo Tugas tertunda; coba simpan kembali dengan isian yang sama.",
      data: { saved: true, commandId: "red-123" },
    });

    expect(outcome.kind).toBe("saved_sync_pending");
    expect(outcome.shouldClose).toBe(false);
    expect(outcome.shouldRefresh).toBe(true);
    expect(outcome.saved).toBe(true);
  });

  it("surfaces partial plan update version without pretending countdown succeeded", () => {
    const outcome = interpretTargetReductionResult({
      success: false,
      status: 409,
      errorCode: "COUNTDOWN_TARGET_PARTIAL",
      message: "Jam Plan sudah direvisi. Pemangkasan Countdown belum tersimpan.",
      data: { planId: "PLAN-1", planVersion: 4, planCorrected: true, commandId: "red-123" },
    });

    expect(outcome.kind).toBe("plan_partial");
    expect(outcome.shouldClose).toBe(false);
    expect(outcome.shouldRefresh).toBe(true);
    expect(outcome.nextPlanVersion).toBe(4);
  });

  it("treats reused replay response as saved and closes cleanly", () => {
    const outcome = interpretTargetReductionResult({
      success: true,
      message: "Target Countdown berhasil dipangkas.",
      reduction: {
        countdownId: "CD-1",
        targetHours: 3,
        remainingHours: 2,
        planVersion: 2,
        reused: true,
      },
    });

    expect(outcome.kind).toBe("saved");
    expect(outcome.shouldClose).toBe(true);
    expect(outcome.shouldRefresh).toBe(true);
  });

  it("reuses identical commandId across 503 sync-pending retry and 409 partial plan version retry", async () => {
    const intent = createCommandIntent();
    const sentPayloads: Array<{ commandId: string; plan?: { planId: string; expectedVersion: number } }> = [];
    let attempt = 0;

    const submitReduction = async (_id: string, body: { commandId: string; plan?: { planId: string; expectedVersion: number } }) => {
      sentPayloads.push({ commandId: body.commandId, plan: body.plan });
      attempt += 1;
      if (attempt === 1) {
        return {
          success: false as const,
          status: 409,
          errorCode: "COUNTDOWN_TARGET_PARTIAL",
          message: "Jam Plan sudah direvisi. Pemangkasan Countdown belum tersimpan.",
          data: { planId: "PLAN-1", planVersion: 2, planCorrected: true, commandId: body.commandId },
        };
      }
      if (attempt === 2) {
        return {
          success: false as const,
          status: 503,
          errorCode: "COUNTDOWN_BALANCE_SYNC_PENDING",
          message: "Target sudah tersimpan. Sinkronisasi saldo Tugas tertunda.",
          data: { saved: true, commandId: body.commandId },
        };
      }
      return {
        success: true as const,
        message: "Target Countdown berhasil dipangkas.",
        reduction: {
          countdownId: "CD-1",
          targetHours: 3,
          remainingHours: 2,
          planVersion: 2,
          reused: true,
        },
      };
    };

    const first = await executeTargetReductionSubmit({
      countdownId: "CD-1",
      desiredRemainingText: "02:00",
      reason: "Kurangi sisa dari 3 jam ke 2 jam",
      currentTargetMinutes: 240,
      currentActualMinutes: 60,
      currentRemainingMinutes: 180,
      plan: { planId: "PLAN-1", expectedVersion: 1 },
      intent,
      submitReduction,
    });
    expect(first.stage).toBe("completed");
    if (first.stage === "completed") {
      expect(first.outcome.kind).toBe("plan_partial");
      expect(first.outcome.kind === "plan_partial" && first.outcome.nextPlanVersion).toBe(2);
    }

    const second = await executeTargetReductionSubmit({
      countdownId: "CD-1",
      desiredRemainingText: "02:00",
      reason: "Kurangi sisa dari 3 jam ke 2 jam",
      currentTargetMinutes: 240,
      currentActualMinutes: 60,
      currentRemainingMinutes: 180,
      plan: { planId: "PLAN-1", expectedVersion: 1 },
      intent,
      submitReduction,
    });
    expect(second.stage).toBe("completed");
    if (second.stage === "completed") {
      expect(second.outcome.kind).toBe("saved_sync_pending");
      expect(second.outcome.saved).toBe(true);
      expect(second.outcome.shouldClose).toBe(false);
    }

    const third = await executeTargetReductionSubmit({
      countdownId: "CD-1",
      desiredRemainingText: "02:00",
      reason: "Kurangi sisa dari 3 jam ke 2 jam",
      currentTargetMinutes: 240,
      currentActualMinutes: 60,
      currentRemainingMinutes: 180,
      plan: { planId: "PLAN-1", expectedVersion: 1 },
      intent,
      submitReduction,
    });
    expect(third.stage).toBe("completed");
    if (third.stage === "completed") {
      expect(third.outcome.kind).toBe("saved");
      expect(third.outcome.shouldClose).toBe(true);
    }

    expect(sentPayloads).toHaveLength(3);
    expect(sentPayloads[0]?.commandId).toBe(sentPayloads[1]?.commandId);
    expect(sentPayloads[1]?.commandId).toBe(sentPayloads[2]?.commandId);
    expect(sentPayloads[1]).toEqual(sentPayloads[0]);
    expect(sentPayloads[2]).toEqual(sentPayloads[0]);
    expect(sentPayloads[0]?.plan?.expectedVersion).toBe(1);
    expect(sentPayloads[1]?.plan?.expectedVersion).toBe(1);
  });
});

describe("permission and status gating", () => {
  it("gates direct countdown detail target reduction by canReduceTarget, active status, and no pending revision", () => {
    expect(canReduceTargetForCountdownDetail({ status: "PROSES", extensionRequestStatus: null, canReduceTarget: true })).toBe(true);
    expect(canReduceTargetForCountdownDetail({ status: "PLAN", extensionRequestStatus: "APPROVED", canReduceTarget: true })).toBe(true);
    expect(canReduceTargetForCountdownDetail({ status: "PROSES", extensionRequestStatus: "REQUESTED", canReduceTarget: true })).toBe(false);
    expect(canReduceTargetForCountdownDetail({ status: "PROSES", extensionRequestStatus: "MO_REVIEW", canReduceTarget: true })).toBe(false);
    expect(canReduceTargetForCountdownDetail({ status: "DONE", extensionRequestStatus: null, canReduceTarget: true })).toBe(false);
    expect(canReduceTargetForCountdownDetail({ status: "PROSES", extensionRequestStatus: null, canReduceTarget: false })).toBe(false);
  });

  it("gates plan review row target reduction by correct action and COUNTDOWN_SUBMIT_APPROVAL without role names", () => {
    const reviewRow = {
      isNew: false,
      planId: "PLAN-1",
      coreId: "CD-1",
      version: 2,
      approvalState: "UNIT_REVIEW",
      availableActions: ["approve", "correct", "reject"],
    };

    expect(canReduceTargetFromPlanRow(reviewRow, true)).toBe(true);
    expect(canReduceTargetFromPlanRow(reviewRow, false)).toBe(false);
    expect(canReduceTargetFromPlanRow({ ...reviewRow, availableActions: ["approve", "reject"] }, true)).toBe(false);
    expect(canReduceTargetFromPlanRow({ ...reviewRow, approvalState: "APPROVED" }, true)).toBe(false);
    expect(canReduceTargetFromPlanRow({ ...reviewRow, approvalState: "DRAFT" }, true)).toBe(false);
    expect(canReduceTargetFromPlanRow({ ...reviewRow, isNew: true }, true)).toBe(false);
  });

  it("allows monitoring extension for in-progress work with remaining time and permission", () => {
    const exhaustedProses = {
      planId: "PLAN-9",
      countdownId: "CD-9",
      coreId: "CD-9",
      countdownStatus: "PROSES",
      executionStatus: "ONPROGRESS",
      countdownRemainingHours: 0,
      remainingHours: 0,
    };

    expect(canRequestExtensionFromMonitoring(exhaustedProses, true)).toBe(true);
    expect(canRequestExtensionFromMonitoring({ ...exhaustedProses, countdownStatus: "OP", countdownRemainingHours: -0.5 }, true)).toBe(true);
    expect(canRequestExtensionFromMonitoring({ ...exhaustedProses, countdownStatus: "ON_PROGRESS", countdownRemainingHours: 0 }, true)).toBe(true);

    // An in-progress job may request an extension before its time is exhausted.
    expect(canRequestExtensionFromMonitoring({ ...exhaustedProses, countdownRemainingHours: 0.25, remainingHours: 0.25 }, true)).toBe(true);
    // Wrong status
    expect(canRequestExtensionFromMonitoring({ ...exhaustedProses, countdownStatus: "PLAN" }, true)).toBe(false);
    expect(canRequestExtensionFromMonitoring({ ...exhaustedProses, countdownStatus: "DONE" }, true)).toBe(false);
    expect(canRequestExtensionFromMonitoring({ ...exhaustedProses, countdownStatus: "QC_READY" }, true)).toBe(false);
    // No permission
    expect(canRequestExtensionFromMonitoring(exhaustedProses, false)).toBe(false);
  });
});

describe("summary and revision history formatting", () => {
  it("formats HH:mm summary and readable revision fields", () => {
    const summary = resolveCountdownReductionSummary({
      targetHoursInitial: 4,
      timeExtensionHours: 1.5,
      timeReductionHours: 1,
      targetHoursRevised: 4.5,
      totalActualHours: 5.25,
      remainingHours: 0,
      overrunHours: 0.75,
    });

    expect(summary).toEqual({
      initialText: "04:00",
      additionsText: "01:30",
      reductionsText: "01:00",
      effectiveTargetText: "04:30",
      actualText: "05:15",
      remainingText: "00:00",
      overrunText: "00:45",
      hasOverrun: true,
    });

    expect(formatHoursAsHhmm(2.5)).toBe("02:30");
    expect(formatSignedDeltaHhmm(-1)).toBe("-01:00");
    expect(formatSignedDeltaHhmm(1.5)).toBe("+01:30");
    expect(formatSignedDeltaHhmm(0)).toBe("00:00");
    expect(formatSignedDeltaHhmm(null)).toBe("-");
    expect(formatRevisionTypeLabel("REDUCTION")).toBe("Pemangkasan target");
    expect(formatRevisionTypeLabel("EXTENSION")).toBe("Tambahan waktu");
    expect(formatRevisionReferenceLabel("MONITORING")).toBe("Monitoring");
    expect(formatRevisionActor({ employeeName: "Budi", changedBy: "EMP-1" })).toBe("Budi");
    expect(formatRevisionActor({ employeeName: null, changedBy: "EMP-1" })).toBe("EMP-1");
  });
});
