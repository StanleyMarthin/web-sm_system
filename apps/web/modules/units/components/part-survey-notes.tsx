"use client";

import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { useState } from "react";
import { updateUnitPanelSurvey } from "@/shared/api/units/units";

export function splitPartSurveyNotes(notes: string | null | undefined) {
  const text = notes ?? "";
  const marker = /(?:^|\r?\n)[ \t]*Langkah perbaikan:[ \t]*(?:\r?\n)?/iu.exec(text);
  return marker ? { finding: text.slice(0, marker.index).trim(), repair: text.slice(marker.index + marker[0].length).trim() } : { finding: text, repair: "" };
}

export function joinPartSurveyNotes(finding: string, repair: string) {
  return [finding.trim(), repair.trim() ? `Langkah perbaikan:\n${repair.trim()}` : ""].filter(Boolean).join("\n\n");
}

export function PartSurveyNotes({ panel, canEdit, editing, onEditingChange, onSavingChange, onSaved }: {
  panel: UnitPanelRecord; canEdit: boolean; editing: boolean; onEditingChange: (editing: boolean) => void; onSavingChange: (saving: boolean) => void; onSaved: (notes: string | null, notesVersion: string | undefined) => void;
}) {
  const [notes, setNotes] = useState(() => splitPartSurveyNotes(panel.notes));
  const [saved, setSaved] = useState(panel.notes ?? null);
  const [version, setVersion] = useState(panel.notesVersion);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (saving) return;
    setSaving(true); onSavingChange(true); setError(null);
    try {
      if (!version) throw Error("Muat ulang halaman untuk memperbarui data pendataan sebelum menyimpan.");
      const combined = joinPartSurveyNotes(notes.finding, notes.repair);
      if (combined.length > 2000) throw Error("Penemuan dan langkah perbaikan maksimal 2.000 karakter. Ringkas isian sebelum menyimpan.");
      const result = await updateUnitPanelSurvey(panel.carId, panel.id, { notes: combined || null, expectedNotesVersion: version });
      if (!result.success) throw Error(result.message);
      setSaved(result.result.notes ?? null); setVersion(result.result.notesVersion); setNotes(splitPartSurveyNotes(result.result.notes)); onEditingChange(false); onSaved(result.result.notes ?? null, result.result.notesVersion);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Hasil pendataan belum tersimpan. Coba lagi."); }
    finally { setSaving(false); onSavingChange(false); }
  }
  return <div className="space-y-3">
    {editing && canEdit ? <form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-3">
      <label className="block space-y-2 text-sm"><span>Temuan awal</span><textarea aria-label="Temuan awal" value={notes.finding} onChange={event => setNotes(current => ({ ...current, finding: event.target.value }))} disabled={saving} maxLength={2000} rows={4} placeholder="Kondisi atau kerusakan yang ditemukan." className="min-h-24 w-full border border-border bg-background p-3 text-foreground focus-visible:outline-2 focus-visible:outline-primary" /></label>
      <label className="block space-y-2 text-sm"><span>Langkah perbaikan (opsional)</span><textarea aria-label="Langkah perbaikan (opsional)" value={notes.repair} onChange={event => setNotes(current => ({ ...current, repair: event.target.value }))} disabled={saving} maxLength={2000} rows={3} placeholder="Rencana perbaikan yang perlu dibahas dengan KD." className="min-h-24 w-full border border-border bg-background p-3 text-foreground focus-visible:outline-2 focus-visible:outline-primary" /></label>
      <p className="text-sm text-muted-foreground">Tersimpan pada panel/part ini. Tidak perlu membuat jobdesc terlebih dahulu.</p>
      <div className="flex flex-wrap gap-2"><button type="submit" disabled={saving} className="min-h-11 border border-border px-3 text-sm disabled:opacity-50">{saving ? "Menyimpan…" : "Simpan pendataan"}</button><button type="button" disabled={saving} onClick={() => { setNotes(splitPartSurveyNotes(saved)); onEditingChange(false); setError(null); }} className="min-h-11 border border-border px-3 text-sm">Batal</button></div>
    </form> : <><p className="whitespace-pre-wrap break-words text-sm">{splitPartSurveyNotes(saved).finding || "-"}</p>{splitPartSurveyNotes(saved).repair ? <div className="space-y-1"><p className="text-sm font-medium">Langkah perbaikan</p><p className="whitespace-pre-wrap break-words text-sm">{splitPartSurveyNotes(saved).repair}</p></div> : null}</>}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
  </div>;
}
