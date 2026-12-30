"use client";

import type { CountdownDetail } from "@smsystem/contracts/countdown";
import { ArrowLeft, Check, Clock3, Plus, RotateCcw, Scissors, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { DataGridStatusBadge } from "@/shared/datagrid/status-badge";
import { approveCountdownRevision } from "@/shared/api/countdown/countdown";
import { ActionButton } from "@/shared/ui/compact";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { resolveCountdownRevisionActions } from "../countdown-dialog";
import { CountdownGallery, CountdownInformation, CountdownNotes } from "./countdown-information";
import { formatCountdownRevisionStatus } from "../countdown-revision";
import {
  canReduceTargetForCountdownDetail,
  formatHoursAsHhmm,
  formatRevisionActor,
  formatRevisionCreatedAt,
  formatRevisionReferenceLabel,
  formatRevisionTypeLabel,
  formatSignedDeltaHhmm,
} from "../countdown-target-reduction";
import { CountdownRevisionRequestDialog } from "./countdown-revision-request-dialog";
import { CountdownTargetReductionDialog } from "./countdown-target-reduction-dialog";

interface CountdownDetailShellProps {
  countdown: CountdownDetail;
  userId: string;
  canRequestRevision?: boolean;
  canApproveRevision?: boolean;
  canApproveMoRevision?: boolean;
  canReduceTarget?: boolean;
  canCreatePlan?: boolean;
  canDownloadPhotos?: boolean;
}

function isActiveRevisionStatus(status: string | null | undefined) {
  return status === "REQUESTED" || status === "MO_REVIEW";
}

function revisionStatusTone(status: string | null | undefined) {
  if (status === "APPROVED") return "border-success/25 bg-success/10 text-success";
  if (status === "REJECTED") return "border-destructive/25 bg-destructive/10 text-destructive";
  if (status === "REQUESTED" || status === "MO_REVIEW") return "border-warning/30 bg-warning/15 text-warning";
  return "border-border bg-background text-muted-foreground dark:border-white/[0.08]";
}

export function CountdownDetailShell({
  countdown,
  canRequestRevision = false,
  canApproveRevision = false,
  canApproveMoRevision = false,
  canReduceTarget = false,
  canCreatePlan = false,
  canDownloadPhotos = false,
}: CountdownDetailShellProps) {
  const router = useRouter();
  const sweetAlert = useSweetAlert();
  const [revisionsExpanded, setRevisionsExpanded] = useState(false);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [targetReductionOpen, setTargetReductionOpen] = useState(false);
  const [isDecidingRevision, setIsDecidingRevision] = useState(false);
  useEffect(() => {
    const selectAnchor = () => {
      if (window.location.hash === "#revisi") setRevisionsExpanded(true);
    };
    selectAnchor();
    window.addEventListener("hashchange", selectAnchor);
    return () => window.removeEventListener("hashchange", selectAnchor);
  }, [countdown.countdownId]);
  const revisionActions = resolveCountdownRevisionActions({
    status: countdown.status,
    extensionRequestStatus: countdown.extensionRequestStatus ?? null,
    canRequestRevision,
    canApproveRevision,
    canApproveMoRevision,
  });
  const canReduceTargetAction = canReduceTargetForCountdownDetail({
    status: countdown.status,
    extensionRequestStatus: countdown.extensionRequestStatus ?? null,
    canReduceTarget,
  });
  const revisionHistory = countdown.revisionHistory ?? [];
  const approvalRole = revisionActions.canApprove ? "KP" : revisionActions.canApproveMo ? "MO" : null;
  const hasActiveRevision = isActiveRevisionStatus(countdown.extensionRequestStatus);
  const history = [...countdown.details].sort((a, b) => b.workDate.localeCompare(a.workDate) || a.startTime.localeCompare(b.startTime));
  const progress = Math.min(100, Math.max(0, countdown.actualProgressPercent));
  async function handleRevisionDecision(isApproved: boolean) {
    const hours = countdown.requestedExtensionHours ?? 0;
    const deadline = countdown.requestedDeadline ?? countdown.deadlineDate ?? "";
    const confirmed = await sweetAlert.confirm({
      title: isApproved ? `Setujui revisi sebagai ${approvalRole}?` : `Tolak revisi sebagai ${approvalRole}?`,
      description: isApproved ? `${hours} jam dengan deadline ${deadline}.` : "Pengajuan akan dikembalikan sebagai ditolak.",
      tone: isApproved ? "info" : "warning",
      confirmLabel: isApproved ? "Setujui" : "Tolak",
    });
    if (!confirmed) return;
    setIsDecidingRevision(true);
    try {
      const result = await approveCountdownRevision(countdown.countdownId, {
        isApproved,
        approvedHours: hours,
        approvedDeadline: deadline,
      });
      if (!result.success) return sweetAlert.notifyError("Persetujuan gagal", result.message);
      sweetAlert.notifySuccess("Berhasil", isApproved ? "Revisi disetujui." : "Revisi ditolak.");
      router.refresh();
    } catch {
      sweetAlert.notifyError("Persetujuan gagal", "Layanan countdown tidak dapat dihubungi.");
    } finally {
      setIsDecidingRevision(false);
    }
  }

  return (
    <div className="min-w-0 space-y-5">
      <header className="space-y-3">
        <Link href={`/units/${encodeURIComponent(countdown.carId)}?tab=countdown`} className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />Units / Countdown / Detail pekerjaan
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-2">
            <h1 className="whitespace-pre-wrap break-words text-2xl font-semibold text-foreground">{countdown.jobTypeName || "Detail Countdown"}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
              <DataGridStatusBadge value={humanizeCodeLabel(countdown.status)} />
              <p className="break-words">{[countdown.unitName, countdown.panelName, countdown.picName ? `PIC: ${countdown.picName}` : null].filter(Boolean).join(" · ")}</p>
            </div>
          </div>
          {canCreatePlan && !["DONE", "QC_READY"].includes(countdown.status) && countdown.remainingHours > 0 ? <Link className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-4 font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-primary" href={`/job-plan?${new URLSearchParams({ coreId: countdown.countdownId, replan: "1", create: "1" })}`}><Plus className="h-4 w-4" aria-hidden="true" />Plan</Link> : null}
        </div>
      </header>
      {sweetAlert.alertElement}
      <main className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)]">
        <div className="min-w-0 space-y-4">
          <section aria-label="Waktu pengerjaan" className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="flex items-center gap-2 font-semibold"><Clock3 className="h-5 w-5 text-primary" aria-hidden="true" />Waktu pengerjaan</h2>
              <div className="flex flex-wrap gap-2">
                {revisionActions.canRequest ? <ActionButton className="min-h-11" sentenceCase onClick={() => setRevisionOpen(true)}><RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />Ajukan tambahan waktu</ActionButton> : hasActiveRevision ? <span className={`inline-flex min-h-11 items-center border px-3 text-sm ${revisionStatusTone(countdown.extensionRequestStatus)}`}>Menunggu keputusan</span> : null}
            {canReduceTargetAction ? (
              <ActionButton className="min-h-11" sentenceCase onClick={() => setTargetReductionOpen(true)}>
                <Scissors className="h-3.5 w-3.5" />Pangkas target
              </ActionButton>
            ) : null}
            {approvalRole ? (
              <>
                <ActionButton className="min-h-11" sentenceCase variant="success" disabled={isDecidingRevision} onClick={() => void handleRevisionDecision(true)}>
                  <Check className="h-3.5 w-3.5" />Setujui ({approvalRole})
                </ActionButton>
                <ActionButton className="min-h-11" sentenceCase variant="danger" disabled={isDecidingRevision} onClick={() => void handleRevisionDecision(false)}>
                  <X className="h-3.5 w-3.5" />Tolak ({approvalRole})
                </ActionButton>
              </>
            ) : null}

              </div>
            </div>
            <div className="my-5 flex flex-wrap items-end justify-between gap-3">
              <div><p className="text-sm text-muted-foreground">Sisa jam · jam:menit</p><p className="mt-1 font-mono text-5xl font-semibold tabular-nums">{formatHoursAsHhmm(countdown.remainingHours)}</p></div>
              <DataGridStatusBadge value={humanizeCodeLabel(countdown.status)} />
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Progres pekerjaan" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
              <div className="h-full rounded-full bg-primary" style={{ width: `${progress}%` }} />
            </div>
            <div className="mt-3 flex flex-wrap justify-between gap-2 text-sm text-muted-foreground">
              <p>Progres {Math.round(countdown.actualProgressPercent)}%</p><p className="tabular-nums">Jam aktual {formatHoursAsHhmm(countdown.totalActualHours)} dari {formatHoursAsHhmm(countdown.targetHoursRevised)}</p>
            </div>
            {countdown.isOverdue ? <p className="mt-2 text-sm text-destructive">Terlambat</p> : null}
            <dl className="mt-4 grid grid-cols-2 gap-2 border-t border-border pt-4 sm:grid-cols-3 xl:grid-cols-5">
              {[["Target awal", countdown.targetHoursInitial], ["Tambahan waktu", countdown.timeExtensionHours], ["Pengurangan waktu", countdown.timeReductionHours ?? 0], ["Target berlaku", countdown.targetHoursRevised], ["Kelebihan waktu", countdown.overrunHours ?? 0]].map(([label, hours]) => <div key={label} className={`min-w-0 rounded-lg p-3 ${label === "Target berlaku" ? "bg-primary/10 text-app-accent-ink" : "bg-muted/50"}`}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-2 font-mono text-lg font-semibold tabular-nums">{formatHoursAsHhmm(Number(hours))}</dd></div>)}
            </dl>
          </section>
          <CountdownGallery key={countdown.countdownId} countdown={countdown} canDownloadPhotos={canDownloadPhotos} />
        </div>
        <aside className="min-w-0 space-y-4">
          <section aria-label="Detail pekerjaan" className="rounded-xl border border-border bg-card p-4 sm:p-5">
            <h2 className="mb-3 border-b border-border pb-3 font-semibold">Detail pekerjaan</h2>
            <CountdownInformation countdown={countdown} embedded />
          </section>
          <section aria-label="Catatan Countdown" className="rounded-xl border border-border bg-card p-4 sm:p-5"><h2 className="mb-4 font-semibold">Catatan</h2><CountdownNotes countdown={countdown} /></section>
        </aside>
      </main>
      <section id="riwayat-pekerjaan" className="min-w-0 scroll-mt-4 rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Riwayat pekerjaan Countdown">
        <h2 className="mb-4 font-semibold">Riwayat pekerjaan{history.length ? ` · ${history.length}` : ""}</h2>
        {!history.length ? <p className="text-sm text-muted-foreground">Belum ada pemakaian jam yang tercatat pada Countdown ini.</p> : <div className="overflow-x-auto rounded-lg border border-border"><table className="w-full text-left text-sm">
          <thead className="bg-muted/50"><tr>{["Tanggal", "PIC / Grade", "Mulai", "Selesai", "Durasi bersih", "Total jam pengerjaan", "Progres", "Status", "Instruksi", "Catatan harian"].map(label => <th key={label} scope="col" className="whitespace-nowrap p-3 font-medium">{label}</th>)}</tr></thead>
          <tbody>{history.map(entry => <tr key={entry.detailId} className="border-t border-border align-top">
            <td className="whitespace-nowrap p-3">{entry.workDate}</td>
            <td className="min-w-32 p-3"><p>{entry.employeeName}</p>{entry.employeeGrade || (entry.employeeRole && entry.employeeRole !== "OP_WORK") ? <p className="mt-1 text-muted-foreground">{entry.employeeGrade || entry.employeeRole}</p> : null}</td>
            <td className="whitespace-nowrap p-3 tabular-nums">{entry.startTime || "-"}</td><td className="whitespace-nowrap p-3 tabular-nums">{entry.finishTime || "-"}</td>
            <td className="p-3 tabular-nums">{entry.rawDurationHours == null ? "-" : formatHoursAsHhmm(entry.rawDurationHours)}</td>
            <td className="p-3 tabular-nums">{entry.billedHours == null ? "Belum ditentukan" : formatHoursAsHhmm(entry.billedHours)}</td>
            <td className="p-3 tabular-nums">{entry.progressPercent}%</td><td className="p-3"><DataGridStatusBadge value={humanizeCodeLabel(entry.taskStatus)} /></td>
            <td className="min-w-48 whitespace-pre-wrap break-words p-3">{entry.instruction || "-"}</td>
            <td className="min-w-48 whitespace-pre-wrap break-words p-3">{entry.dailyNotes || entry.planNotes || "-"}{entry.dailyNotes && entry.planNotes && entry.dailyNotes !== entry.planNotes ? <p className="mt-2 text-xs text-muted-foreground">Alasan Plan: {entry.planNotes}</p> : null}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>
      <details id="revisi" open={revisionsExpanded} onToggle={event => setRevisionsExpanded(event.currentTarget.open)} className="min-w-0 scroll-mt-4 rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Revisi dan perubahan target">
        <summary className="min-h-11 cursor-pointer py-2 font-semibold focus-visible:outline-2 focus-visible:outline-primary">Riwayat perubahan target{revisionHistory.length ? ` · ${revisionHistory.length}` : ""}</summary>
        <div className="pt-3">{revisionHistory.length > 0 ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
                  <thead className="bg-muted"><tr>{["Waktu / oleh", "Perubahan target", "Alasan / sumber", "Status"].map(label => <th key={label} scope="col" className="p-3 font-medium">{label}</th>)}</tr></thead>
                  <tbody>{revisionHistory.map(entry => <tr key={entry.revisionId} className="border-t border-border align-top">
                    <td className="p-3"><p>{formatRevisionCreatedAt(entry.createdAt)}</p><p className="mt-1 text-muted-foreground">{formatRevisionActor(entry)}</p></td>
                    <td className="p-3"><p>{formatRevisionTypeLabel(entry.revisionType)}</p><p className="mt-1 tabular-nums">{entry.oldTargetHours == null ? "-" : formatHoursAsHhmm(entry.oldTargetHours)} → {entry.newTargetHours == null ? "-" : formatHoursAsHhmm(entry.newTargetHours)}</p><p className="mt-1 tabular-nums text-muted-foreground">{formatSignedDeltaHhmm(entry.deltaHours)}</p></td>
                    <td className="min-w-40 whitespace-pre-wrap break-words p-3"><p>{entry.reasonDetail || "-"}</p><p className="mt-1 text-muted-foreground">{formatRevisionReferenceLabel(entry.referenceType)}</p></td>
                    <td className="p-3"><DataGridStatusBadge value={formatCountdownRevisionStatus(entry.status)} /></td>
                  </tr>)}</tbody>
                </table></div> : <p className="text-sm text-muted-foreground">Belum ada riwayat revisi atau pemangkasan target.</p>}</div>
      </details>
      <CountdownRevisionRequestDialog
        open={revisionOpen}
        countdown={countdown}
        onClose={() => setRevisionOpen(false)}
        onSubmitted={() => router.refresh()}
        onNotifyError={(title, message) => sweetAlert.notifyError(title, message)}
        onNotifySuccess={(title, message) => sweetAlert.notifySuccess(title, message)}
      />

      <CountdownTargetReductionDialog
        open={targetReductionOpen}
        countdown={countdown}
        onClose={() => setTargetReductionOpen(false)}
        onSaved={(_reduction, message) => {
          sweetAlert.notifySuccess("Berhasil", message);
        }}
        onRefresh={() => router.refresh()}
      />
    </div>
  );
}
