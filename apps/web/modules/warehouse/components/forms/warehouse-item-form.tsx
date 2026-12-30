"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, PackagePlus, Pencil } from "lucide-react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { ActionButton, CompactInput, CompactSelect, FieldLabel } from "@/shared/ui/compact";

const warehouseItemFormSchema = z.object({
  itemId: z.string().nullable(),
  itemCode: z.string().optional(),
  itemName: z.string().min(1, "Nama barang wajib diisi"),
  itemCategory: z.enum(["BAHAN", "TOOLS", "SPARE_PART", "CONSUMABLE"]),
  uom: z.string().optional(),
  description: z.string().optional(),
  isActive: z.boolean(),
  partNumber:z.string().optional(),
  brandName:z.string().trim().max(100,"Merek maksimal 100 karakter").optional(),
  specification:z.string().trim().max(4000,"Spesifikasi maksimal 4.000 karakter").optional(),
  trackingPolicy:z.enum(["QUANTITY","INDIVIDUAL","CONTAINER"]),
  qcRequired:z.boolean(),
  returnRequired:z.boolean(),
  documentVersion:z.number().optional(),
});

export type WarehouseItemFormValues = z.infer<typeof warehouseItemFormSchema>;

interface WarehouseItemFormProps {
  initialValues?: WarehouseItemFormValues | null;
  isPending: boolean;
  onSubmit: (data: WarehouseItemFormValues) => void;
}

export function WarehouseItemForm({
  initialValues,
  isPending,
  onSubmit,
}: WarehouseItemFormProps) {
  const isEditing = initialValues?.itemId != null;
  const {
    register,
    watch,
    handleSubmit,
    formState: { errors, isValid },
  } = useForm<WarehouseItemFormValues>({
    resolver: zodResolver(warehouseItemFormSchema),
    defaultValues: initialValues || {
      itemId: null,
      itemCode: "",
      itemName: "",
      itemCategory: "BAHAN",
      uom: "pcs",
      description: "",
      isActive: true,
      partNumber:"",trackingPolicy:"QUANTITY",qcRequired:false,returnRequired:false,
      brandName:"",specification:"",
    },
    mode: "onChange",
  });
  const itemCategory = watch("itemCategory");

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <p className="text-sm text-muted-foreground">Barang disimpan sebagai sementara. Verifikasi setelah identitasnya dipastikan.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <label><FieldLabel>Kategori</FieldLabel><CompactSelect {...register("itemCategory")} value={itemCategory}>
          <option value="BAHAN">Bahan</option><option value="TOOLS">Tools</option><option value="SPARE_PART">Sparepart</option><option value="CONSUMABLE">Kebutuhan rutin</option>
        </CompactSelect></label>

        <label><FieldLabel>Kode</FieldLabel><CompactInput {...register("itemCode")} /></label>

        <label className="md:col-span-2"><FieldLabel>Part number (jika ada)</FieldLabel><CompactInput {...register("partNumber")} maxLength={100} /></label>
        <label className="md:col-span-2"><FieldLabel>Merek (jika ada)</FieldLabel><CompactInput {...register("brandName")} maxLength={100}/>{errors.brandName?<span className="text-xs text-destructive">{errors.brandName.message}</span>:null}</label>
        <label className="md:col-span-2"><FieldLabel>Spesifikasi (jika ada)</FieldLabel><CompactInput {...register("specification")} maxLength={4000}/>{errors.specification?<span className="text-xs text-destructive">{errors.specification.message}</span>:null}</label>

        <label className="md:col-span-2"><FieldLabel required>Nama barang</FieldLabel><CompactInput {...register("itemName")} />
          {errors.itemName ? <span className="text-xs text-destructive">{errors.itemName.message}</span> : null}
        </label>

        <label><FieldLabel>Satuan</FieldLabel><CompactInput {...register("uom")} /></label>

        <label><FieldLabel>Pelacakan</FieldLabel><CompactSelect {...register("trackingPolicy")} value={watch("trackingPolicy")}><option value="QUANTITY">Jumlah barang</option><option value="INDIVIDUAL">Setiap barang fisik</option><option value="CONTAINER">Wadah dan isinya</option></CompactSelect></label>

        <label className="flex min-h-11 items-center gap-2 border border-border bg-muted/30 px-3 text-sm">
          <input type="checkbox" {...register("isActive")} />
          Aktif
        </label>

        <label className="flex min-h-11 items-center gap-2 border border-border bg-muted/30 px-3 text-sm"><input type="checkbox" {...register("qcRequired")} />Perlu pemeriksaan QC</label>
        <label className="flex min-h-11 items-center gap-2 border border-border bg-muted/30 px-3 text-sm"><input type="checkbox" {...register("returnRequired")} />Sisa barang wajib dikembalikan</label>

        <label className="md:col-span-2"><FieldLabel>Keterangan</FieldLabel><CompactInput {...register("description")} /></label>
      </div>

      <div className="mt-5 flex justify-end">
        <ActionButton variant="success"
          type="submit"
          disabled={isPending || !isValid}
        >
          {isPending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : isEditing ? (
            <Pencil className="h-3.5 w-3.5" />
          ) : (
            <PackagePlus className="h-3.5 w-3.5" />
          )}
          {isEditing ? "Simpan barang" : "Tambah barang"}
        </ActionButton>
      </div>
    </form>
  );
}
