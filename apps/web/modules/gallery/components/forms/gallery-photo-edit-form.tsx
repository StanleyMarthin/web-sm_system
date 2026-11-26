"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { GalleryPhotoType } from "@smsystem/contracts/gallery";
import { CompactInput } from "@/shared/ui/compact";

const editSchema = z.object({
  photoType: z.enum(["BEFORE", "PROCESS", "AFTER", "DEFECT"]),
  caption: z.string().optional(),
});

export type EditFormValues = z.infer<typeof editSchema>;

interface GalleryPhotoEditFormProps {
  initialPhotoType: GalleryPhotoType;
  initialCaption: string;
  isBusy: boolean;
  onSave: (data: EditFormValues) => void;
}

const photoTypes: GalleryPhotoType[] = ["BEFORE", "PROCESS", "AFTER", "DEFECT"];

function humanizePhotoType(photoType: GalleryPhotoType): string {
  switch (photoType) {
    case "BEFORE":
      return "Sebelum";
    case "AFTER":
      return "Sesudah";
    case "DEFECT":
      return "Temuan";
    default:
      return "Proses";
  }
}

export function GalleryPhotoEditForm({
  initialPhotoType,
  initialCaption,
  isBusy,
  onSave,
}: GalleryPhotoEditFormProps) {
  const { register, handleSubmit } = useForm<EditFormValues>({
    resolver: zodResolver(editSchema),
    defaultValues: {
      photoType: initialPhotoType,
      caption: initialCaption,
    },
    mode: "onChange",
  });

  return (
    <form onSubmit={handleSubmit(onSave)} className="flex flex-col gap-2">
      <select
        {...register("photoType")}
        aria-label="Ubah tahap dokumentasi"
        disabled={isBusy}
        className="min-h-11 w-full border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary"
      >
        {photoTypes.map((photoType) => (
          <option key={photoType} value={photoType}>
            {humanizePhotoType(photoType)}
          </option>
        ))}
      </select>
      <CompactInput
        type="text"
        {...register("caption")}
        placeholder="Keterangan foto / video"
        aria-label="Keterangan dokumentasi"
        maxLength={255}
        disabled={isBusy}
        className="min-h-11"
      />
      <div className="mt-1">
        <button
          type="submit"
          disabled={isBusy}
          className="inline-flex min-h-11 items-center border border-primary/40 px-3 text-sm text-app-accent-ink hover:bg-primary/10 focus-visible:outline-2 disabled:opacity-40"
        >
          Simpan
        </button>
      </div>
    </form>
  );
}
