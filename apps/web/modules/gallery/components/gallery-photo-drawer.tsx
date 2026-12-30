"use client";

import type {
  GalleryPhotoRecord,
  GalleryPhotoType,
} from "@smsystem/contracts/gallery";
import {
  Download,
  ExternalLink,
  Eye,
  Pencil,
  RefreshCcw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  createGalleryPhoto,
  deleteGalleryPhoto,
  fetchGalleryPhotos,
  uploadGalleryFile,
  updateGalleryPhoto,
} from "@/shared/api/gallery/gallery";
import { fmtDateTime } from "@/shared/format/humanize";
import { DataGridStatusBadge } from "@/shared/datagrid/status-badge";
import {
  downloadGalleryPhoto,
  galleryDefaultCaption,
  galleryPreviewUrl,
  galleryPhotoLabels,
  galleryTextClass,
  isDriveUrl,
  isVideoUrl,
  validateGalleryFile,
} from "../gallery-media";
import {
  GalleryUploadForm,
  type UploadFormValues,
} from "./forms/gallery-upload-form";
import {
  GalleryPhotoEditForm,
  type EditFormValues,
} from "./forms/gallery-photo-edit-form";
import { GalleryVideo } from "./gallery-video";

interface GalleryPhotoDrawerProps {
  actualId: string | null;
  isOpen: boolean;
  canManagePhotos: boolean;
  canDownloadPhotos: boolean;
  onClose: () => void;
}
const actionClass =
  "inline-flex min-h-11 items-center justify-center gap-2 border border-border px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";

export function GalleryPhotoDrawer({
  actualId,
  isOpen,
  canManagePhotos,
  canDownloadPhotos,
  onClose,
}: GalleryPhotoDrawerProps) {
  const router = useRouter();
  const replaceInput = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [detail, setDetail] =
    useState<Awaited<ReturnType<typeof fetchGalleryPhotos>>["payload"]>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<GalleryPhotoRecord | null>(null);
  const [failedDriveUrls, setFailedDriveUrls] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<GalleryPhotoRecord | null>(null);
  const [replacing, setReplacing] = useState<GalleryPhotoRecord | null>(null);
  useEffect(() => {
    if (!isOpen || !actualId) return;
    let active = true;
    void fetchGalleryPhotos("", actualId).then((result) => {
      if (!active) return;
      setDetail(result.payload);
      setError(
        result.payload
          ? null
          : "Foto aktual belum bisa dimuat. Coba muat ulang.",
      );
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [actualId, isOpen, revision]);

  async function refresh() {
    const result = await fetchGalleryPhotos("", actualId!);
    if (!result.payload)
      throw new Error(
        "Perubahan tersimpan, tetapi foto belum bisa dimuat ulang. Klik muat ulang.",
      );
    setDetail(result.payload);
    router.refresh();
  }
  async function run(action: () => Promise<void>, success: string) {
    if (busy) return false;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await action();
      setMessage(success);
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Perubahan belum bisa disimpan. Coba lagi.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  const resolvedActualId = detail?.data.actual.actualId ?? actualId;
  async function upload(file: File, photoType: GalleryPhotoType) {
    validateGalleryFile(file);
    const ticket = await uploadGalleryFile({
      actualId: resolvedActualId!,
      photoType,
      file,
    });
    if (!ticket.success) throw new Error(ticket.message);
    return ticket.result.publicUrl;
  }
  async function addPhoto(
    data: UploadFormValues & { file?: File; url?: string },
  ) {
    return run(async () => {
      const photoUrl = data.file
        ? await upload(data.file, data.photoType)
        : data.url!;
      const result = await createGalleryPhoto({
        actualId: resolvedActualId!,
        photoType: data.photoType,
        photoUrl,
        caption: data.caption?.trim() || null,
      });
      if (!result.success) throw new Error(result.message);
      await refresh();
    }, "Media ditambahkan.");
  }
  async function savePhoto(photoId: string, values: EditFormValues) {
    const saved = await run(async () => {
      const result = await updateGalleryPhoto(photoId, {
        photoType: values.photoType,
        caption: values.caption?.trim() || null,
      });
      if (!result.success) throw new Error(result.message);
      await refresh();
    }, "Keterangan foto disimpan.");
    if (saved) setEditing(null);
  }
  async function replacePhoto(file: File) {
    if (!replacing) return;
    const saved = await run(async () => {
      const photoUrl = await upload(file, replacing.photoType);
      const result = await updateGalleryPhoto(replacing.photoId, { photoUrl });
      if (!result.success) throw new Error(result.message);
      await refresh();
    }, "File foto diganti.");
    if (saved) setReplacing(null);
  }
  async function removePhoto() {
    if (!deleting) return;
    const photoId = deleting.photoId;
    const saved = await run(async () => {
      const result = await deleteGalleryPhoto(photoId);
      if (!result.success) throw new Error(result.message);
      await refresh();
      setSelected((current) => current.filter((id) => id !== photoId));
    }, "Foto dihapus dari aktual ini.");
    if (saved) setDeleting(null);
  }
  async function download(photos: GalleryPhotoRecord[]) {
    await run(async () => {
      for (const photo of photos) await downloadGalleryPhoto(photo);
    }, "Unduhan dimulai.");
  }
  const actual = detail?.data.actual;
  const photos = (detail?.data.photos ?? []).map((photo) => ({
    ...photo,
    caption: photo.caption?.trim() || galleryDefaultCaption(
      actual?.jobName ?? "",
      actual?.panelName ?? "",
      photo.photoType,
    ),
  }));
  const selectedPhotos = photos.filter(
    (photo) => selected.includes(photo.photoId) && !isDriveUrl(photo.photoUrl),
  );
  const show = (photo: GalleryPhotoRecord) => {
    if (
      isDriveUrl(photo.photoUrl) &&
      (!galleryPreviewUrl(photo.photoUrl) ||
        failedDriveUrls.includes(photo.photoUrl))
    )
      window.open(photo.photoUrl, "_blank", "noopener,noreferrer");
    else setPreview(photo);
  };
  const failDrivePreview = (url: string) => {
    if (isDriveUrl(url))
      setFailedDriveUrls((current) =>
        current.includes(url) ? current : [...current, url],
      );
  };
  return (
    <Dialog.Root
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          onOpenAutoFocus={() => {
            opener.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
          }}
          onCloseAutoFocus={(event) => {
            if (opener.current?.isConnected) {
              event.preventDefault();
              opener.current.focus();
            }
          }}
          aria-describedby="gallery-actual-description"
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-5xl flex-col border-l border-border bg-card text-foreground focus:outline-none"
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border p-4">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-semibold">
                {actual?.unitName ?? "Foto aktual"}
              </Dialog.Title>
              <Dialog.Description
                id="gallery-actual-description"
                className={`mt-1 text-muted-foreground ${galleryTextClass(actual ? [actual.panelName, actual.partName, actual.jobName].join(" · ") : null)}`}
              >
                {actual
                  ? [actual.panelName, actual.partName, actual.jobName]
                      .filter((value) => value && value !== "-")
                      .join(" · ")
                  : "Dokumentasi pekerjaan"}
              </Dialog.Description>
              {actual && (
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                  <span>{actual.workDate}</span>
                  <span>{actual.divisionName}</span>
                  <span>{actual.employeeName}</span>
                  <DataGridStatusBadge value={actual.actualStatus} />
                </div>
              )}
            </div>
            <Dialog.Close
              disabled={busy}
              aria-label="Tutup gallery"
              className={`${actionClass} w-11 shrink-0 px-0`}
            >
              <X className="h-4 w-4" />
            </Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            {error && (
              <p
                role="alert"
                className="border border-destructive/40 p-3 text-sm text-destructive"
              >
                {error}
              </p>
            )}
            {message && (
              <p
                role="status"
                className="border border-border p-3 text-sm text-foreground"
              >
                {message}
              </p>
            )}
            {loading && (
              <p role="status" className="text-sm text-muted-foreground">
                Memuat foto aktual...
              </p>
            )}
            {actual?.jobDescription && (
              <p className="whitespace-pre-wrap break-words text-sm">{actual.jobDescription}</p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="mr-2 text-sm font-semibold">
                  Media ({photos.length})
                </h3>
                {actual && canManagePhotos && actual.canUploadPhotos && (
                  <GalleryUploadForm
                    key={actual.actualId}
                    isUploading={busy}
                    isDisabled={actual.submittedToLedger}
                    defaultCaption={(type) => galleryDefaultCaption(actual.jobName, actual.panelName, type)}
                    submissionError={error}
                    onSubmit={addPhoto}
                    onSubmitLink={addPhoto}
                  />
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {canDownloadPhotos && (
                  <button
                    type="button"
                    disabled={busy || !selectedPhotos.length}
                    onClick={() => void download(selectedPhotos)}
                    className={actionClass}
                  >
                    <Download className="h-4 w-4" />
                    Unduh pilihan ({selectedPhotos.length})
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Muat ulang foto"
                  disabled={busy}
                  onClick={() => {
                    setLoading(true);
                    setRevision((value) => value + 1);
                  }}
                  className={`${actionClass} w-11 px-0`}
                >
                  <RefreshCcw className="h-4 w-4" />
                </button>
              </div>
            </div>
            {actual?.submittedToLedger && (
              <p className="text-sm text-muted-foreground">
                Foto sudah masuk rekapan. Tetap dapat dilihat dan diunduh.
              </p>
            )}
            {actual?.recordSource === "RUNTIME" && (
              <p className="text-sm text-muted-foreground">
                Foto pekerjaan ini dapat dilihat dan diunduh.
              </p>
            )}
            {!loading && actual && !photos.length && (
              <p className="border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                Belum ada foto pada aktual ini.
                {canManagePhotos && actual.canUploadPhotos && !actual.submittedToLedger
                  ? " Klik Tambah media untuk mengunggah foto."
                  : ""}
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {photos.map((photo, index) => {
                const canEdit =
                  canManagePhotos &&
                  !actual?.submittedToLedger &&
                  photo.canEdit;
                const canDelete =
                  canManagePhotos &&
                  !actual?.submittedToLedger &&
                  photo.canDelete;
                return (
                  <article
                    key={photo.photoId}
                    className="min-w-0 border border-border bg-background"
                  >
                    <div className="flex min-h-11 items-center justify-between gap-2 border-b border-border px-3 text-sm">
                      <span>{galleryPhotoLabels[photo.photoType]}</span>
                      {canDownloadPhotos && !isDriveUrl(photo.photoUrl) && (
                        <label className="flex min-h-11 items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label={`Pilih foto ${index + 1}`}
                            checked={selected.includes(photo.photoId)}
                            onChange={(event) =>
                              setSelected((current) =>
                                event.target.checked
                                  ? [...current, photo.photoId]
                                  : current.filter(
                                      (id) => id !== photo.photoId,
                                    ),
                              )
                            }
                            className="h-4 w-4 accent-primary"
                          />
                          Pilih
                        </label>
                      )}
                    </div>
                    {isVideoUrl(photo.photoUrl) ? (
                      <GalleryVideo
                        key={photo.photoUrl}
                        url={photo.photoUrl}
                        title={photo.caption || "Video pengerjaan"}
                        className="aspect-video w-full bg-black object-contain"
                      />
                    ) : (
                      <button
                        type="button"
                        aria-label={`Lihat foto ${index + 1}`}
                        onClick={() => show(photo)}
                        className="flex aspect-video w-full items-center justify-center bg-muted focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        {isDriveUrl(photo.photoUrl) &&
                        (!galleryPreviewUrl(photo.photoUrl) ||
                          failedDriveUrls.includes(photo.photoUrl)) ? (
                          <span className="flex flex-col items-center gap-2 px-3 text-sm">
                            <ExternalLink className="h-5 w-5" />
                            <span className="text-muted-foreground">
                              Pratinjau belum tersedia.
                            </span>
                            Buka Google Drive
                          </span>
                        ) : (
                          <img
                            src={galleryPreviewUrl(photo.photoUrl)!}
                            alt={
                              photo.caption ||
                              `${galleryPhotoLabels[photo.photoType]} ${actual?.jobName ?? "pekerjaan"}`
                            }
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() => failDrivePreview(photo.photoUrl)}
                            className="h-full w-full object-contain"
                          />
                        )}
                      </button>
                    )}
                    <div className="space-y-3 p-3">
                      {editing === photo.photoId ? (
                        <GalleryPhotoEditForm
                          key={`${photo.photoId}-${photo.photoType}-${photo.caption}`}
                          initialPhotoType={photo.photoType}
                          initialCaption={photo.caption ?? ""}
                          isBusy={busy}
                          onSave={(values) =>
                            void savePhoto(photo.photoId, values)
                          }
                        />
                      ) : (
                        <p className={`min-h-5 ${galleryTextClass(photo.caption)}`}>
                          {photo.caption || "Tanpa keterangan"}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {photo.uploadedByName || photo.uploadedBy || ""} ·{" "}
                        {fmtDateTime(photo.uploadedAt)}
                      </p>
                      <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                        <button
                          type="button"
                          onClick={() => show(photo)}
                          title="Lihat"
                          aria-label={`Lihat media ${index + 1}`}
                          className={actionClass}
                        >
                          <Eye className="h-4 w-4" />
                          Lihat
                        </button>
                        {isDriveUrl(photo.photoUrl) && (
                          <a
                            href={photo.photoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={actionClass}
                          >
                            <ExternalLink className="h-4 w-4" />
                            Google Drive
                          </a>
                        )}
                        {canDownloadPhotos && !isDriveUrl(photo.photoUrl) && (
                          <button
                            type="button"
                            disabled={busy}
                            title="Unduh"
                            aria-label={`Unduh foto ${index + 1}`}
                            onClick={() => void download([photo])}
                            className={actionClass}
                          >
                            <Download className="h-4 w-4" />
                            Unduh
                          </button>
                        )}
                        {canEdit && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              title="Ubah keterangan"
                              aria-label={`Ubah keterangan foto ${index + 1}`}
                              onClick={() =>
                                setEditing(
                                  editing === photo.photoId
                                    ? null
                                    : photo.photoId,
                                )
                              }
                              className={actionClass}
                            >
                              <Pencil className="h-4 w-4" />
                              Ubah
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              title="Ganti file"
                              aria-label={`Ganti file foto ${index + 1}`}
                              onClick={() => {
                                setReplacing(photo);
                                replaceInput.current?.click();
                              }}
                              className={actionClass}
                            >
                              <Upload className="h-4 w-4" />
                              Ganti file
                            </button>
                          </>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            disabled={busy}
                            title="Hapus"
                            aria-label={`Hapus foto ${index + 1}`}
                            onClick={() => setDeleting(photo)}
                            className={`${actionClass} text-destructive`}
                          >
                            <Trash2 className="h-4 w-4" />
                            Hapus
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
            <input
              ref={replaceInput}
              type="file"
              aria-label="File pengganti"
              accept="image/jpeg,image/png,image/webp,video/mp4"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void replacePhoto(file);
                event.currentTarget.value = "";
              }}
            />
          </div>
          <Dialog.Root
            open={preview !== null}
            onOpenChange={(open) => {
              if (!open) setPreview(null);
            }}
          >
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/80" />
              <Dialog.Content
                aria-describedby={undefined}
                className="fixed inset-3 z-[70] flex flex-col border border-border bg-card p-3 text-foreground sm:inset-8"
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <Dialog.Title className={`min-w-0 flex-1 font-semibold ${galleryTextClass(preview?.caption)}`}>
                    {preview?.caption || "Lihat media"}
                  </Dialog.Title>
                  <Dialog.Close
                    aria-label="Tutup pratinjau"
                    className={`${actionClass} w-11 px-0`}
                  >
                    <X className="h-4 w-4" />
                  </Dialog.Close>
                </div>
                {preview &&
                  (isVideoUrl(preview.photoUrl) || isDriveUrl(preview.photoUrl) ? (
                    <GalleryVideo
                      key={preview.photoUrl}
                      url={preview.photoUrl}
                      title={preview.caption || "Dokumentasi pengerjaan"}
                      className="min-h-0 w-full flex-1 bg-black"
                    />
                  ) : (
                    <img
                      src={galleryPreviewUrl(preview.photoUrl)!}
                      alt={preview.caption || "Foto pekerjaan"}
                      referrerPolicy="no-referrer"
                      onError={() => failDrivePreview(preview.photoUrl)}
                      className="min-h-0 w-full flex-1 object-contain"
                    />
                  ))}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
          <Dialog.Root
            open={deleting !== null}
            onOpenChange={(open) => {
              if (!open && !busy) setDeleting(null);
            }}
          >
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/60" />
              <Dialog.Content className="fixed left-1/2 top-1/2 z-[70] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 border border-border bg-card p-4 text-foreground">
                <Dialog.Title className="font-semibold">
                  Hapus foto?
                </Dialog.Title>
                <Dialog.Description className="mt-2 text-sm text-muted-foreground">
                  Foto ini akan dihapus dari dokumentasi aktual jobdesc.
                </Dialog.Description>
                <div className="mt-4 flex justify-end gap-2">
                  <Dialog.Close disabled={busy} className={actionClass}>
                    Batal
                  </Dialog.Close>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void removePhoto()}
                    className={`${actionClass} text-destructive`}
                  >
                    {busy ? "Menghapus..." : "Hapus foto"}
                  </button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
