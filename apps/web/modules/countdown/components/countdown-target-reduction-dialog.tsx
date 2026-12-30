"use client";

import type { CountdownTargetReductionResult } from "@smsystem/contracts/countdown";
import { RotateCcw, Scissors, X } from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createCommandIntent } from "@/shared/api/command-intent";
import { reduceCountdownTarget } from "@/shared/api/countdown/countdown";
import { formatSmsDurationMinutes } from "@/shared/datagrid/parsers";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { ActionButton, CompactInput, CompactTextarea, FieldLabel } from "@/shared/ui/compact";
import {
  executeTargetReductionSubmit,
  hoursToMinutes,
  validateTargetReductionDraft,
  type TargetReductionApiResult,
} from "../countdown-target-reduction";

export interface TargetReductionCountdownContext {
  countdownId: string;
  unitName?: string | null;
  panelName?: string | null;
  jobTypeName?: string | null;
  sectionName?: string | null;
  taskCategory?: string | null;
  targetHoursInitial?: number | null;
  targetHoursRevised: number;
  totalActualHours: number;
  remainingHours: number;
}

export interface TargetReductionPlanContext {
  planId: string;
  expectedVersion: number;
  plannedMinutes?: number | null;
}

export interface CountdownTargetReductionFormProps {
  countdown: TargetReductionCountdownContext;
  plan?: TargetReductionPlanContext;
  onClose: () => void;
  onSaved?: (reduction: CountdownTargetReductionResult, message: string) => void | Promise<void>;
  onRefresh?: () => void | Promise<void>;
  submitReduction?: (
    countdownId: string,
    input: Parameters<typeof reduceCountdownTarget>[1],
  ) => Promise<TargetReductionApiResult>;
}

interface FeedbackBannerState {
  tone: "error" | "warning";
  title: string;
  message: string;
  canRetrySync?: boolean;
}

export function CountdownTargetReductionForm({
  countdown,
  plan,
  onClose,
  onSaved,
  onRefresh,
  submitReduction = reduceCountdownTarget,
}: CountdownTargetReductionFormProps) {
  const [desiredRemainingText, setDesiredRemainingText] = useState("");
  const [reason, setReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackBannerState | null>(null);
  const [baseline] = useState(() => ({
    targetMinutes: hoursToMinutes(countdown.targetHoursRevised),
    actualMinutes: hoursToMinutes(countdown.totalActualHours),
    remainingMinutes: hoursToMinutes(countdown.remainingHours),
    planVersion: plan?.expectedVersion,
  }));
  const intentRef = useRef(createCommandIntent());

  const currentTargetMinutes = baseline.targetMinutes;
  const currentActualMinutes = baseline.actualMinutes;
  const currentRemainingMinutes = baseline.remainingMinutes;
  const effectivePlanVersion = baseline.planVersion;

  const livePreview = useMemo(() => {
    if (!desiredRemainingText.trim()) return null;
    const check = validateTargetReductionDraft({
      desiredRemainingText,
      reason: reason.trim() || "preview",
      currentTargetMinutes,
      currentActualMinutes,
      currentRemainingMinutes,
      hasPlan: Boolean(plan),
    });
    if (!check.valid) return null;
    const adjustedPlanMinutes =
      plan?.plannedMinutes != null
        ? Math.min(plan.plannedMinutes, check.remainingMinutes)
        : null;
    return {
      newTargetText: formatSmsDurationMinutes(check.newTargetMinutes),
      reductionText: formatSmsDurationMinutes(check.reductionMinutes),
      adjustedPlanText:
        adjustedPlanMinutes != null &&
        plan?.plannedMinutes != null &&
        adjustedPlanMinutes < plan.plannedMinutes
          ? `${formatSmsDurationMinutes(plan.plannedMinutes)} -> ${formatSmsDurationMinutes(adjustedPlanMinutes)}`
          : null,
    };
  }, [
    currentActualMinutes,
    currentRemainingMinutes,
    currentTargetMinutes,
    desiredRemainingText,
    plan,
    reason,
  ]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    setIsSubmitting(true);
    setFeedback(null);

    try {
      const submission = await executeTargetReductionSubmit({
        countdownId: countdown.countdownId,
        desiredRemainingText,
        reason,
        currentTargetMinutes,
        currentActualMinutes,
        currentRemainingMinutes,
        plan:
          plan && effectivePlanVersion
            ? { planId: plan.planId, expectedVersion: effectivePlanVersion }
            : undefined,
        intent: intentRef.current,
        submitReduction,
      });

      if (submission.stage === "validation_error") {
        setFeedback({
          tone: "error",
          title: "Isian belum valid",
          message: submission.message,
        });
        return;
      }

      const { outcome } = submission;

      if (outcome.kind === "saved") {
        intentRef.current.reset();
        await onSaved?.(outcome.reduction, outcome.message);
        await onRefresh?.();
        onClose();
        return;
      }

      if (outcome.kind === "saved_sync_pending") {
        setFeedback({
          tone: "warning",
          title: "Target tersimpan, sinkronisasi saldo Tugas tertunda",
          message: outcome.message,
          canRetrySync: true,
        });
        await onRefresh?.();
        return;
      }

      if (outcome.kind === "plan_partial") {
        setFeedback({
          tone: "warning",
          title: "Jam Plan sudah berubah, pemangkasan Countdown belum tersimpan",
          message: outcome.message,
          canRetrySync: true,
        });
        await onRefresh?.();
        return;
      }

      setFeedback({
        tone: "error",
        title: "Pemangkasan target belum tersimpan",
        message: outcome.message,
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  const jobLabel =
    countdown.jobTypeName ||
    countdown.sectionName ||
    (countdown.taskCategory ? humanizeCodeLabel(countdown.taskCategory) : "Countdown");

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex max-h-[calc(100svh-2rem)] w-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3 dark:border-white/[0.08]">
        <div>
          <p id="countdown-target-reduction-title" className="text-sm font-semibold text-foreground">
            Pangkas Target Countdown
          </p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            Target awal dan jam aktual tetap dipertahankan.
          </p>
        </div>
        <ActionButton onClick={onClose} disabled={isSubmitting} className="min-h-11 sm:min-h-9">
          <X className="h-3.5 w-3.5" />Tutup
        </ActionButton>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        <div className="border border-border bg-background px-3 py-2.5 dark:border-white/[0.06]">
          <p className="text-sm font-semibold text-foreground">
            {countdown.unitName || countdown.countdownId}
          </p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            {countdown.panelName ? `${countdown.panelName} · ` : ""}
            {jobLabel}
          </p>

          <dl className="mt-3 grid grid-cols-3 gap-2 text-[12px]">
            <div>
              <dt className="text-muted-foreground">Target saat ini</dt>
              <dd className="font-mono font-medium tabular-nums text-foreground">
                {formatSmsDurationMinutes(currentTargetMinutes)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Aktual</dt>
              <dd className="font-mono font-medium tabular-nums text-foreground">
                {formatSmsDurationMinutes(currentActualMinutes)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Sisa saat ini</dt>
              <dd className="font-mono font-medium tabular-nums text-app-accent-ink">
                {formatSmsDurationMinutes(currentRemainingMinutes)}
              </dd>
            </div>
          </dl>

          {plan ? (
            <p className="mt-2.5 border-t border-border pt-2 text-[12px] text-muted-foreground dark:border-white/[0.06]">
              Plan harian terkait ({plan.planId}
              {plan.plannedMinutes != null
                ? `, target hari ini ${formatSmsDurationMinutes(plan.plannedMinutes)}`
                : ""}
              ) akan ikut menyesuaikan jika melebihi sisa waktu baru.
            </p>
          ) : null}
        </div>

        <div>
          <FieldLabel required>Sisa waktu baru (HH:mm)</FieldLabel>
          <CompactInput
            aria-label="Sisa waktu baru (HH:mm)"
            autoFocus
            type="text"
            inputMode="numeric"
            placeholder="Contoh: 02:00"
            value={desiredRemainingText}
            onChange={(event) => setDesiredRemainingText(event.target.value)}
            disabled={isSubmitting}
          />
          <p className="mt-1 text-[12px] text-muted-foreground">
            Isi format HH:mm (misal 02:00 atau 01:30) lebih kecil dari{" "}
            {formatSmsDurationMinutes(currentRemainingMinutes)}.
          </p>
          {livePreview ? (
            <div className="mt-2 border border-border bg-muted/40 px-3 py-2 text-[12px] text-foreground dark:border-white/[0.06]">
              <p>
                Target efektif baru:{" "}
                <span className="font-mono font-semibold tabular-nums">{livePreview.newTargetText}</span>{" "}
                (dipangkas{" "}
                <span className="font-mono tabular-nums">{livePreview.reductionText}</span>)
              </p>
              {livePreview.adjustedPlanText ? (
                <p className="mt-1 text-muted-foreground">
                  Jam Plan harian: <span className="font-mono tabular-nums text-foreground">{livePreview.adjustedPlanText}</span>
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div>
          <FieldLabel required>Alasan pemangkasan</FieldLabel>
          <CompactTextarea
            aria-label="Alasan pemangkasan"
            rows={3}
            maxLength={1000}
            placeholder="Jelaskan alasan pemangkasan target agar tercatat di riwayat revisi."
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={isSubmitting}
          />
        </div>

        {feedback ? (
          <div
            role="alert"
            className={`border px-3 py-2.5 text-[12px] ${
              feedback.tone === "warning"
                ? "border-warning/40 bg-warning/10 text-foreground"
                : "border-destructive/35 bg-destructive/10 text-destructive"
            }`}
          >
            <p className="font-semibold">{feedback.title}</p>
            <p className="mt-1">{feedback.message}</p>
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 dark:border-white/[0.08]">
        <ActionButton onClick={onClose} disabled={isSubmitting} className="min-h-11 sm:min-h-9">
          Batal
        </ActionButton>
        <ActionButton
          type="submit"
          variant="primary"
          disabled={isSubmitting}
          className="min-h-11 sm:min-h-9"
        >
          {feedback?.canRetrySync ? (
            <>
              <RotateCcw className="h-3.5 w-3.5" />
              {isSubmitting ? "Menyinkronkan..." : "Coba simpan lagi"}
            </>
          ) : (
            <>
              <Scissors className="h-3.5 w-3.5" />
              {isSubmitting ? "Menyimpan..." : "Simpan pemangkasan"}
            </>
          )}
        </ActionButton>
      </div>
    </form>
  );
}

export function CountdownTargetReductionDialog({
  open,
  countdown,
  plan,
  onClose,
  onSaved,
  onRefresh,
  submitReduction,
}: CountdownTargetReductionFormProps & { open: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onCancel={onClose}
      aria-labelledby="countdown-target-reduction-title"
      className="m-auto max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-hidden border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-[1px]"
    >
      <CountdownTargetReductionForm
        key={`${countdown.countdownId}:${plan?.planId ?? ""}`}
        countdown={countdown}
        plan={plan}
        onClose={onClose}
        onSaved={onSaved}
        onRefresh={onRefresh}
        submitReduction={submitReduction}
      />
    </dialog>
  );
}
