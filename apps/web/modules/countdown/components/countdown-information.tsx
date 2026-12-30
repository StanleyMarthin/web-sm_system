"use client";

import type { CountdownDetail } from "@smsystem/contracts/countdown";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { downloadGalleryPhoto, isDriveUrl } from "@/modules/gallery/gallery-media";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { formatHoursAsHhmm } from "../countdown-target-reduction";
import { formatCountdownRevisionStatus } from "../countdown-revision";
import { resolveCountdownPhotoUrl } from "../countdown-dialog";

export function CountdownInformation({ countdown, compact = false, embedded = false }: { countdown: CountdownDetail; compact?: boolean; embedded?: boolean }) {
  const progress = Math.min(100, Math.max(0, countdown.actualProgressPercent));
  const fields: Array<[string, string | null | undefined]> = [
    ["Unit", countdown.unitName], ["Pemilik", countdown.customerName],
    ["Komponen", countdown.componentName], ["Bagian", countdown.sectionName],
    ["Panel / part", countdown.panelName], ["Jenis pekerjaan", countdown.jobTypeName],
    ["Divisi", countdown.divisionName], ["PIC", countdown.picName],
    ["KP", countdown.kpName], ["KD", countdown.kdName],
    ["Grade", countdown.requiredGrade], ["Kategori", humanizeCodeLabel(countdown.taskCategory)],
    ["Tanggal mulai", countdown.startDate], ["Batas selesai", countdown.deadlineDate],
  ];
  const hours = (compact ? [
    ["Target awal", countdown.targetHoursInitial], ["Target berlaku", countdown.targetHoursRevised],
    ["Jam aktual", countdown.totalActualHours], ["Sisa jam", countdown.remainingHours],
  ] : [
    ["Target awal", countdown.targetHoursInitial], ["Tambahan waktu", countdown.timeExtensionHours],
    ["Pengurangan waktu", countdown.timeReductionHours ?? 0], ["Target berlaku", countdown.targetHoursRevised],
    ["Jam aktual", countdown.totalActualHours], ["Sisa jam", countdown.remainingHours],
    ["Kelebihan waktu", countdown.overrunHours ?? 0],
  ]) as Array<[string, number]>;
  const visibleFields = fields.filter(([, value]) => value?.trim());
  const renderField = ([label, value]: [string, string | null | undefined]) => <div key={label} className={embedded ? "grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 py-2" : "min-w-0 border-b border-border py-2"}>
    <dt className="text-muted-foreground">{label}</dt><dd className={`${embedded ? "" : "mt-1 "}whitespace-pre-wrap break-words font-medium`}>{value?.trim() || "Belum ditentukan"}</dd>
  </div>;
  return <section className="min-w-0 space-y-3 text-sm text-foreground" aria-label="Informasi Countdown">
    {!embedded ? <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className="border border-border px-3 py-2 font-medium">{humanizeCodeLabel(countdown.status)}</span>
      <span className="font-medium tabular-nums">Progres {Math.round(progress)}%</span>
    </div>
    <div className="h-2 overflow-hidden bg-muted" role="progressbar" aria-label="Progres pekerjaan" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
      <div className="h-full bg-primary" style={{ width: `${progress}%` }} />
    </div>
    </> : null}
    {compact ? <div className="space-y-1">
      <p className="break-words font-medium">{countdown.unitName || "Unit belum ditentukan"}{countdown.panelName ? ` · ${countdown.panelName}` : ""}</p>
      <p className="break-words text-muted-foreground">{[countdown.divisionName, countdown.picName ? `PIC: ${countdown.picName}` : null].filter(Boolean).join(" · ") || "PIC belum ditentukan"}</p>
    </div> : <dl className={embedded ? "space-y-1" : "grid gap-x-6 sm:grid-cols-2"}>
      {visibleFields.map(renderField)}
    </dl>}
    {!embedded ? <section aria-label="Jam kerja Countdown" className="space-y-2">
      <h3 className="font-semibold">Jam kerja <span className="font-normal text-muted-foreground">(jam:menit)</span></h3>
      <dl className={`grid grid-cols-2 gap-x-6 ${compact ? "sm:grid-cols-4" : ""}`}>
        {hours.map(([label, value]) => <div key={label} className="flex min-w-0 flex-wrap justify-between gap-x-3 border-b border-border py-3">
          <dt className="text-muted-foreground">{label}</dt><dd className="font-semibold tabular-nums">{formatHoursAsHhmm(value)}</dd>
        </div>)}
      </dl>
    </section> : null}
    {!embedded ? <CountdownNotes countdown={countdown} /> : null}
    {!compact && countdown.extensionRequestStatus ? <section className="space-y-2 border-t border-border pt-4" aria-label="Pengajuan revisi">
      <h3 className="font-semibold">Pengajuan revisi · {formatCountdownRevisionStatus(countdown.extensionRequestStatus)}</h3>
      <p>Tambahan yang diajukan: <span className="tabular-nums">{formatHoursAsHhmm(countdown.requestedExtensionHours)}</span></p>
      <p>Batas selesai yang diajukan: {countdown.requestedDeadline || "Belum ditentukan"}</p>
      {countdown.revisionReason ? <p className="whitespace-pre-wrap break-words">{countdown.revisionReason}</p> : null}
    </section> : null}
  </section>;
}

export function CountdownNotes({ countdown }: { countdown: CountdownDetail }) {
  const descriptions = [["Temuan awal", countdown.temuanAwal], ["Keterangan pekerjaan", countdown.workDescription], ["Catatan anggota", countdown.keterangan ?? countdown.note]];
  return <div className="space-y-4"><dl className="space-y-4 text-sm">{descriptions.map(([label, value]) => <div key={label}><dt className="font-semibold">{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{value?.trim() || "Belum ada keterangan."}</dd></div>)}</dl>{countdown.workSteps?.length ? <section aria-label="Langkah pengerjaan" className="text-sm"><h3 className="font-semibold">Langkah pengerjaan</h3><ol className="mt-2 list-decimal space-y-2 pl-5">{[...countdown.workSteps].sort((a, b) => a.position - b.position).map(step => <li key={step.stepId} className="whitespace-pre-wrap break-words">{step.instruction}</li>)}</ol></section> : null}</div>;
}

const photoLabels = { BEFORE: "Sebelum", PROCESS: "Pengerjaan", AFTER: "Sesudah", DEFECT: "Temuan" };
const buttonClass = "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50";

export function CountdownGallery({ countdown, canDownloadPhotos = false }: { countdown: CountdownDetail; canDownloadPhotos?: boolean }) {
  const photos = [...new Map(countdown.details.flatMap(entry => entry.photos.map(photo => ({ ...photo, workDate: entry.workDate, employeeName: entry.employeeName }))).map(photo => [photo.photoId, photo])).values()];
  const [selected, setSelected] = useState<number | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const active = selected === null ? null : photos[selected];
  const url = active ? resolveCountdownPhotoUrl(active.url) : null;
  const markFailed = (source: string) => setFailed(current => current.includes(source) ? current : [...current, source]);
  async function download() {
    if (!canDownloadPhotos || !active || !url || downloading) return;
    setDownloading(true); setDownloadError(null);
    try {
      await downloadGalleryPhoto({ photoId: active.photoId, photoUrl: new URL(isDriveUrl(active.url) ? url : active.url, window.location.origin).href });
    } catch {
      setDownloadError("Foto belum bisa diunduh. Coba lagi.");
    } finally { setDownloading(false); }
  }
  return <Dialog.Root open={selected !== null} onOpenChange={open => { if (!open) setSelected(null); }}>
    <section aria-label="Dokumentasi Countdown" className="min-w-0 rounded-xl border border-border bg-card p-4 text-sm sm:p-5">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Dokumentasi pekerjaan</h2><span className="text-muted-foreground">{photos.length} foto</span></header>
      {!photos.length ? <p className="text-muted-foreground">Belum ada foto yang tercatat untuk pekerjaan ini.</p> : <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {photos.map((photo, index) => {
          const preview = resolveCountdownPhotoUrl(photo.url);
          return <button key={photo.photoId} type="button" aria-haspopup="dialog" aria-label={`Lihat foto ${index + 1}: ${photoLabels[photo.type]}`} onClick={event => { trigger.current = event.currentTarget; setSelected(index); setDownloadError(null); }} className="min-w-0 overflow-hidden rounded-lg border border-border bg-muted/30 text-left hover:border-primary focus-visible:outline-2 focus-visible:outline-primary">
            {preview && !failed.includes(photo.url) ? <img src={preview} alt={photo.caption || `Dokumentasi ${photoLabels[photo.type]}`} loading="lazy" referrerPolicy="no-referrer" onError={() => markFailed(photo.url)} className="aspect-[4/3] w-full object-cover" /> : <span className="flex aspect-[4/3] items-center justify-center p-2 text-center text-xs text-muted-foreground">Foto belum dapat ditampilkan.</span>}
            <span className="flex min-h-11 flex-wrap items-center justify-between gap-1 p-2"><span className="font-medium">{photoLabels[photo.type]}</span><span className="tabular-nums text-muted-foreground">{String(index + 1).padStart(2, "0")}</span></span>
          </button>;
        })}
      </div>}
    </section>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/75" />
      <Dialog.Content aria-describedby="countdown-photo-description" onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }} className="fixed left-1/2 top-1/2 z-[71] flex max-h-[94svh] w-[calc(100%-1.5rem)] max-w-5xl -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-card p-3 text-foreground shadow-xl sm:p-5">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
          <div><Dialog.Title className="text-xl font-semibold">Detail foto</Dialog.Title><Dialog.Description id="countdown-photo-description" className="mt-1 text-sm text-muted-foreground">Dokumentasi pekerjaan</Dialog.Description></div>
          <div className="flex flex-wrap gap-2"><Dialog.Close asChild><button type="button" className={buttonClass}>Kembali ke galeri</button></Dialog.Close>{canDownloadPhotos ? <button type="button" className={buttonClass} disabled={!url || downloading} onClick={() => void download()}>{downloading ? "Mengunduh…" : "Unduh foto"}</button> : null}</div>
        </header>
        {downloadError ? <p role="alert" className="text-sm text-destructive">{downloadError}</p> : null}
        <div className="flex min-h-32 items-center justify-center rounded-lg border border-border bg-background">
          {active && url && !failed.includes(active.url) ? <img key={active.photoId} src={url} alt={active.caption || `Dokumentasi ${photoLabels[active.type]}`} referrerPolicy="no-referrer" onError={() => markFailed(active.url)} className="max-h-[60svh] w-full object-contain" /> : <div role="status" className="space-y-3 p-6 text-center text-sm"><p>Foto belum dapat ditampilkan.</p>{url && active ? <button type="button" className={buttonClass} onClick={() => setFailed(current => current.filter(item => item !== active.url))}>Coba lagi</button> : <p className="text-muted-foreground">Alamat foto tidak valid.</p>}</div>}
        </div>
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3">
          <button type="button" aria-label="Foto sebelumnya" disabled={selected === null || selected === 0 || downloading} className={buttonClass} onClick={() => { setSelected(current => current === null ? null : Math.max(0, current - 1)); setDownloadError(null); }}><ChevronLeft aria-hidden="true" className="h-4 w-4" />Sebelumnya</button>
          <div className="min-w-0 flex-1 text-center text-sm" aria-live="polite"><p className="font-semibold">Foto {selected === null ? 0 : selected + 1} dari {photos.length}</p>{active ? <><p className="mt-1 text-muted-foreground">{photoLabels[active.type]} · {active.workDate}</p>{active.caption ? <p className="mt-1 whitespace-pre-wrap break-words">{active.caption}</p> : null}<p className="mt-1 text-muted-foreground">{active.uploader || active.employeeName}</p></> : null}</div>
          <button type="button" aria-label="Foto berikutnya" disabled={selected === null || selected >= photos.length - 1 || downloading} className={buttonClass} onClick={() => { setSelected(current => current === null ? null : Math.min(photos.length - 1, current + 1)); setDownloadError(null); }}>Berikutnya<ChevronRight aria-hidden="true" className="h-4 w-4" /></button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
