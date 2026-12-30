"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Loader2, PackagePlus, Pencil } from "lucide-react";
import { ActionButton, CompactInput, CompactSelect, FieldLabel, SearchableSelect } from "@/shared/ui/compact";

const locationSchema = z.object({
  storageLocationId: z.number().nullable(),
  warehouseId: z.number().int().positive().nullable().optional(),
  warehouseName: z.string().nullable().optional(),
  locationType: z.enum(["GUDANG", "WORKSHOP", "UNIT"]),
  label: z.string().min(1, "Label wajib diisi"),
  zone: z.string().optional(),
  rack: z.string().optional(),
  shelf: z.string().optional(),
  isActive: z.boolean(),
});

export type LocationFormValues = z.infer<typeof locationSchema>;

interface WarehouseLocationFormProps {
  initialValues?: LocationFormValues | null;
  warehouses?: Array<{ value: string; label: string }>;
  isPending: boolean;
  onSubmit: (data: LocationFormValues) => void;
}

export function WarehouseLocationForm({ initialValues, warehouses=[], isPending, onSubmit }: WarehouseLocationFormProps) {
  const isEditing = initialValues?.storageLocationId != null;

  const {
    register,
    setValue,
    watch,
    handleSubmit,
    formState: { errors, isValid },
  } = useForm<LocationFormValues>({
    resolver: zodResolver(locationSchema),
    defaultValues: initialValues || {
      storageLocationId: null,
      warehouseId: null,
      locationType: "GUDANG",
      label: "",
      zone: "",
      rack: "",
      shelf: "",
      isActive: true,
    },
    mode: "onChange",
  });
  const locationType = watch("locationType");
  const warehouseId = watch("warehouseId");

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 [&_button]:min-h-11">
      <div className="grid gap-3 md:grid-cols-2">
        <label htmlFor="warehouse-location-warehouse"><FieldLabel>Gudang</FieldLabel><SearchableSelect id="warehouse-location-warehouse" ariaLabel="Gudang" placeholder="Belum ditentukan" value={warehouseId==null?"":String(warehouseId)} onChange={value=>setValue("warehouseId",value?Number(value):null,{shouldDirty:true,shouldValidate:true})} options={[
            {value:"",label:"Belum ditentukan"},
            ...(initialValues?.warehouseId&&!warehouses.some(row=>row.value===String(initialValues.warehouseId))?[{value:String(initialValues.warehouseId),label:`${initialValues.warehouseName??"Gudang tersimpan"} (nonaktif)`}]:[]),
            ...warehouses,
          ]}/>
          {errors.warehouseId?<span role="alert" className="text-xs text-destructive">Pilih gudang yang tersedia.</span>:warehouses.length===0?<span className="text-xs text-muted-foreground">Belum ada gudang aktif yang dapat dipilih.</span>:null}
        </label>
        <label><FieldLabel>Tipe lokasi</FieldLabel><CompactSelect className="min-h-11" {...register("locationType")} value={locationType}>
            <option value="GUDANG">Gudang</option>
            <option value="WORKSHOP">Workshop</option>
            <option value="UNIT">Unit</option>
          </CompactSelect>
          {errors.locationType && <span className="text-xs text-destructive">{errors.locationType.message}</span>}
        </label>
        
        <label><FieldLabel required>Label</FieldLabel><CompactInput className="min-h-11" {...register("label")} />
          {errors.label && <span className="text-xs text-destructive">{errors.label.message}</span>}
        </label>
        
        <label className="grid gap-2 text-sm text-foreground/75">
          <FieldLabel>Zona</FieldLabel><CompactInput className="min-h-11" {...register("zone")} />
        </label>
        
        <label className="grid gap-2 text-sm text-foreground/75">
          <FieldLabel>Rak</FieldLabel><CompactInput className="min-h-11" {...register("rack")} />
        </label>
        
        <label className="grid gap-2 text-sm text-foreground/75">
          <FieldLabel>Ambalan</FieldLabel><CompactInput className="min-h-11" {...register("shelf")} />
        </label>
        
        <label className="flex min-h-11 items-center gap-2 self-end rounded-lg border border-border bg-card px-3 text-sm text-foreground/75">
          <input type="checkbox" {...register("isActive")} />
          Aktif
        </label>
      </div>
      
      <div className="mt-5 flex justify-end">
        <ActionButton variant="success" className="min-h-11"
          type="submit"
          disabled={isPending || !isValid}
        >
          {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : isEditing ? <Pencil className="h-3.5 w-3.5" /> : <PackagePlus className="h-3.5 w-3.5" />}
          {isPending ? "Menyimpan..." : isEditing ? "Simpan Perubahan" : "Simpan Lokasi"}
        </ActionButton>
      </div>
    </form>
  );
}
