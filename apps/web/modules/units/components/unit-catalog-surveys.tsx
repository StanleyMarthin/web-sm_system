"use client";

import type { CatalogSurveyRow } from "@smsystem/contracts/unit-catalog";
import type { ColDef, ICellRendererParams } from "ag-grid-community";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { galleryPreviewUrl, isDriveUrl } from "@/modules/gallery/gallery-media";
import { getProxiedImageUrl } from "@/shared/api/config/config";
import { fetchUnitCatalogSurveys } from "@/shared/api/units/unit-catalog";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { PartDialog } from "./part-dialog";
import { splitPartSurveyNotes } from "./part-survey-notes";

type SurveyGridRow = CatalogSurveyRow & { finding: string; repair: string };
const buttonClass = "inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40";

export function UnitCatalogSurveys({ unitId }: { unitId: string }) {
  const [rows, setRows] = useState<SurveyGridRow[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [gallery, setGallery] = useState<{ row: SurveyGridRow; index: number } | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [failedFull, setFailedFull] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(null); setRows([]); setGallery(null);
    void fetchUnitCatalogSurveys(unitId).then(items => {
      if (active) setRows(items.map(row => ({ ...row, ...splitPartSurveyNotes(row.notes) })));
    }).catch(() => { if (active) setError("Pendataan belum dapat dimuat. Coba lagi."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [unitId, attempt]);
  const columns = useMemo<ColDef<SurveyGridRow>[]>(() => [
    { field: "itemName", headerName: "Nama item / part", minWidth: 200, flex: 1.1,
      getQuickFilterText: ({ data }) => [data.itemName, data.componentName, data.panelName].join(" ") },
    { field: "partNumber", headerName: "Nomor part", minWidth: 140, flex: 0.7, valueFormatter: ({ value }) => value || "-" },
    { field: "finding", headerName: "Temuan awal", minWidth: 210, flex: 1.3, valueFormatter: ({ value }) => value || "-" },
    { field: "repair", headerName: "Langkah pengerjaan", minWidth: 210, flex: 1.3, valueFormatter: ({ value }) => value || "-" },
    { colId: "photos", headerName: "Foto", minWidth: 156, width: 156, sortable: false, filter: false,
      cellRenderer: ({ data }: ICellRendererParams<SurveyGridRow>) => data ? <div className="flex min-h-16 items-center gap-1 py-1">
        {data.photos.length ? data.photos.slice(0, 2).map((photo, index) => <button key={photo.url} type="button" aria-haspopup="dialog" aria-label={`Lihat foto ${index + 1}: ${data.itemName}`} onClick={() => setGallery({ row: data, index })} className="relative h-14 w-14 shrink-0 overflow-hidden rounded border border-border focus-visible:outline-2 focus-visible:outline-primary">
          {galleryPreviewUrl(photo.url) && !failed.includes(photo.url) ? <img src={galleryPreviewUrl(photo.url)!} alt={photo.caption || `Foto temuan awal ${data.itemName}`} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(current => [...current, photo.url])} className="h-full w-full object-cover" /> : <span className="text-xs">Buka foto</span>}
          {index === 1 && data.photos.length > 2 ? <span className="absolute inset-0 flex items-center justify-center bg-black/60 text-white">+{data.photos.length - 1}</span> : null}
        </button>) : <span className="text-muted-foreground">-</span>}
      </div> : null },
    { colId: "detail", headerName: "Detail", minWidth: 90, width: 90, flex: 0, sortable: false, filter: false,
      cellRenderer: ({ data }: ICellRendererParams<SurveyGridRow>) => data?.masterPanelId ? <Link className="inline-flex min-h-11 items-center text-primary underline underline-offset-4" href={`/units/${encodeURIComponent(unitId)}/panels/panel-${data.masterPanelId}`} aria-label={`Detail part ${data.itemName}`}>Detail</Link> : <span title="Belum terhubung ke Tracking Panel & Part">-</span> },
  ], [unitId, failed]);
  const photo = gallery?.row.photos[gallery.index];
  const url = photo ? (isDriveUrl(photo.url) ? galleryPreviewUrl(photo.url) : getProxiedImageUrl(photo.url)) : null;
  return <section aria-label="Pendataan unit" className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-semibold">Pendataan</h2><p className="text-sm text-muted-foreground">{loading ? "Memuat…" : `${rows.length} part sudah didata`}</p></div>
      <input aria-label="Cari pendataan" placeholder="Cari komponen, bagian, part, nomor part, atau temuan" value={search} onChange={event => setSearch(event.target.value)} className="min-h-11 w-full rounded-lg border border-border bg-background px-3 text-sm sm:w-96" />
    </div>
    {error ? <div role="alert" className="space-y-2"><p>{error}</p><button type="button" className={buttonClass} onClick={() => setAttempt(value => value + 1)}>Coba lagi</button></div> : <SmsAgGrid<SurveyGridRow> rowData={rows} columnDefs={columns} loading={loading} quickFilterText={search} getRowId={({ data }) => data.id} defaultColDef={{ wrapText: true, autoHeight: true, cellStyle: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: "1.5", paddingTop: "8px", paddingBottom: "8px" } }} rowHeight={88} heightClassName="h-[clamp(20rem,65dvh,48rem)]" emptyMessage="Belum ada part yang sudah didata." />}
    {gallery && photo ? <PartDialog title={`Foto temuan awal · ${gallery.row.itemName}`} onClose={() => setGallery(null)}>
      <div className="space-y-3">
        {url && !failedFull.includes(photo.url) ? <img key={photo.url} src={url} alt={photo.caption || gallery.row.itemName} referrerPolicy="no-referrer" onError={() => setFailedFull(current => [...current, photo.url])} className="max-h-[65svh] w-full object-contain" /> : <div role="status" className="space-y-3 p-6 text-center"><p>Foto belum dapat ditampilkan.</p><button type="button" className={buttonClass} onClick={() => setFailedFull(current => current.filter(item => item !== photo.url))}>Coba lagi</button></div>}
        {photo.caption ? <p className="whitespace-pre-wrap break-words text-sm">{photo.caption}</p> : null}
        {gallery.row.photos.length > 1 ? <div className="flex items-center justify-between gap-3">
          <button type="button" className={buttonClass} disabled={gallery.index === 0} onClick={() => setGallery({ ...gallery, index: gallery.index - 1 })}>Sebelumnya</button>
          <p aria-live="polite" className="text-sm">Foto {gallery.index + 1} dari {gallery.row.photos.length}</p>
          <button type="button" className={buttonClass} disabled={gallery.index === gallery.row.photos.length - 1} onClick={() => setGallery({ ...gallery, index: gallery.index + 1 })}>Berikutnya</button>
        </div> : null}
      </div>
    </PartDialog> : null}
  </section>;
}
