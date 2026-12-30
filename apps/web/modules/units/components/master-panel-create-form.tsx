"use client";

import { createUnitPanelRequestSchema, type CreateUnitPanelRequest, type UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { Dialog } from "radix-ui";
import { useId, useRef,useState, type FormEvent } from "react";
import {createCommandIntent} from "@/shared/api/command-intent";
import { catalogComponentCodeSchema } from "@smsystem/contracts/unit-catalog";
import { SearchableSelect } from "@/shared/ui/compact";

export function panelParentChain(records: UnitPanelRecord[], id: number | null): UnitPanelRecord[] {
  const chain: UnitPanelRecord[] = [];
  const seen = new Set<number>();
  let current = records.find(record => record.id === id);
  while (current) {
    if (seen.has(current.id)) return [];
    seen.add(current.id);
    chain.unshift(current);
    current = records.find(record => record.id === current!.parentId);
  }
  return chain;
}

export interface PanelCreateValues {
  parentId: number | null;
  category: string;
  section?: string;
  name: string;
  partNumber: string;
  qty: string;
  initialCondition: string;
  currentStatus: string;
  notes: string;
}

export function buildUnitPanelCreateInput(values: PanelCreateValues, parent: UnitPanelRecord | null): CreateUnitPanelRequest {
  if (values.parentId !== null && parent?.id !== values.parentId) {
    throw new Error("Induk panel/part tidak tersedia. Pilih kembali dari daftar.");
  }
  return createUnitPanelRequestSchema.parse({
    parentId: values.parentId,
    category: parent ? parent.category : values.category,
    section: parent ? parent.section : values.section?.trim() || values.name,
    name: values.name,
    partNumber: values.partNumber.trim() || null,
    qty: Number(values.qty),
    initialCondition: values.initialCondition,
    currentStatus: values.currentStatus,
    notes: values.notes.trim() || null,
  });
}

interface Props {
  records: UnitPanelRecord[];
  initialCategory: string;
  initialParentId: number | null;
  initialSection?: string;
  lockContext?: boolean;
  isSaving: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: CreateUnitPanelRequest) => Promise<void>;
}

const inputClass = "min-h-11 w-full min-w-0 border border-border bg-background px-3 text-[14px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-50";
const labelClass = "block space-y-1 text-sm text-muted-foreground";

export function MasterPanelCreateForm({ records, initialCategory, initialParentId, initialSection, lockContext = false, isSaving, error, onClose, onSubmit }: Props) {
  const intent=useRef(createCommandIntent());
  const initialParent = records.find(record => record.id === initialParentId);
  const sectionId = useId();
  const [values, setValues] = useState<PanelCreateValues>({
    parentId: initialParentId, category: initialParent?.category ?? initialCategory, section: initialParent?.section ?? initialSection ?? "", name: "", partNumber: "", qty: "1",
    initialCondition: "BEKAS", currentStatus: "UNKNOWN", notes: "",
  });
  const [validationError, setValidationError] = useState<string | null>(null);
  const [newSection, setNewSection] = useState(false);
  const parent = records.find((record) => record.id === values.parentId) ?? null;
  const chain = panelParentChain(records, values.parentId);
  const root = chain[0];
  const categories = [...new Set([...catalogComponentCodeSchema.options, ...records.map((record) => record.category).filter((category): category is string => Boolean(category))])];
  const sections = [...new Set(records.filter(record => record.category === values.category).map(record => record.section))].sort();
  const scoped = records.filter(record => record.category === values.category && record.section === values.section);
  const roots = scoped.filter(record => !scoped.some(candidate => candidate.id === record.parentId));
  const itemParents = root ? scoped.filter(record => panelParentChain(scoped, record.id)[0]?.id === root.id) : [];
  const categoryLocked = lockContext && Boolean(initialParent || initialCategory);
  const sectionLocked = lockContext && Boolean(initialParent || initialSection);
  const change = (patch: Partial<PanelCreateValues>) => {
    setValues((current) => ({ ...current, ...patch }));
    setValidationError(null);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) return;
    let input: CreateUnitPanelRequest;
    try {
      if (!values.category.trim() || !values.section?.trim()) throw new Error("Komponen dan bagian wajib diisi.");
      if (parent && !chain.length) throw new Error("Susunan induk tidak valid. Pilih panel/part kembali.");
      input = buildUnitPanelCreateInput(values, parent);
    } catch (cause) {
      setValidationError(cause instanceof Error && !('issues' in cause) ? cause.message : "Periksa nama, jumlah, dan induk panel/part.");
      return;
    }
    const key=intent.current.key(input);
    await onSubmit({...input,operationKey:key,businessEventKey:key});
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !isSaving) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content aria-describedby="master-panel-create-description" onEscapeKeyDown={(event) => { if (isSaving) event.preventDefault(); }}
          onInteractOutside={(event) => { if (isSaving) event.preventDefault(); }}
          className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-border bg-card shadow-2xl">
          <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
            <div>
              <Dialog.Title className="text-lg font-semibold text-foreground">Tambah Panel / Part</Dialog.Title>
              <Dialog.Description id="master-panel-create-description" className="mt-1 text-sm text-muted-foreground">
                Pilih komponen dan bagian, lalu buat panel/part atau tambahkan item ke induk yang sudah ada.
              </Dialog.Description>
            </div>
            <Dialog.Close disabled={isSaving} aria-label="Tutup form panel/part" className="min-h-11 min-w-11 border border-border text-foreground focus-visible:ring-2 focus-visible:ring-primary/60">×</Dialog.Close>
          </div>
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => void submit(event)}>
            <fieldset disabled={isSaving} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {validationError || error ? <p role="alert" className="text-sm text-destructive">{validationError ?? error}</p> : null}
              <label className={labelClass}>Komponen
                <select aria-label="Komponen" required disabled={categoryLocked} className={inputClass} value={values.category} onChange={event => { change({ category: event.target.value, section: "", parentId: null }); setNewSection(false); }}>
                  <option value="">Pilih komponen</option>
                  {categories.map(category => <option key={category} value={category}>{category}</option>)}
                </select>
              </label>
              <div className={labelClass}>
                <label htmlFor={sectionId}>Bagian</label>
                {sectionLocked || newSection || !sections.length || (values.section && !sections.includes(values.section)) ? <input id={sectionId} aria-label="Bagian" required disabled={!values.category} readOnly={sectionLocked} maxLength={50} className={inputClass} value={values.section} onChange={event => change({ section: event.target.value, parentId: null })} placeholder="Ketik nama bagian baru" /> : sections.length < 5 ? <select id={sectionId} aria-label="Bagian" required className={inputClass} value={values.section} onChange={event => change({ section: event.target.value, parentId: null })}>
                  <option value="">Pilih bagian</option>{sections.map(section => <option key={section} value={section}>{section}</option>)}
                </select> : <SearchableSelect id={sectionId} ariaLabel="Bagian" value={values.section ?? ""} disabled={isSaving} options={sections.map(section => ({ value: section, label: section }))} onChange={section => change({ section, parentId: null })} placeholder="Cari atau pilih bagian" />}
                {!sectionLocked && sections.length ? <button type="button" className="min-h-11 text-left text-sm underline" onClick={() => { setNewSection(!newSection); change({ section: "", parentId: null }); }}>{newSection ? "Pilih bagian yang sudah ada" : "Bagian belum ada? Ketik bagian baru"}</button> : null}
              </div>
              <div className={labelClass}>
                <span>Panel/part</span>
                <SearchableSelect ariaLabel="Panel/part" disabled={!values.section?.trim() || isSaving || (lockContext && initialParentId !== null)} value={root ? String(root.id) : ""} options={roots.map(record => ({ value: String(record.id), label: record.name }))} placeholder="Buat panel/part baru" onChange={value => change({ parentId: value ? Number(value) : null })} />
              </div>
              {parent ? <>
                <div className={labelClass}>
                  <span>Menginduk pada</span>
                  <SearchableSelect ariaLabel="Menginduk pada" disabled={isSaving || (lockContext && initialParentId !== null)} value={String(parent.id)} options={itemParents.map(record => ({ value: String(record.id), label: panelParentChain(scoped, record.id).map(item => item.name).join(" → ") }))} onChange={value => { if (value) change({ parentId: Number(value) }); }} />
                </div>
                <p className="break-words text-sm text-muted-foreground">Induk: {chain.map(item => item.name).join(" → ")}</p>
              </> : null}
              <label className={labelClass}>{parent ? "Nama item" : "Nama panel/part baru"}
                <input aria-label={parent ? "Nama item" : "Nama panel/part baru"} required maxLength={100} className={inputClass} value={values.name} onChange={(event) => change({ name: event.target.value })} placeholder={parent ? "Contoh: DOORTRIM, RH, LH, atau BAUT DOORTRIM" : "Contoh: DOOR"} />
              </label>
              <label className={labelClass}>Part Number (opsional)
                <input maxLength={100} className={inputClass} value={values.partNumber} onChange={(event) => change({ partNumber: event.target.value })} />
              </label>
              <label className={labelClass}>Jumlah
                <input required type="number" min="0.001" max="100000" step="any" inputMode="decimal" className={inputClass} value={values.qty} onChange={(event) => change({ qty: event.target.value })} />
              </label>
              <label className={labelClass}>Kondisi
                <select className={inputClass} value={values.initialCondition} onChange={(event) => change({ initialCondition: event.target.value })}>
                  <option value="BEKAS">Bekas</option><option value="BARU">Baru</option><option value="RESTORE">Restore</option>
                </select>
              </label>
              <label className={labelClass}>Status awal
                <select className={inputClass} value={values.currentStatus} onChange={(event) => change({ currentStatus: event.target.value })}>
                  <option value="UNKNOWN">Belum diperbarui</option><option value="WAITING">Menunggu</option><option value="INSTALLED">Terpasang</option>
                </select>
              </label>
              <label className={labelClass}>Hasil pendataan / keterangan (opsional)
                <textarea maxLength={2000} placeholder="Tulis temuan dan langkah perbaikan yang perlu dibahas dengan KD." className={`${inputClass} min-h-24 resize-y py-2`} value={values.notes} onChange={(event) => change({ notes: event.target.value })} />
              </label>
            </fieldset>
            <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-3">
              <Dialog.Close disabled={isSaving} className="min-h-11 border border-border px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-primary/60">Batal</Dialog.Close>
              <button type="submit" disabled={isSaving} className="min-h-11 border border-primary/40 bg-primary/10 px-3 text-sm text-app-accent-ink focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-50">{isSaving ? "Menyimpan..." : "Simpan Data"}</button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
