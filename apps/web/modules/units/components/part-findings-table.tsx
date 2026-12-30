"use client";

import type { PanelFinding, PanelFindingInput } from "@smsystem/contracts/panel-finding";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import type { PanelMediaRecord } from "@smsystem/contracts/panel-media";
import { useEffect, useState } from "react";
import { fetchPanelFindings, savePanelFinding } from "@/shared/api/units/panel-findings";
import { fetchPanelMedia, savePanelMedia } from "@/shared/api/units/panel-media";
import { galleryMediaUrl, galleryPreviewUrl } from "@/modules/gallery/gallery-media";
import { PartDialog } from "./part-dialog";

export function PartFindingsTable({ panel, canEdit, onSaved, onCreateCountdown }: {
  panel: UnitPanelRecord; canEdit: boolean; onSaved: () => void; onCreateCountdown?: (finding: PanelFinding) => void;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchPanelFindings>> | null>(null);
  const [photos, setPhotos] = useState<PanelMediaRecord[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<PanelFindingInput | null>(null);
  const [pending, setPending] = useState(false);
  const [viewer, setViewer] = useState<{ photos: PanelFinding["photos"]; index: number } | null>(null);
  useEffect(() => {
    let active = true; setLoading(true); setError(null);
    Promise.all([fetchPanelFindings(panel.carId, panel.id), fetchPanelMedia({ unitId: panel.carId, panelId: panel.id })])
      .then(([findings, media]) => { if (active) { setData(findings); setPhotos(media.media.filter(photo => photo.source === "INITIAL")); } })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "Temuan belum dapat dimuat."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [panel.carId, panel.id, attempt]);
  const divisions = data?.divisions.filter(division => division.canWrite) ?? [];
  const assigned = new Set(data?.findings.flatMap(finding => finding.photos.map(photo => photo.id)) ?? []);
  const photoId = (photo: PanelMediaRecord) => photo.id.replace(/^INITIAL:/u, "");
  function open(finding?: PanelFinding) {
    setError(null); setForm(finding ? { id: finding.id, divisionId: finding.divisionId ?? 0,
      initialFinding: finding.initialFinding, workDescription: finding.workDescription, photoIds: finding.photos.map(photo => photo.id), expectedVersion: finding.version }
      : { id: crypto.randomUUID(), divisionId: divisions.length === 1 ? divisions[0].value : 0, initialFinding: "", workDescription: "", photoIds: [] });
  }
  async function save() {
    if (!form || pending) return;
    if (!form.initialFinding.trim() || !form.divisionId) { setError("Pilih divisi dan isi temuan awal."); return; }
    setPending(true); setError(null);
    try {
      await savePanelFinding(panel.carId, panel.id, { ...form, initialFinding: form.initialFinding.trim(), workDescription: form.workDescription?.trim() || null });
      setForm(null); setAttempt(value => value + 1); onSaved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Temuan belum tersimpan."); }
    finally { setPending(false); }
  }
  async function upload(files: File[]) {
    if (!form || pending) return;
    if (files.length + form.photoIds.length > 30) { setError("Maksimal 30 foto per temuan."); return; }
    setPending(true); setError(null);
    try {
      for (const file of files) {
        const result = await savePanelMedia({ unitId: panel.carId, panelId: panel.id, file, photoType: "DEFECT",
          destination: { id: `INITIAL:${panel.id}`, source: "INITIAL", sourceId: String(panel.id), label: "Pendataan awal", date: null, processUrl: null, canUpload: true, reason: null, jobName: "", panelName: panel.name } });
        const id = String(result?.data?.id ?? "");
        if (!/^[1-9]\d*$/u.test(id)) throw Error("Foto tersimpan pada Part. Muat ulang lalu pilih foto untuk temuan ini.");
        setForm(current => current ? { ...current, photoIds: [...current.photoIds, id] } : null);
      }
      const media = await fetchPanelMedia({ unitId: panel.carId, panelId: panel.id });
      setPhotos(media.media.filter(photo => photo.source === "INITIAL"));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Foto belum dapat ditambahkan."); }
    finally { setPending(false); }
  }
  const field = "w-full border border-border bg-background p-3 text-sm";
  const button = "min-h-11 border border-border px-3 text-sm disabled:opacity-40";
  return <section className="space-y-3" aria-label="Temuan Part per divisi">
    <header className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Temuan awal</h3>{canEdit && divisions.length ? <button type="button" className={button} disabled={loading} onClick={() => open()}>+ Tambah temuan</button> : null}</header>
    {loading ? <p role="status">Memuat temuan…</p> : !data ? <div role="alert"><p>{error}</p><button className={button} type="button" onClick={() => setAttempt(value => value + 1)}>Coba lagi</button></div> : <>
      {!data.findings.length ? <p className="py-4 text-sm text-muted-foreground">Belum ada temuan awal.</p> : <div className="overflow-x-auto border border-border"><table className="w-full text-left text-sm"><thead className="bg-muted"><tr>{["Divisi / pencatat", "Temuan awal", "Keterangan pekerjaan", "Foto", "Tindakan"].map(label => <th key={label} className="p-3 font-medium" scope="col">{label}</th>)}</tr></thead><tbody>{data.findings.map(finding => <tr key={finding.id} className="border-t border-border align-top">
        <td className="min-w-36 p-3"><p>{finding.divisionName || "Divisi belum ditentukan"}</p><p className="mt-1 text-xs text-muted-foreground">{finding.createdByName || "Pendataan lama"} · {finding.createdAt}</p></td>
        <td className="min-w-52 whitespace-pre-wrap break-words p-3">{finding.initialFinding || "-"}</td><td className="min-w-52 whitespace-pre-wrap break-words p-3">{finding.workDescription || "Belum ditentukan."}</td>
        <td className="min-w-28 p-3"><div className="flex flex-wrap gap-2">{finding.photos.map((photo, index) => <button key={photo.id} type="button" aria-label={`Lihat foto temuan ${index + 1}`} onClick={() => setViewer({ photos: finding.photos, index })} className="h-20 w-20 border border-border"><img src={galleryPreviewUrl(photo.url) || galleryMediaUrl(photo.url)} alt={photo.caption || "Foto temuan"} className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" /></button>)}{!finding.photos.length ? "Belum ada foto." : null}</div></td>
        <td className="w-px whitespace-nowrap p-3"><div className="flex flex-col gap-2">{canEdit && finding.canEdit ? <button className={button} type="button" onClick={() => open(finding)}>Edit</button> : null}{onCreateCountdown ? <button className={button} type="button" onClick={() => onCreateCountdown(finding)}>+ Countdown</button> : null}</div></td>
      </tr>)}</tbody></table></div>}
      {photos.some(photo => !assigned.has(photoId(photo))) ? <details><summary className="min-h-11 cursor-pointer py-3 text-sm">Foto Part belum ditautkan</summary><div className="flex flex-wrap gap-2">{photos.filter(photo => !assigned.has(photoId(photo))).map(photo => <a key={photo.id} href={galleryMediaUrl(photo.url)} target="_blank" rel="noopener noreferrer"><img src={galleryPreviewUrl(photo.url) || galleryMediaUrl(photo.url)} alt={photo.caption || "Foto pendataan lama"} className="h-20 w-20 object-cover" loading="lazy" /></a>)}</div></details> : null}
    </>}
    {form ? <PartDialog title={form.expectedVersion ? "Edit temuan" : "Tambah temuan"} pending={pending} onClose={() => setForm(null)}><form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="block space-y-2 text-sm"><span>Divisi</span><select required className={field} value={form.divisionId} disabled={pending} onChange={event => setForm({ ...form, divisionId: Number(event.target.value) })}><option value={0}>Pilih divisi</option>{divisions.map(division => <option key={division.value} value={division.value}>{division.label}</option>)}</select></label>
      <label className="block space-y-2 text-sm"><span>Temuan awal *</span><textarea required maxLength={4000} rows={4} className={field} value={form.initialFinding} disabled={pending} onChange={event => setForm({ ...form, initialFinding: event.target.value })} /></label>
      <label className="block space-y-2 text-sm"><span>Keterangan pekerjaan / usulan perbaikan</span><textarea maxLength={4000} rows={3} className={field} value={form.workDescription ?? ""} disabled={pending} onChange={event => setForm({ ...form, workDescription: event.target.value })} /></label>
      <div className="flex flex-wrap gap-2">{photos.filter(photo => !assigned.has(photoId(photo)) || form.photoIds.includes(photoId(photo))).map(photo => <label key={photo.id} className="flex w-24 flex-col gap-2 border border-border p-2 text-xs"><img src={galleryPreviewUrl(photo.url) || galleryMediaUrl(photo.url)} alt={photo.caption || "Foto Part"} className="h-20 w-full object-contain" /><span><input type="checkbox" disabled={pending} checked={form.photoIds.includes(photoId(photo))} onChange={event => setForm(current => current ? { ...current, photoIds: event.target.checked ? [...current.photoIds, photoId(photo)] : current.photoIds.filter(id => id !== photoId(photo)) } : null)} /> Foto temuan</span></label>)}</div>
      <label className="inline-flex min-h-11 cursor-pointer items-center border border-border px-3 text-sm">Ambil foto<input type="file" accept="image/*" multiple disabled={pending} className="sr-only" onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void upload(files); }} /></label>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex gap-2"><button className={button} type="submit" disabled={pending}>{pending ? "Tunggu…" : "Simpan temuan"}</button><button className={button} type="button" disabled={pending} onClick={() => setForm(null)}>Batal</button></div>
    </form></PartDialog> : null}
    {viewer ? <PartDialog title={`Foto temuan · ${viewer.index + 1}/${viewer.photos.length}`} onClose={() => setViewer(null)}><img src={galleryMediaUrl(viewer.photos[viewer.index].url)} alt={viewer.photos[viewer.index].caption || "Foto temuan awal"} className="max-h-[70svh] w-full object-contain" referrerPolicy="no-referrer" /><div className="mt-3 flex justify-between"><button className={button} type="button" disabled={!viewer.index} onClick={() => setViewer({ ...viewer, index: viewer.index - 1 })}>Sebelumnya</button><button className={button} type="button" disabled={viewer.index === viewer.photos.length - 1} onClick={() => setViewer({ ...viewer, index: viewer.index + 1 })}>Berikutnya</button></div></PartDialog> : null}
  </section>;
}
