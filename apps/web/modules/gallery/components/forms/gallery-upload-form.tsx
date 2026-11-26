"use client";

import type { GalleryPhotoType } from "@smsystem/contracts/gallery";
import { FileUp, Upload, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { CompactInput } from "@/shared/ui/compact";
import {
  galleryPhotoLabels,
  isDriveUrl,
  validateGalleryFile,
} from "../../gallery-media";

export interface UploadFormValues {
  photoType: GalleryPhotoType;
  caption?: string;
  mediaType?: "PHOTO" | "VIDEO";
}
interface GalleryUploadFormProps {
  isUploading: boolean;
  isDisabled: boolean;
  defaultCaption: (photoType: GalleryPhotoType) => string;
  submissionError?: string | null;
  children?: ReactNode;
  showPhotoType?: boolean;
  classifyDriveLink?: boolean;
  onSubmit: (
    data: UploadFormValues & { file: File },
  ) => void | boolean | Promise<void | boolean>;
  onSubmitLink?: (data: {
    photoType: GalleryPhotoType;
    caption: string;
    url: string;
    mediaType: "PHOTO" | "VIDEO";
  }) => void | boolean | Promise<void | boolean>;
}
const buttonClass =
  "inline-flex min-h-11 items-center justify-center gap-2 border border-border px-3 text-sm text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40";

export function GalleryUploadForm({
  isUploading,
  isDisabled,
  defaultCaption,
  submissionError,
  children,
  showPhotoType = true,
  classifyDriveLink = false,
  onSubmit,
  onSubmitLink,
}: GalleryUploadFormProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<"file" | "link">("file");
  const [photoType, setPhotoType] = useState<GalleryPhotoType>("PROCESS");
  const [caption, setCaption] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [linkMediaType, setLinkMediaType] = useState<"PHOTO" | "VIDEO">("PHOTO");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = isUploading || saving;
  const photoCaption = caption ?? defaultCaption(photoType);
  function reset() {
    setFile(null);
    setUrl("");
    setLinkMediaType("PHOTO");
    setCaption(null);
    setPhotoType("PROCESS");
    setError(null);
    setSource("file");
  }
  function selectFile(next: File | null) {
    setError(null);
    try {
      if (next) validateGalleryFile(next);
      setFile(next);
    } catch (failure) {
      setFile(null);
      setError(
        failure instanceof Error ? failure.message : "File tidak valid.",
      );
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || isDisabled) return;
    setError(null);
    if (source === "file" && !file) {
      setError("Pilih atau tarik file terlebih dahulu.");
      return;
    }
    if (source === "link" && !isDriveUrl(url.trim())) {
      setError("Masukkan link Google Drive yang valid.");
      return;
    }
    setSaving(true);
    try {
      const result =
        source === "link"
          ? await onSubmitLink?.({
              photoType,
              caption: photoCaption.trim(),
              url: url.trim(),
              mediaType: linkMediaType,
            })
          : await onSubmit({ photoType, caption: photoCaption.trim(), mediaType: file!.type === "video/mp4" ? "VIDEO" : "PHOTO", file: file! });
      if (result === false) {
        setError(
          "Media belum tersimpan. Periksa pesan pada gallery lalu coba lagi.",
        );
        return;
      }
      setOpen(false);
      reset();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Media belum bisa disimpan. Coba lagi.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          if (!value) reset();
        }
      }}
    >
      <Dialog.Trigger
        disabled={isDisabled || isUploading}
        title={isDisabled ? "Foto sudah masuk rekapan." : undefined}
        className={`${buttonClass} border-primary/40 text-app-accent-ink`}
      >
        <Upload className="h-4 w-4" />
        Tambah media
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/60" />
        <Dialog.Content
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          className="fixed left-1/2 top-1/2 z-[80] max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-border bg-card p-4 text-foreground"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold">
                Tambah media
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                Tambahkan dokumentasi foto atau video.
              </Dialog.Description>
            </div>
            <Dialog.Close
              disabled={busy}
              aria-label="Tutup form tambah media"
              className={`${buttonClass} w-11 shrink-0 px-0`}
            >
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <form onSubmit={submit} className="mt-4 space-y-4">
            {children}
            <div className={`grid gap-3 ${showPhotoType ? "sm:grid-cols-2" : ""}`}>
              {showPhotoType && <label className="block space-y-1 text-sm">
                <span>Tahap dokumentasi</span>
                <select
                  aria-label="Tahap dokumentasi"
                  value={photoType}
                  onChange={(event) =>
                    setPhotoType(event.target.value as GalleryPhotoType)
                  }
                  disabled={busy}
                  className="min-h-11 w-full border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                >
                  {Object.entries(galleryPhotoLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>}
              <label className="block space-y-1 text-sm">
                <span>Keterangan</span>
                <CompactInput
                  value={photoCaption}
                  onChange={(event) => setCaption(event.target.value)}
                  maxLength={255}
                  disabled={busy}
                  className="min-h-11"
                />
                <span className="block text-xs text-muted-foreground">
                  Terisi otomatis, boleh diubah.
                </span>
              </label>
            </div>
            {onSubmitLink && (
              <div className="flex gap-2" aria-label="Sumber media">
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={source === "file"}
                  onClick={() => {
                    setSource("file");
                    setError(null);
                  }}
                  className={`${buttonClass} ${source === "file" ? "border-primary text-app-accent-ink" : ""}`}
                >
                  File
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={source === "link"}
                  onClick={() => {
                    setSource("link");
                    setError(null);
                  }}
                  className={`${buttonClass} ${source === "link" ? "border-primary text-app-accent-ink" : ""}`}
                >
                  Link Google Drive
                </button>
              </div>
            )}
            {source === "file" ? (
              <>
                <input
                  ref={fileInput}
                  type="file"
                  aria-label="Pilih file foto atau video"
                  accept="image/jpeg,image/png,image/webp,video/mp4"
                  className="hidden"
                  onChange={(event) => {
                    selectFile(event.target.files?.[0] ?? null);
                    event.currentTarget.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInput.current?.click()}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (!busy) setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDragging(false);
                    if (!busy) selectFile(event.dataTransfer.files[0] ?? null);
                  }}
                  className={`flex min-h-36 w-full flex-col items-center justify-center gap-2 border border-dashed p-4 text-center focus-visible:outline-2 focus-visible:outline-primary ${dragging ? "border-primary bg-primary/10" : "border-border bg-background"}`}
                >
                  <FileUp className="h-6 w-6 text-app-accent-ink" />
                  <span className="break-all text-sm">
                    {file?.name || "Tarik dan lepas foto atau video di sini"}
                  </span>
                  <span className="text-sm text-app-accent-ink">
                    {file ? "Pilih file lain" : "atau pilih file"}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    JPG, PNG, WEBP maksimal 10 MB · MP4 maksimal 25 MB
                  </span>
                </button>
              </>
            ) : (
              <div className="space-y-3">
              {classifyDriveLink && <label className="block space-y-1 text-sm">
                <span>Isi link</span>
                <select aria-label="Isi link" value={linkMediaType} disabled={busy}
                  onChange={(event) => setLinkMediaType(event.target.value as "PHOTO" | "VIDEO")}
                  className="min-h-11 w-full border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary">
                  <option value="PHOTO">Foto</option>
                  <option value="VIDEO">Video</option>
                </select>
              </label>}
              <label className="block space-y-1 text-sm">
                <span>Link Google Drive</span>
                <CompactInput
                  type="url"
                  value={url}
                  onChange={(event) => {
                    setUrl(event.target.value);
                    setError(null);
                  }}
                  placeholder="https://drive.google.com/..."
                  disabled={busy}
                  className="min-h-11"
                />
              </label>
              </div>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {submissionError || error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Dialog.Close disabled={busy} className={buttonClass}>
                Batal
              </Dialog.Close>
              <button
                type="submit"
                disabled={busy || isDisabled}
                className={`${buttonClass} border-primary/40 text-app-accent-ink`}
              >
                {busy ? "Menyimpan..." : "Simpan media"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
