"use client";
import { useCommandIntent } from "@/shared/hooks/use-command-intent";

import type { WoLinkedCountdown, WoRecord } from "@smsystem/contracts/wo";
import { ArrowLeft, CheckCheck, Link2, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { approveWo, markWoDone, rejectWo } from "@/shared/api/wo/wo";
import { humanizeCodeLabel, fmtDateTime } from "@/shared/format/humanize";

interface WoDetailShellProps {
  ticket: WoRecord;
  linkedCountdowns: WoLinkedCountdown[];
  canApprove: boolean;
  canApproveKd: boolean;
  canReject: boolean;
}

function InfoCard({
  label,
  value,
  helper,
}: {
  label: string;
  value: string;
  helper?: string | null;
}) {
  return (
    <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-5">
      <p className="text-[10px] uppercase tracking-[0.18em] text-foreground/35">
        {label}
      </p>
      <p className="mt-3 text-lg text-foreground">{value}</p>
      {helper ? (
        <p className="mt-2 text-sm text-foreground/40">{helper}</p>
      ) : null}
    </div>
  );
}

export function WoDetailShell({
  ticket,
  linkedCountdowns,
  canApprove,
  canApproveKd,
  canReject,
}: WoDetailShellProps) {
  const router = useRouter();
  const doneIntent = useCommandIntent();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPendingAction, setIsPendingAction] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [approvePicId, setApprovePicId] = useState("");
  const [approveEstimatedHours, setApproveEstimatedHours] = useState("");
  const [approveNotes, setApproveNotes] = useState("");
  const isKdApprovalStatus = [
    "OPEN",
    "SUBMITTED",
    "PENDING_TARGET_KD_APPROVAL",
  ].includes(ticket.status);

  async function runMutation(
    action: () => Promise<
      { success: true } | { success: false; message: string }
    >,
    successMessage: string,
  ) {
    setError(null);
    setMessage(null);
    setIsPendingAction(true);

    try {
      const result = await action();
      if (!result.success) {
        setError(result.message);
        return;
      }

      setMessage(successMessage);
      router.refresh();
    } finally {
      setIsPendingAction(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/wo"
          className="inline-flex items-center gap-2 rounded-full bg-white/[0.03] px-3 py-1.5 text-[11px] uppercase tracking-[0.16em] text-foreground/55 ring-1 ring-white/[0.06] hover:text-foreground/80"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Kembali ke WO
        </Link>
        <div className="rounded-full bg-primary/10 px-3 py-1.5 text-[11px] uppercase tracking-[0.16em] text-app-accent-ink ring-1 ring-primary/25">
          {ticket.woNumber}
        </div>
      </div>

      <section className="grid gap-4 xl:grid-cols-[repeat(4,minmax(0,1fr))]">
        <InfoCard
          label="Status"
          value={humanizeCodeLabel(ticket.status)}
          helper={`Permintaan ${ticket.requestDate}`}
        />
        <InfoCard
          label="Aging"
          value={`${ticket.agingHours} jam`}
          helper={`Risk score ${ticket.agingScore}`}
        />
        <InfoCard
          label="Tujuan"
          value={ticket.toDivisionName}
          helper={`Dari ${ticket.fromDivisionName}`}
        />
        <InfoCard
          label="Countdown Linked"
          value={String(linkedCountdowns.length)}
          helper={ticket.linkedCountdownId ?? "Belum ada countdown"}
        />
      </section>

      <section className="rounded-[28px] border border-white/[0.06] bg-card p-6 shadow-[0_0_0_1px_rgba(255,255,255,0.02)]">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="max-w-2xl">
            <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
              Detail WO
            </p>
            <h3 className="mt-1 text-lg font-medium text-foreground">
              {ticket.unitName} · {ticket.customerName}
            </h3>
            <p className="mt-3 text-sm leading-6 text-foreground/45">
              {ticket.jobDetail}
            </p>
            <div className="mt-5 grid gap-3 text-sm text-foreground/65 xl:grid-cols-2">
              <div>
                <p className="text-foreground/35">Panel</p>
                <p className="mt-1">{ticket.panelName ?? "-"}</p>
              </div>
              <div>
                <p className="text-foreground/35">Estimasi</p>
                <p className="mt-1">{ticket.estimatedHours ?? 0} jam</p>
              </div>
              <div>
                <p className="text-foreground/35">Prioritas</p>
                <p className="mt-1">
                  {ticket.isPriority ? "Tinggi" : "Normal"}
                </p>
              </div>
              <div>
                <p className="text-foreground/35">Notes</p>
                <p className="mt-1">{ticket.notes ?? "-"}</p>
              </div>
              <div className="xl:col-span-2">
                <p className="text-foreground/35">Temuan / Masalah</p>
                <p className="mt-1">{ticket.issueNote ?? "-"}</p>
              </div>
            </div>
            {ticket.mediaUrl ? (
              <div className="mt-5 max-w-lg border border-white/[0.06] bg-white/[0.025] p-3">
                <p className="text-[11px] uppercase tracking-[0.18em] text-foreground/35">
                  Lampiran
                </p>
                {ticket.mediaType === "video" ? (
                  <video
                    src={ticket.mediaUrl}
                    controls
                    className="mt-3 aspect-video w-full bg-black"
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={ticket.mediaUrl}
                    alt="Lampiran WO"
                    className="mt-3 max-h-80 w-full object-contain"
                  />
                )}
                <a
                  href={ticket.mediaUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-3 inline-flex text-sm text-app-accent-ink hover:text-app-accent-ink"
                >
                  Buka file
                </a>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canApprove && ticket.status === "APPROVED" ? (
              <button
                type="button"
                disabled={isPendingAction}
                onClick={() => {
                  void runMutation(
                    () => {
                      if (!ticket.documentVersion) throw new Error("Versi WO belum tersedia. Muat ulang sebelum menyelesaikan pekerjaan.");
                      return markWoDone(ticket.woId, { operationKey: doneIntent.key({ id: ticket.woId, version: ticket.documentVersion }), expectedDocumentVersion: ticket.documentVersion });
                    },
                    "WO berhasil ditandai selesai.",
                  );
                }}
                className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-primary-foreground transition-colors hover:bg-white/90 disabled:opacity-50"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Tandai Selesai
              </button>
            ) : null}
          </div>
        </div>

        {message ? (
          <p className="mt-5 rounded-2xl border border-success/15 bg-success/[0.08] px-3 py-2 text-sm text-success">
            {message}
          </p>
        ) : null}
        {error ? (
          <p className="mt-5 rounded-2xl border border-destructive/15 bg-destructive/[0.08] px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {canApproveKd && isKdApprovalStatus ? (
          <div className="mt-5 border border-white/[0.06] bg-white/[0.025] p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
              Persetujuan KD Tujuan
            </p>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <label className="space-y-1.5">
                <span className="text-xs text-foreground/40">PIC</span>
                <input
                  value={approvePicId}
                  onChange={(event) => setApprovePicId(event.target.value)}
                  placeholder="SM-11.xxx"
                  className="h-10 w-full border border-white/[0.06] bg-white/[0.03] px-3 text-sm text-foreground outline-none focus:border-primary/30"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs text-foreground/40">Estimasi jam</span>
                <input
                  type="number"
                  min="0"
                  step="0.25"
                  value={approveEstimatedHours}
                  onChange={(event) =>
                    setApproveEstimatedHours(event.target.value)
                  }
                  className="h-10 w-full border border-white/[0.06] bg-white/[0.03] px-3 text-sm text-foreground outline-none focus:border-primary/30"
                />
              </label>
              <label className="space-y-1.5 md:col-span-2">
                <span className="text-xs text-foreground/40">Catatan</span>
                <textarea
                  value={approveNotes}
                  onChange={(event) => setApproveNotes(event.target.value)}
                  rows={2}
                  className="w-full border border-white/[0.06] bg-white/[0.03] px-3 py-2 text-sm text-foreground outline-none focus:border-primary/30"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={
                isPendingAction ||
                !approvePicId.trim() ||
                !Number(approveEstimatedHours)
              }
              onClick={() => {
                void runMutation(
                  () =>
                    approveWo(ticket.woId, {
                      picId: approvePicId.trim(),
                      estimatedHours: Number(approveEstimatedHours),
                      notes: approveNotes.trim() || null,
                    }),
                  "WO berhasil diapprove.",
                );
              }}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-success px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-primary-foreground transition-colors hover:bg-success/80 disabled:opacity-50"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Setujui WO
            </button>
          </div>
        ) : null}

        {canReject && isKdApprovalStatus ? (
          <div className="mt-5 rounded-3xl border border-white/[0.06] bg-white/[0.025] p-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
              Tolak WO
            </p>
            <textarea
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
              placeholder="Alasan penolakan..."
              className="mt-3 min-h-24 w-full rounded-3xl border border-white/[0.06] bg-white/[0.03] px-4 py-3 text-sm text-foreground outline-none transition-colors placeholder:text-foreground/15 focus:border-primary/30"
            />
            <button
              type="button"
              disabled={isPendingAction || !rejectReason.trim()}
              onClick={() => {
                void runMutation(
                  () => rejectWo(ticket.woId, { reason: rejectReason.trim() }),
                  "WO berhasil direject.",
                );
              }}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-destructive/90 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-foreground transition-colors hover:bg-destructive disabled:opacity-50"
            >
              <XCircle className="h-3.5 w-3.5" />
              Tolak
            </button>
          </div>
        ) : null}
      </section>

      <section className="overflow-hidden rounded-[28px] border border-white/[0.06] bg-card shadow-[0_0_0_1px_rgba(255,255,255,0.02)]">
        <div className="flex items-center gap-3 border-b border-white/[0.06] px-5 py-4">
          <Link2 className="h-4 w-4 text-app-accent-ink" />
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-app-accent-ink/70">
              Countdown Terkait
            </p>
            <p className="text-sm text-foreground/40">
              Countdown dicari dari relasi `sm_jobdesc_countdown.ref_taks_id =
              woId`.
            </p>
          </div>
        </div>

        <div className="divide-y divide-white/[0.04]">
          {linkedCountdowns.length === 0 ? (
            <div className="px-5 py-8 text-sm text-foreground/35">
              Belum ada countdown yang terhubung.
            </div>
          ) : (
            linkedCountdowns.map((row) => (
              <div
                key={row.coreId}
                className="grid grid-cols-[1fr_0.9fr_0.8fr_0.8fr] gap-3 px-5 py-4 text-sm text-foreground/75"
              >
                <Link
                  href={`/countdown/${row.coreId}`}
                  className="font-mono text-app-accent-ink transition-colors hover:text-app-accent-ink"
                >
                  {row.coreId}
                </Link>
                <span>{row.divisionName}</span>
                <span>{row.status}</span>
                <span className="text-foreground/35">
                  {fmtDateTime(row.createdAt)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
