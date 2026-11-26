"use client";

import type { ColDef, ColGroupDef, ICellRendererParams } from "ag-grid-community";
import { Pencil, RefreshCcw, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkHoursMetadata } from "@smsystem/contracts/monitoring";
import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import { workHoursWeekDates } from "@smsystem/contracts/monitoring";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { ActionButton, CompactDateInput, PageHeader } from "@/shared/ui/compact";
import { minutesToDuration, timeFromDateTime, toLocalDateValue } from "@/modules/job-plan/job-plan-planner";
import { parseSmsDurationMinutes } from "@/shared/datagrid/parsers";
import { deleteWorkHoursControl, fetchWorkHoursMetadata, fetchWorkHoursPlans, saveWorkHoursControl, workHoursChangedEvent } from "@/shared/api/monitoring/work-hours";
import { buildWorkHoursReport, type WorkHoursMode, type WorkHoursRework, type WorkHoursRow } from "../work-hours";

const labelDate = (date: string, full = false) => new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", weekday: full ? "long" : "short", day: "numeric", month: "short" }).format(new Date(`${date}T00:00:00Z`));
const fieldClass = "h-9 w-full border border-border bg-background px-2 text-[13px] text-foreground";

export function WorkHoursShell({ userId, initialDate }: { userId: string; initialDate?: string }) {
  const [date, setDate] = useState(initialDate ?? toLocalDateValue());
  const weekStart = workHoursWeekDates(date)[0]!;
  const [unitId, setUnitId] = useState("");
  const [rework, setRework] = useState<WorkHoursRework>("all");
  const [search, setSearch] = useState("");
  const [state, setState] = useState<{ metadata: WorkHoursMetadata; plans: JobPlanRuntimeReadItem[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ employeeId: string; date: string; mode: WorkHoursMode; unitId: string | null } | null>(null);
  const [editing, setEditing] = useState(false);
  const [normalText, setNormalText] = useState("");
  const [overtimeText, setOvertimeText] = useState("");
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const requestId = useRef(0);
  const inFlight = useRef(false);
  const [now, setNow] = useState(() => new Date());
  const dialog = useRef<HTMLDialogElement>(null);

  const load = useCallback(async (background = false) => {
    if (background && inFlight.current) return false;
    inFlight.current = true;
    const request = ++requestId.current;
    if (!background) setLoading(true);
    setError(null);
    try {
      const [metadata, plans] = await Promise.all([fetchWorkHoursMetadata(weekStart), fetchWorkHoursPlans(userId, weekStart)]);
      if (request !== requestId.current) return false;
      setState({ metadata, plans });
      setNow(new Date());
      return true;
    } catch (failure) {
      if (request === requestId.current) { if (!background) setState(null); setError(failure instanceof Error ? failure.message : "Jam karyawan belum bisa dimuat."); }
      return false;
    } finally { if (request === requestId.current) { inFlight.current = false; setLoading(false); } }
  }, [userId, weekStart]);
  useEffect(() => {
    void load();
    const refresh = () => { if (!document.hidden && !dialog.current?.open) void load(true); };
    const timer = window.setInterval(() => { if (!document.hidden) setNow(new Date()); refresh(); }, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener(workHoursChangedEvent, refresh);
    document.addEventListener("visibilitychange", refresh);
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(workHoursChangedEvent);
    if (channel) channel.onmessage = refresh;
    return () => {
      requestId.current++; inFlight.current = false;
      window.clearInterval(timer); channel?.close();
      window.removeEventListener("focus", refresh);
      window.removeEventListener(workHoursChangedEvent, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);
  useEffect(() => {
    if (selected) dialog.current?.showModal();
    else dialog.current?.close();
  }, [selected]);

  const report = useMemo(() => state ? buildWorkHoursReport(state.metadata, state.plans, { unitId, rework }, now) : null, [state, unitId, rework, now]);
  const rows = useMemo(() => report?.rows.filter((row) => `${row.employeeName} ${row.divisionName}`.toLocaleLowerCase("id").includes(search.toLocaleLowerCase("id"))) ?? [], [report, search]);
  const totals = rows.reduce((sum, row) => ({ normal: sum.normal + row.normalMinutes, overtime: sum.overtime + row.overtimeMinutes, all: sum.all + row.totalMinutes }), { normal: 0, overtime: 0, all: 0 });
  const employee = selected ? report?.rows.find((row) => row.employeeId === selected.employeeId) : undefined;
  const control = selected ? state?.metadata.controls.find((record) => record.employeeId === selected.employeeId && record.workDate === selected.date) : undefined;
  const actualTotal = selected ? report?.actualTotals.get(`${selected.employeeId}|${selected.date}`) ?? { normal: 0, overtime: 0 } : { normal: 0, overtime: 0 };
  const detailEntries = selected ? report?.entries.filter((entry) => entry.employeeId === selected.employeeId && entry.workDate === selected.date && entry.mode === selected.mode && (selected.unitId === null || entry.unitId === selected.unitId)) ?? [] : [];
  const groups = new Map<string, { unitId: string | null; name: string; minutes: number; note: string }>();
  for (const entry of detailEntries) {
    const key = entry.unitId ?? "control";
    const group = groups.get(key) ?? { unitId: entry.unitId, name: entry.unitName, minutes: 0, note: entry.kind === "control" ? entry.note : "" };
    group.minutes += entry.minutes; groups.set(key, group);
  }
  const canEdit = Boolean(employee?.canManageHours && state?.metadata.canManageControlHours && state.metadata.storageAvailable && selected && selected.date <= toLocalDateValue());

  const openCell = useCallback((row: WorkHoursRow, day: string, mode: WorkHoursMode) => {
    setEditing(false); setFormError(null); setConfirmDelete(false);
    setSelected({ employeeId: row.employeeId, date: day, mode, unitId: unitId || null });
  }, [unitId]);
  const columns = useMemo<Array<ColDef<WorkHoursRow> | ColGroupDef<WorkHoursRow>>>(() => [
    { headerName: "Nama karyawan", field: "employeeName", pinned: "left", minWidth: 190, width: 210, filter: "agTextColumnFilter" },
    ...(state?.metadata.dates ?? workHoursWeekDates(date)).map((day): ColGroupDef<WorkHoursRow> => ({
      headerName: labelDate(day), marryChildren: true, children: ([ ["normal", "Normal"], ["overtime", "Lembur"] ] as const).map(([mode, label]) => ({
        colId: `${day}-${mode}`, headerName: label, width: 92, minWidth: 82, filter: false,
        valueGetter: ({ data }) => data?.days[day]?.[mode] ?? 0,
        valueFormatter: ({ value }) => value ? minutesToDuration(Number(value)) : "-",
        cellRenderer: ({ data, value }: ICellRendererParams<WorkHoursRow>) => data ? <button type="button" className="h-full w-full text-right font-mono text-app-accent-ink underline-offset-2 hover:underline focus-visible:underline" aria-label={`${data.employeeName}, ${labelDate(day, true)}, ${label}, ${minutesToDuration(Number(value ?? 0))}`} onClick={() => openCell(data, day, mode)}>{value ? minutesToDuration(Number(value)) : "-"}</button> : null,
      })),
    })),
    { headerName: "Total", marryChildren: true, children: [
      { headerName: "Normal", field: "normalMinutes", width: 100 }, { headerName: "Lembur", field: "overtimeMinutes", width: 100 }, { headerName: "Semua", field: "totalMinutes", width: 105 },
    ].map((column) => ({ ...column, pinned: "right" as const, filter: false, valueFormatter: ({ value }: { value: unknown }) => minutesToDuration(Number(value ?? 0)), cellClass: "text-right font-mono font-semibold" })) },
  ], [state?.metadata.dates, date, openCell]);

  function startEditing() {
    if (!canEdit || !selected) return;
    setNormalText(minutesToDuration(control?.normalMinutes ?? Math.max(actualTotal?.normal ?? 0, state?.metadata.defaultNormalMinutes[selected.date] ?? 0)));
    setOvertimeText(minutesToDuration(control?.overtimeMinutes ?? actualTotal?.overtime ?? 0));
    setNote(control?.note ?? ""); setFormError(null); setConfirmDelete(false); setEditing(true);
  }
  async function save() {
    if (!selected || !canEdit || saving) return;
    const normal = parseSmsDurationMinutes(normalText, "Jam normal");
    const overtime = parseSmsDurationMinutes(overtimeText, "Jam lembur");
    if (normal.error || overtime.error || normal.value == null || overtime.value == null) { setFormError(normal.error || overtime.error || "Isi jam normal dan lembur dalam format HH:mm."); return; }
    if (!note.trim()) { setFormError("Catatan wajib diisi."); return; }
    setSaving(true); setFormError(null);
    try {
      await saveWorkHoursControl({ employeeId: selected.employeeId, workDate: selected.date, normalMinutes: normal.value, overtimeMinutes: overtime.value, note: note.trim(), expectedVersion: control?.version ?? null });
      if (await load()) { setEditing(false); setSelected(null); }
      else setFormError("Jam tersimpan, tetapi tampilan belum bisa dimuat ulang. Tutup dan coba muat ulang.");
    } catch (failure) { setFormError(failure instanceof Error ? failure.message : "Jam belum tersimpan."); }
    finally { setSaving(false); }
  }
  async function remove() {
    if (!control || !canEdit || saving) return;
    setSaving(true); setFormError(null);
    try { await deleteWorkHoursControl(control.id, control.version); if (await load()) setSelected(null); else setFormError("Catatan dihapus, tetapi tampilan belum bisa dimuat ulang."); }
    catch (failure) { setFormError(failure instanceof Error ? failure.message : "Catatan belum bisa dihapus."); }
    finally { setSaving(false); }
  }

  return <div className="space-y-3">
    <PageHeader eyebrow="Monitoring" title={unitId ? state?.metadata.units.find((unit) => unit.value === unitId)?.label ?? "Jam Karyawan" : "Jam Karyawan · All Unit"} actions={<ActionButton onClick={() => void load()} disabled={loading}><RefreshCcw className="h-3.5 w-3.5" />Muat ulang</ActionButton>} />
    <div className="flex flex-wrap items-end gap-3 border border-border bg-card p-3">
      <div><span className="text-[11px] text-muted-foreground">Minggu kerja</span><div className="mt-1 flex items-center gap-1">
        <CompactDateInput value={weekStart} dayStep={7} panelAlign="left" onChange={(value) => { setSelected(null); setDate(value); }} />
      </div></div>
      <label className="min-w-48 flex-1 text-[11px] text-muted-foreground">Unit<select className={`mt-1 ${fieldClass}`} value={unitId} onChange={(event) => setUnitId(event.target.value)}><option value="">All Unit</option>{state?.metadata.units.map((unit) => <option key={unit.value} value={unit.value}>{unit.label}</option>)}</select></label>
      <label className="text-[11px] text-muted-foreground">Pekerjaan<select className={`mt-1 ${fieldClass}`} value={rework} onChange={(event) => setRework(event.target.value as WorkHoursRework)}><option value="all">Semua</option><option value="without">Tanpa pengulangan</option><option value="only">Pengulangan saja</option></select></label>
      <label className="text-[11px] text-muted-foreground">Cari karyawan<input className={`mt-1 ${fieldClass}`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nama atau divisi" /></label>
    </div>
    <p className="text-[12px] text-muted-foreground">{loading ? "Memuat jam kerja..." : error ? "Ringkasan jam belum tersedia." : `Senin–Minggu · Normal ${minutesToDuration(totals.normal)} · Lembur ${minutesToDuration(totals.overtime)} · Total ${minutesToDuration(totals.all)}`}</p>
    <p className="text-[12px] text-muted-foreground">Jam aktual diperbarui otomatis. Monitoring mengisi jam kontrol sesuai jadwal normal; koreksi total harian menggantikannya.</p>
    {unitId ? <p className="text-[12px] text-muted-foreground">Jam kontrol semua unit hanya ditampilkan pada All Unit.</p> : null}
    {state && !state.metadata.storageAvailable ? <p role="status" className="border border-border p-3 text-[13px]">Penyimpanan jam kontrol belum tersedia. Jam jobdesc tetap ditampilkan; tambah dan ubah jam kontrol belum aktif.</p> : null}
    {error ? <div role="alert" className="border border-destructive/30 p-3 text-sm text-destructive">{error}</div> : null}
    <SmsAgGrid<WorkHoursRow> rowData={loading ? [] : rows} columnDefs={columns} loading={loading} getRowId={({ data }) => data.employeeId} heightClassName="h-[calc(100vh-310px)] min-h-96" emptyMessage={error ? "Data belum berhasil dimuat." : "Belum ada karyawan dalam cakupan akses ini."} />
    <dialog ref={dialog} aria-labelledby="work-hours-detail-title" onCancel={(event) => { if (saving) event.preventDefault(); else setSelected(null); }} onClose={() => setSelected(null)} className="m-auto max-h-[90vh] w-[min(94vw,760px)] overflow-auto border border-border bg-card p-0 text-foreground backdrop:bg-black/50">
      {selected ? <div className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-3"><div><h2 id="work-hours-detail-title" className="text-base font-semibold">{employee?.employeeName ?? "Karyawan"}</h2><p className="text-sm text-muted-foreground">{labelDate(selected.date, true)} · {selected.mode === "normal" ? "Normal" : "Lembur"}</p></div><button type="button" aria-label="Tutup rincian jam" disabled={saving} onClick={() => setSelected(null)} className="p-2"><X className="h-5 w-5" /></button></div>
        {!editing ? <>
          {!unitId && selected.unitId !== null ? <ActionButton onClick={() => setSelected({ ...selected, unitId: null })}>Semua unit pada tanggal ini</ActionButton> : null}
          {selected.unitId === null ? <div className="divide-y divide-border border border-border">{[...groups.values()].map((group) => <div key={group.unitId ?? "control"} className="flex justify-between gap-3 p-3">{group.unitId !== null ? <button type="button" className="text-left text-app-accent-ink hover:underline" onClick={() => setSelected({ ...selected, unitId: group.unitId })}>{group.name}</button> : <div><span>{group.name}</span>{group.note ? <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{group.note}</p> : null}</div>}<span className="font-mono">{minutesToDuration(group.minutes)}</span></div>)}</div> : <div className="space-y-3">{detailEntries.map((entry) => <div key={entry.id} className="border border-border p-3"><div className="flex justify-between gap-3"><span>{entry.jobDescription}{entry.isRework ? <span className="ml-2 border border-border px-1.5 text-xs">Pengulangan</span> : null}</span><span className="font-mono">{minutesToDuration(entry.minutes)}</span></div><p className="mt-1 text-xs text-muted-foreground">{entry.unitName} · {entry.panelName} · {entry.actualStart ? timeFromDateTime(entry.actualStart) : "-"}–{entry.actualFinish ? timeFromDateTime(entry.actualFinish) : "Berjalan / jeda"}</p>{entry.note ? <p className="mt-2 whitespace-pre-wrap text-sm">{entry.note}</p> : null}</div>)}</div>}
          {!detailEntries.length ? <p className="text-sm text-muted-foreground">Belum ada jam kerja sesuai pilihan ini.</p> : null}
          {control ? <div className="text-sm"><p>Total harian tersimpan: normal {minutesToDuration(control.normalMinutes)}, lembur {minutesToDuration(control.overtimeMinutes)}.</p><p className="mt-1 whitespace-pre-wrap text-muted-foreground">{control.note}</p></div> : null}
          {canEdit ? <ActionButton onClick={startEditing}><Pencil className="h-3.5 w-3.5" />{control ? "Ubah total jam harian" : "Isi total jam harian"}</ActionButton> : null}
        </> : <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <p className="text-sm text-muted-foreground">Isi total kerja pada hari ini, termasuk jobdesc. Jobdesc tercatat: normal {minutesToDuration(actualTotal?.normal ?? 0)}, lembur {minutesToDuration(actualTotal?.overtime ?? 0)}. Sisa dari total ini menjadi jam kontrol All Unit. Total yang lebih kecil tidak mengurangi jam jobdesc.</p>
          <div className="grid grid-cols-2 gap-3"><label className="text-sm">Total normal (HH:mm)<input className={`mt-1 ${fieldClass}`} value={normalText} onChange={(event) => setNormalText(event.target.value)} disabled={saving} /></label><label className="text-sm">Total lembur (HH:mm)<input className={`mt-1 ${fieldClass}`} value={overtimeText} onChange={(event) => setOvertimeText(event.target.value)} disabled={saving} /></label></div>
          <label className="block text-sm">Catatan<textarea className={`mt-1 min-h-20 ${fieldClass}`} value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} required disabled={saving} /></label>
          <div className="flex flex-wrap gap-2"><ActionButton type="submit" disabled={saving}>{saving ? "Menyimpan..." : "Simpan"}</ActionButton><ActionButton onClick={() => setEditing(false)} disabled={saving}>Batal</ActionButton>{control ? <ActionButton onClick={() => setConfirmDelete(true)} disabled={saving}>Hapus catatan kontrol</ActionButton> : null}</div>
          {confirmDelete ? <div className="border border-border p-3 text-sm">Hapus koreksi total harian ini? Jam jobdesc tetap tersimpan dan jam kontrol dari monitoring mengikuti jadwal kembali.<div className="mt-2 flex gap-2"><ActionButton onClick={() => void remove()} disabled={saving}>Ya, hapus</ActionButton><ActionButton onClick={() => setConfirmDelete(false)} disabled={saving}>Batal hapus</ActionButton></div></div> : null}
        </form>}
        {formError ? <p role="alert" className="text-sm text-destructive">{formError}</p> : null}
      </div> : null}
    </dialog>
  </div>;
}
