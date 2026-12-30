"use client";

import { RotateCcw, X } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { requestCountdownRevision } from "@/shared/api/countdown/countdown";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { ActionButton, CompactInput, CompactTextarea, FieldLabel } from "@/shared/ui/compact";
import { formatActualHours } from "../countdown-hours";

export interface CountdownRevisionRequestContext {
  countdownId: string;
  unitName: string;
  panelName?: string | null;
  jobTypeName?: string | null;
  taskCategory?: string | null;
  targetHoursRevised: number;
  remainingHours: number;
  deadlineDate?: string | null;
}

export interface CountdownRevisionRequestDialogProps {
  open: boolean;
  countdown: CountdownRevisionRequestContext;
  sourceType?: "MONITORING";
  referenceId?: string;
  onClose: () => void;
  onSubmitted?: () => void | Promise<void>;
  onNotifyError?: (title: string, message: string) => void;
  onNotifySuccess?: (title: string, message: string) => void;
  submitRequest?: typeof requestCountdownRevision;
}

function isoDateFromDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function todayDate() {
  return isoDateFromDate(new Date());
}

function defaultRevisionDeadline(currentDeadline: string | null | undefined) {
  const base = currentDeadline ? new Date(`${currentDeadline}T00:00:00`) : new Date();
  if (Number.isNaN(base.getTime())) return todayDate();
  base.setDate(base.getDate() + 1);
  return isoDateFromDate(base);
}

function normalizeDecimalInput(value: string) {
  return value.trim().replace(",", ".");
}

export function CountdownRevisionRequestDialog({
  open,
  countdown,
  sourceType,
  referenceId,
  onClose,
  onSubmitted,
  onNotifyError,
  onNotifySuccess,
  submitRequest = requestCountdownRevision,
}: CountdownRevisionRequestDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [requestedHours, setRequestedHours] = useState("");
  const [requestedDeadline, setRequestedDeadline] = useState(
    defaultRevisionDeadline(countdown.deadlineDate),
  );
  const [revisionReason, setRevisionReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const currentDeadline = countdown.deadlineDate ?? "";

  useEffect(() => {
    if (open) {
      setRequestedHours("");
      setRequestedDeadline(defaultRevisionDeadline(countdown.deadlineDate));
      setRevisionReason("");
      setInlineError(null);
    }
  }, [open, countdown.countdownId, countdown.deadlineDate]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  function reportError(title: string, message: string) {
    setInlineError(message);
    onNotifyError?.(title, message);
  }

  async function handleSubmit() {
    const normalizedHours = normalizeDecimalInput(requestedHours);
    const hours = normalizedHours ? Number(normalizedHours) : 0;
    const deadlineChanged = Boolean(requestedDeadline && requestedDeadline !== currentDeadline);

    if (!Number.isFinite(hours) || hours < 0) {
      reportError("Jam belum valid", "Isi angka jam yang benar. Contoh: 2.5 untuk 2 jam 30 menit.");
      return;
    }
    if (!requestedDeadline || !revisionReason.trim()) {
      reportError("Pengajuan belum lengkap", "Deadline baru dan alasan wajib diisi.");
      return;
    }
    if (hours <= 0 && !deadlineChanged) {
      reportError("Belum ada perubahan", "Isi tambahan jam atau ubah deadline terlebih dahulu.");
      return;
    }

    setIsSubmitting(true);
    setInlineError(null);
    try {
      const result = await submitRequest(countdown.countdownId, {
        requestedHours: hours,
        requestedDeadline,
        reason: revisionReason.trim(),
        ...(sourceType ? { sourceType } : {}),
        ...(referenceId ? { referenceId } : {}),
      });
      if (!result.success) {
        reportError("Pengajuan gagal", result.message);
        return;
      }
      onClose();
      onNotifySuccess?.("Berhasil", "Revisi countdown berhasil diajukan.");
      await onSubmitted?.();
    } catch {
      reportError("Pengajuan gagal", "Layanan countdown tidak dapat dihubungi.");
    } finally {
      setIsSubmitting(false);
    }
  }

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onCancel={onClose}
      aria-labelledby="countdown-revision-title"
      className="m-auto max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-hidden border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-[1px]"
    >
      <div className="flex max-h-[calc(100svh-2rem)] w-full flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <div>
            <p id="countdown-revision-title" className="text-sm font-semibold text-foreground">
              Ajukan Tambahan Waktu
            </p>
            {sourceType === "MONITORING" ? (
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                Diajukan dari Monitoring dan masuk ke alur persetujuan Countdown.
              </p>
            ) : null}
          </div>
          <ActionButton onClick={onClose} disabled={isSubmitting} className="min-h-11 sm:min-h-9">
            <X className="h-3 w-3" />Tutup
          </ActionButton>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <div className="border border-border bg-background px-3 py-2 dark:border-white/[0.06]">
            <p className="text-sm font-semibold text-foreground">{countdown.unitName}</p>
            <p className="mt-1 text-[12px] text-muted-foreground">
              {countdown.panelName ?? "Panel belum ditentukan"} ·{" "}
              {countdown.jobTypeName ??
                (countdown.taskCategory ? humanizeCodeLabel(countdown.taskCategory) : "Countdown")}
            </p>
            <div className="mt-3 grid gap-2 text-[12px] sm:grid-cols-3">
              <div>
                <p className="text-muted-foreground">Target</p>
                <p className="font-mono text-foreground">
                  {formatActualHours(countdown.targetHoursRevised)}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Sisa</p>
                <p className="font-mono text-foreground">
                  {formatActualHours(countdown.remainingHours)}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Deadline</p>
                <p className="font-mono text-foreground">{countdown.deadlineDate ?? "-"}</p>
              </div>
            </div>
          </div>

          <div>
            <FieldLabel>Tambahan Jam Kerja</FieldLabel>
            <CompactInput
              aria-label="Tambahan jam kerja"
              autoFocus
              type="number"
              min="0"
              step="0.25"
              inputMode="decimal"
              placeholder="Contoh: 2.5"
              value={requestedHours}
              onChange={(event) => setRequestedHours(event.target.value)}
            />
            <p className="mt-1 text-[12px] text-muted-foreground">
              Kosongkan jika hanya ingin mengubah deadline.
            </p>
          </div>

          <div>
            <FieldLabel required>Deadline Baru</FieldLabel>
            <CompactInput
              aria-label="Deadline baru"
              type="date"
              value={requestedDeadline}
              onChange={(event) => setRequestedDeadline(event.target.value)}
            />
          </div>

          <div>
            <FieldLabel required>Alasan</FieldLabel>
            <CompactTextarea
              aria-label="Alasan tambahan waktu"
              rows={4}
              maxLength={1000}
              placeholder="Tulis alasan singkat agar KP/MO bisa menilai konteksnya."
              value={revisionReason}
              onChange={(event) => setRevisionReason(event.target.value)}
            />
          </div>

          {inlineError ? (
            <p role="alert" className="border border-destructive/35 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
              {inlineError}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 justify-end border-t border-border px-4 py-3">
          <ActionButton
            variant="primary"
            disabled={isSubmitting}
            onClick={() => void handleSubmit()}
            className="min-h-11 sm:min-h-9"
          >
            <RotateCcw className="h-3 w-3" />
            {isSubmitting ? "Mengajukan..." : "Kirim pengajuan"}
          </ActionButton>
        </div>
      </div>
    </dialog>
  );
}
