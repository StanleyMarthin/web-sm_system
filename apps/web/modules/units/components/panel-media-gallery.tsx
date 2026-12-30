"use client";

import type { PanelMediaCollection, PanelMediaRecord, PanelMediaSource } from "@smsystem/contracts/panel-media";
import { Download, ExternalLink, Eye, RefreshCcw, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { GalleryUploadForm, type UploadFormValues } from "@/modules/gallery/components/forms/gallery-upload-form";
import { GalleryVideo } from "@/modules/gallery/components/gallery-video";
import { downloadGalleryPhoto, galleryDefaultCaption, galleryPhotoLabels, galleryPreviewUrl, isDriveUrl, isVideoUrl } from "@/modules/gallery/gallery-media";
import { fetchPanelMedia, savePanelMedia, type PanelMediaScope } from "@/shared/api/units/panel-media";
import { fmtDateTime } from "@/shared/format/humanize";

const sourceLabels: Record<PanelMediaSource, string> = {
  CATALOG: "Catalog", INITIAL: "Pendataan", JOBDESC: "Pengerjaan", VENDOR: "Vendor", SPF: "SPF",
};
const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 border border-border px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40";

export function PanelMediaGallery(props: (PanelMediaScope & { panelName?: string })) {
  const vendorId = "vendorId" in props ? props.vendorId : null;
  const unitId = "unitId" in props ? props.unitId : null;
  const panelId = "panelId" in props ? props.panelId : null;
  const [data, setData] = useState<PanelMediaCollection | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<PanelMediaSource | "ALL">("ALL");
  const [destinationId, setDestinationId] = useState("");
  const [preview, setPreview] = useState<PanelMediaRecord | null>(null);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setData(null);
    setError(null);
    setMessage(null);
    setPreview(null);
    const scope = vendorId ? { vendorId } : { unitId: unitId!, panelId: panelId! };
    void fetchPanelMedia(scope).then((result) => {
      if (active) setData(result);
    }).catch((failure) => {
      if (active) setError(failure instanceof Error ? failure.message : "Foto belum bisa dimuat.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [vendorId, unitId, panelId, revision]);
  const destinations = data?.destinations ?? [];
  const destination = destinations.find((item) => item.id === destinationId && item.canUpload)
    ?? destinations.find((item) => item.canUpload);
  const media = (data?.media ?? []).map((photo) => ({
    ...photo,
    caption: photo.caption?.trim() || (photo.source === "JOBDESC" && photo.photoType
      ? galleryDefaultCaption(destinations.find((item) => item.source === "JOBDESC" && item.sourceId === photo.sourceId)?.jobName ?? "", data?.panelName ?? "", photo.photoType)
      : photo.label),
  }));
  const visible = filter === "ALL" ? media : media.filter((photo) => photo.source === filter);

  async function upload(values: UploadFormValues & { file?: File; url?: string }) {
    if (!data || !destination || saving) return false;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await savePanelMedia({ unitId: data.unitId, panelId: data.panelId, destination, ...values });
      setFilter(destination.source);
      setMessage(`Dokumentasi ditambahkan ke ${sourceLabels[destination.source].toLowerCase()} yang dipilih.`);
      try {
        const scope = vendorId ? { vendorId } : { unitId: data.unitId, panelId: data.panelId! };
        setData(await fetchPanelMedia(scope));
      } catch {
        setError("Dokumentasi tersimpan, tetapi daftar belum diperbarui. Klik muat ulang.");
      }
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Foto belum bisa disimpan.");
      return false;
    } finally { setSaving(false); }
  }
  async function download(photo: PanelMediaRecord) {
    try {
      await downloadGalleryPhoto({ photoUrl: photo.url, photoId: photo.id });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Foto belum bisa diunduh.");
    }
  }
  function mediaPreview(photo: PanelMediaRecord) {
    const url = galleryPreviewUrl(photo.url);
    if (!url || failedUrls.includes(photo.url)) {
      return <span className="p-4 text-sm text-muted-foreground">Pratinjau belum tersedia. Pilih Buka foto.</span>;
    }
    return <img src={url} alt={photo.caption || photo.label} loading="lazy" referrerPolicy="no-referrer"
      onError={() => setFailedUrls((current) => current.includes(photo.url) ? current : [...current, photo.url])}
      className="h-full w-full object-contain" />;
  }
  return (
    <section className="space-y-4 text-foreground" aria-label="Foto dan video panel dan part">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">Foto &amp; video {props.panelName || data?.panelName || "vendor"}</h3>
          <p className="mt-1 text-sm text-muted-foreground">Dokumentasi dari proses yang terkait dengan panel / part ini.</p>
        </div>
        <div className="flex gap-2">
          {destination && (
            <GalleryUploadForm
              isUploading={saving} isDisabled={loading}
              defaultCaption={(type) => destination.source === "JOBDESC"
                ? galleryDefaultCaption(destination.jobName, destination.panelName, type)
                : destination.label.slice(0, 255)}
              showPhotoType={destination.source === "JOBDESC"}
              classifyDriveLink={destination.source === "VENDOR" || destination.source === "SPF"}
              submissionError={error} onSubmit={upload} onSubmitLink={upload}
            >
              <label className="block space-y-1 text-sm">
                <span>Simpan dokumentasi ke</span>
                <select aria-label="Simpan dokumentasi ke" value={destination.id} disabled={saving}
                  onChange={(event) => setDestinationId(event.target.value)}
                  className="min-h-11 w-full border border-border bg-background px-3 text-foreground focus-visible:outline-2 focus-visible:outline-primary">
                  {(Object.keys(sourceLabels) as PanelMediaSource[]).map((source) => (
                    <optgroup key={source} label={sourceLabels[source]}>
                      {destinations.filter((item) => item.source === source).map((item) => (
                        <option key={item.id} value={item.id} disabled={!item.canUpload}>
                          {item.label}{item.date ? ` · ${item.date.length === 10 ? item.date : fmtDateTime(item.date)}` : ""}{item.reason ? ` (${item.reason})` : ""}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <span className="block text-xs text-muted-foreground">Foto atau video akan tampil pada proses yang dipilih.</span>
              </label>
            </GalleryUploadForm>
          )}
          <button type="button" aria-label="Muat ulang dokumentasi panel" title="Muat ulang" disabled={loading || saving}
            onClick={() => setRevision((value) => value + 1)} className={`${buttonClass} w-11 px-0`}>
            <RefreshCcw className="h-4 w-4" />
          </button>
        </div>
      </div>
      {message && <p role="status" className="border border-border p-3 text-sm">{message}</p>}
      {error && <p role="alert" className="border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
      {data?.warnings.map((warning) => <p key={warning} role="status" className="border border-border p-3 text-sm text-muted-foreground">{warning}</p>)}
      {data && !destination && destinations.length > 0 && <p className="text-sm text-muted-foreground">
        Unggah tidak tersedia. {[...new Set(destinations.map((item) => item.reason).filter(Boolean))].join(" ")}
      </p>}
      {loading ? <p role="status" className="text-sm text-muted-foreground">Memuat foto dan video terkait...</p> : data && (
        <>
          {!vendorId && <div className="flex flex-wrap gap-2" aria-label="Sumber dokumentasi">
            <button type="button" aria-pressed={filter === "ALL"} onClick={() => setFilter("ALL")}
              className={`${buttonClass} ${filter === "ALL" ? "border-primary/40 text-app-accent-ink" : ""}`}>Semua ({media.length})</button>
            {(Object.keys(sourceLabels) as PanelMediaSource[]).filter(source => media.some(photo => photo.source === source)).map((source) => (
              <button key={source} type="button" aria-pressed={filter === source} onClick={() => setFilter(source)}
                className={`${buttonClass} ${filter === source ? "border-primary/40 text-app-accent-ink" : ""}`}>
                {sourceLabels[source]} ({media.filter((photo) => photo.source === source).length})
              </button>
            ))}
          </div>}
          {!visible.length && <p className="border border-dashed border-border p-6 text-center text-sm text-muted-foreground">Belum ada foto atau video pada pilihan ini.</p>}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {visible.map((photo) => (
              <article key={photo.id} className="min-w-0 border border-border bg-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3 text-xs text-muted-foreground">
                  <span>{sourceLabels[photo.source]}</span>
                  {photo.photoType && <span>{galleryPhotoLabels[photo.photoType]}</span>}
                </div>
                {photo.mediaType === "VIDEO" || isVideoUrl(photo.url) ? <GalleryVideo key={photo.url} url={photo.url} title={photo.caption || photo.label} className="aspect-video w-full bg-black object-contain" /> : (
                    <button type="button" aria-label={`Lihat dokumentasi ${photo.caption || photo.label}`} onClick={() => setPreview(photo)}
                    className="flex aspect-video w-full items-center justify-center bg-muted focus-visible:outline-2 focus-visible:outline-primary">
                    {mediaPreview(photo)}
                  </button>
                )}
                <div className="space-y-2 p-3">
                  <p className="break-words text-sm">{photo.caption || photo.label}</p>
                  <p className="break-words text-xs text-muted-foreground">{photo.label}{photo.date ? ` · ${fmtDateTime(photo.date)}` : ""}</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setPreview(photo)} className={buttonClass}><Eye className="h-4 w-4" /> Lihat</button>
                    {photo.canDownload && !isDriveUrl(photo.url) && <button type="button" onClick={() => void download(photo)} className={buttonClass}><Download className="h-4 w-4" /> Unduh</button>}
                    {photo.processUrl && <a href={photo.processUrl} className={buttonClass}><ExternalLink className="h-4 w-4" /> Buka proses</a>}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
      <Dialog.Root open={!!preview} onOpenChange={(open) => { if (!open) setPreview(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/70" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[90] max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-5xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-border bg-card p-4 text-foreground">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Dialog.Title className="break-words font-semibold">{preview?.caption || preview?.label || "Foto"}</Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-muted-foreground">{preview ? `${sourceLabels[preview.source]} · ${preview.label}` : ""}</Dialog.Description>
              </div>
              <Dialog.Close aria-label="Tutup dokumentasi" className={`${buttonClass} w-11 shrink-0 px-0`}><X className="h-4 w-4" /></Dialog.Close>
            </div>
            {preview && <>
              <div className="flex h-[65dvh] items-center justify-center bg-black">
                {preview.mediaType === "VIDEO" || isVideoUrl(preview.url) || isDriveUrl(preview.url) ? <GalleryVideo key={preview.url} url={preview.url} title={preview.caption || preview.label} className="h-full w-full object-contain" /> : mediaPreview(preview)}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <a href={preview.url} target="_blank" rel="noopener noreferrer" className={buttonClass}><ExternalLink className="h-4 w-4" /> Buka file</a>
                {preview.processUrl && <a href={preview.processUrl} className={buttonClass}>Buka proses</a>}
              </div>
            </>}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
