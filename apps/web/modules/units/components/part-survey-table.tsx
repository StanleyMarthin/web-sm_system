"use client";

import type { PanelMediaRecord } from "@smsystem/contracts/panel-media";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { useEffect, useState } from "react";
import { galleryMediaUrl, galleryPreviewUrl } from "@/modules/gallery/gallery-media";
import { fetchPanelMedia } from "@/shared/api/units/panel-media";
import { PartSurveyNotes, splitPartSurveyNotes } from "./part-survey-notes";
import { PartDialog } from "./part-dialog";

export function PartSurveyTable({ panel, canEdit, onSaved }: {
  panel: UnitPanelRecord;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [photos, setPhotos] = useState<PanelMediaRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [finding, setFinding] = useState(panel.notes ?? "");
  const [notesVersion, setNotesVersion] = useState(panel.notesVersion);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const notes = splitPartSurveyNotes(finding);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(null);
    void fetchPanelMedia({ unitId: panel.carId, panelId: panel.id }).then(data => {
      if (active) setPhotos(data.media.filter(photo => photo.source === "INITIAL" || (photo.source === "JOBDESC" && photo.photoType === "DEFECT")));
    }).catch(() => { if (active) setError("Foto pendataan belum dapat dimuat."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [panel.carId, panel.id, attempt]);
  const initialPhotos = photos.filter(photo => photo.source === "INITIAL");
  function renderPhotos(items: PanelMediaRecord[]) {
    if (loading) return <p role="status" className="text-muted-foreground">Memuat foto...</p>;
    if (error) return <div role="alert"><p>{error}</p><button type="button" onClick={() => setAttempt(value => value + 1)} className="min-h-11 underline">Coba lagi</button></div>;
    if (!items.length) return <p className="text-muted-foreground">Belum ada foto pendataan.</p>;
    return <div className="flex flex-wrap gap-2">{items.map(photo => {
      const preview = galleryPreviewUrl(photo.url);
      return <a key={photo.id} href={galleryMediaUrl(photo.url)} target="_blank" rel="noopener noreferrer" className="flex min-h-20 w-24 flex-col border border-border focus-visible:outline-2 focus-visible:outline-primary" aria-label={`Buka foto temuan: ${photo.caption || panel.name}`}>
        {preview && !failed.includes(photo.id) ? <img src={preview} alt={photo.caption || "Foto pendataan"} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(current => [...current, photo.id])} className="h-20 w-full object-cover" /> : <span className="p-2 text-xs">Pratinjau belum tersedia</span>}
        <span className="break-words p-1 text-xs">{photo.date?.slice(0, 10) || "Buka foto"}</span>
      </a>;
    })}</div>;
  }
  return <section className="min-w-0 space-y-3" aria-label="Tabel pendataan Part">
    <p className="text-sm text-muted-foreground">Temuan awal mencatat kondisi part. Langkah perbaikan berisi solusi yang direncanakan dan boleh dikosongkan.</p>
    <div className="overflow-x-auto border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-muted"><tr><th scope="col" className="min-w-52 p-3 font-medium">Temuan awal</th><th scope="col" className="min-w-52 p-3 font-medium">Langkah perbaikan</th><th scope="col" className="min-w-40 p-3 font-medium">Foto pendataan</th><th scope="col" className="w-px whitespace-nowrap p-3 font-medium">Tindakan</th></tr></thead>
        <tbody>
          <tr className="border-t border-border align-top">
            <td className="whitespace-pre-wrap break-words p-3">{notes.finding || "Belum ada temuan awal."}</td>
            <td className="whitespace-pre-wrap break-words p-3">{notes.repair || "Belum ditentukan."}</td>
            <td className="p-3">{renderPhotos(initialPhotos)}</td>
            <td className="w-px whitespace-nowrap p-3">{canEdit ? <button type="button" onClick={() => setEditing(true)} className="min-h-11 border border-border px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary">Edit</button> : null}</td>
          </tr>
          {photos.filter(photo => photo.source === "JOBDESC").map(photo => <tr key={photo.id} className="border-t border-border align-top">
            <td className="p-3"><p className="mb-2 text-muted-foreground">Penemuan saat pengerjaan</p><p className="whitespace-pre-wrap break-words">{photo.caption || "Foto temuan dari pengerjaan."}</p></td>
            <td className="p-3 text-muted-foreground">Belum ditentukan.</td>
            <td className="p-3">{renderPhotos([photo])}</td>
            <td className="p-3 text-muted-foreground">—</td>
          </tr>)}
        </tbody>
      </table>
    </div>
    {editing && canEdit ? <PartDialog title="Edit pendataan" pending={saving} onClose={() => setEditing(false)}>
      <PartSurveyNotes panel={{ ...panel, notes: finding, notesVersion }} canEdit={canEdit} editing onEditingChange={setEditing} onSavingChange={setSaving} onSaved={(notes, version) => { setFinding(notes ?? ""); setNotesVersion(version); onSaved(); }} />
    </PartDialog> : null}
  </section>;
}
