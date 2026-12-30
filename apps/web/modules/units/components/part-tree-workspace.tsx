"use client";

import type { CreateUnitPanelRequest, UnitPanelActivity, UnitPanelDetail, UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { ChevronDown, ChevronRight, Plus, RefreshCw, Search } from "lucide-react";
import Link from "next/link";
import { catalogComponentCodeSchema } from "@smsystem/contracts/unit-catalog";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createUnitPanel, fetchUnitPanelDetail, fetchUnitPanels } from "@/shared/api/units/units";
import { PartDialog as WorkspaceDialog } from "./part-dialog";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { buildPartTree, flattenParts, partHours, primaryPartActivities, partMatchesSearch } from "../part-tree";
import { MasterPanelCreateForm } from "./master-panel-create-form";
import { PartCreateDialog, partActionLabels, type PartActionPermissions } from "./part-detail-workspace";
import { partActivityLabels } from "../part-workflow";
import { PartActivityDetail } from "./part-activity-detail";
import { PartAddMenu } from "./part-add-menu";
import type { WorkflowCreateType } from "@/modules/workflow-job/workflow-job-create";

interface Props extends PartActionPermissions {
  unitId: string; canManage: boolean; canCreatePanel?: boolean; initialRows?: UnitPanelRecord[]; renderEditor: () => ReactNode;
}
const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 border border-border px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50";

export function PartTreeWorkspace({ unitId, initialRows, renderEditor, ...permissions }: Props) {
  const [rows, setRows] = useState(initialRows ?? []);
  const [loading, setLoading] = useState(initialRows === undefined);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState("");
  const [componentFilter, setComponentFilter] = useState("");
  const [details, setDetails] = useState<Record<number, UnitPanelDetail>>({});
  const [partErrors, setPartErrors] = useState<Record<number, string>>({});
  const pending = useRef(new Set<number>());
  const [busyParts, setBusyParts] = useState<Set<number>>(() => new Set());
  const [selectedPart, setSelectedPart] = useState<number | null>(null);
  const [partCreateType, setPartCreateType] = useState<WorkflowCreateType | null>(null);
  const [selectedActivity, setSelectedActivity] = useState<UnitPanelActivity | null>(null);
  const [create, setCreate] = useState<{ category: string; section: string; parentId: number | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [editor, setEditor] = useState(false);
  const flat = useMemo(() => flattenParts(rows), [rows]);
  const groups = useMemo(() => buildPartTree(rows), [rows]);
  const visibleGroups = groups.filter(group => !componentFilter || group.category === componentFilter);
  const componentOptions = [...new Set([...catalogComponentCodeSchema.options, ...groups.map(group => group.category)])];
  const query = search.trim().toLocaleLowerCase();
  const matches = (part: UnitPanelRecord) => partMatchesSearch(part, flat, query);
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const result = await fetchUnitPanels("", unitId);
      if (!result.payload) throw Error(result.status === 403 ? "Anda tidak memiliki izin melihat Part unit ini." : "Daftar Part belum dapat dimuat.");
      setRows(result.payload.data.tree);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Daftar Part belum dapat dimuat."); }
    finally { setLoading(false); }
  }, [unitId]);
  useEffect(() => { if (initialRows === undefined) void load(); }, [initialRows, load]);
  async function loadPart(id: number) {
    if (pending.current.has(id)) return;
    pending.current.add(id); setBusyParts(new Set(pending.current));
    setPartErrors(current => { const next = { ...current }; delete next[id]; return next; });
    try {
      const result = await fetchUnitPanelDetail("", unitId, id);
      if (!result.payload) throw Error(result.status === 403 ? "Anda tidak memiliki izin melihat aktivitas Part ini." : "Aktivitas Part belum dapat dimuat.");
      setDetails(current => ({ ...current, [id]: result.payload!.data }));
    } catch (cause) { setPartErrors(current => ({ ...current, [id]: cause instanceof Error ? cause.message : "Aktivitas Part belum dapat dimuat." })); }
    finally { pending.current.delete(id); setBusyParts(new Set(pending.current)); }
  }
  function toggle(key: string, partId?: number) {
    setOpen(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });
    if (partId && !details[partId]) void loadPart(partId);
  }
  async function refreshPart() {
    if (selectedPart) await loadPart(selectedPart);
    await load();
  }
  async function reload() {
    await Promise.all([load(), ...Object.keys(details).map(id => loadPart(Number(id)))]);
  }
  async function save(input: CreateUnitPanelRequest) {
    setSaving(true); setError(null);
    try {
      const result = await createUnitPanel(unitId, input);
      if (!result.success) throw Error(result.message);
      setCreate(null); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Part belum dapat disimpan."); }
    finally { setSaving(false); }
  }
  const expanded = (key: string) => Boolean(query) || open.has(key);
  function nameCell(label: string, key: string, depth: number, childCount: number, partId?: number) {
    return <td className="p-0" style={{ paddingLeft: depth * 20 }}><button type="button" aria-expanded={expanded(key)} onClick={() => toggle(key, partId)} className="flex min-h-12 w-full items-start gap-2 px-3 py-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary">
      {expanded(key) ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
      <span className="min-w-0 break-words font-medium">{label}{childCount ? <span className="ml-2 font-normal text-muted-foreground">({childCount})</span> : null}</span>
    </button></td>;
  }
  function metrics(progress: number, status: string, total?: number, remaining?: number, actual?: number) {
    return <><td className="p-3 tabular-nums">{progress}%</td><td className="p-3">{humanizeCodeLabel(status)}</td><td className="p-3 tabular-nums">{partHours(total)}</td><td className="p-3 tabular-nums">{partHours(actual)}</td><td className="p-3 tabular-nums">{partHours(remaining)}</td></>;
  }
  function actions(category: string, section: string, parentId: number | null, id?: number) {
    const allowedActions = ([['COUNTDOWN', permissions.canCreateCountdown, 'Jobdesc / Countdown'], ['WO', permissions.canCreateWo, 'Work Order'], ['PR', permissions.canCreatePr, 'Order / PR'], ['WOV', permissions.canCreateVendor, 'Pekerjaan vendor']] as const).filter(([,allowed]) => allowed);
    return <td className="p-2"><div className="flex justify-end gap-1">
      {id ? <Link className={buttonClass} prefetch={false} href={`/units/${encodeURIComponent(unitId)}/panels/panel-${id}`}>Detail</Link> : null}
      {id ? <PartAddMenu label={`Tambah aktivitas atau anak part di ${flat.find(part => part.id === id)?.name}`} actions={[
        ...(permissions.canCreatePanel ? [{ label: "Anak part", onSelect: () => setCreate({ category, section, parentId }) }] : []),
        ...allowedActions.map(([type,,label]) => ({ label, onSelect: () => { setPartCreateType(type); setSelectedPart(id); if (!details[id]) void loadPart(id); } })),
      ]} /> : permissions.canCreatePanel ? <button className={`${buttonClass} min-w-11`} type="button" aria-label={`Tambah ${section ? "part" : "bagian"} di ${section || category}`} title="Tambah panel / part" onClick={() => setCreate({ category, section, parentId })}><Plus className="h-5 w-5" aria-hidden="true" /></button> : null}
    </div></td>;
  }
  function partRows(part: UnitPanelRecord, siblings: UnitPanelRecord[], depth: number, ancestors = new Set<number>()): ReactNode {
    if (ancestors.has(part.id)) return null;
    const children = siblings.filter(child => child.parentId === part.id);
    const next = new Set(ancestors).add(part.id);
    const show = !query || matches(part) || children.some(child => matches(child));
    if (!show) return null;
    const key = `part:${part.id}`;
    const sourceDetail = details[part.id];
    const detail = sourceDetail ? { ...sourceDetail, activities: primaryPartActivities(sourceDetail.activities) } : undefined;
    const partNotes = detail ? detail.panel.notes : part.notes;
    return <Fragment key={key}>
      <tr className="border-t border-border">{nameCell(part.partNumber ? `${part.name} · ${part.partNumber}` : part.name, key, depth, children.length, part.id)}{metrics(part.progressPercent, part.operationalStatus, part.totalHours, part.remainingHours, part.totalActualHours)}{actions(part.category ?? "", part.section, part.id, part.id)}</tr>
      {expanded(key) ? <>
        {busyParts.has(part.id) ? <tr><td colSpan={7} className="px-5 py-3 text-sm text-muted-foreground" role="status">Memuat aktivitas {part.name}...</td></tr> : null}
        {partErrors[part.id] ? <tr><td colSpan={7} className="px-5 py-3" role="alert">{partErrors[part.id]} <button type="button" onClick={() => void loadPart(part.id)} className="min-h-11 underline">Coba lagi</button></td></tr> : null}
        {partNotes ? <tr className="border-t border-border"><td colSpan={7} style={{ paddingLeft: (depth + 1) * 20 }} className="p-3"><p className="mb-1 text-xs font-medium text-muted-foreground">Hasil pendataan</p><p className="whitespace-pre-wrap break-words text-sm">{partNotes}</p></td></tr> : null}
        {detail?.activities.map(activity => <tr key={`${part.id}:${activity.type}:${activity.id}`} className="border-t border-border bg-muted/25"><td style={{ paddingLeft: (depth + 1) * 20 }} className="p-3"><span className="text-xs text-muted-foreground">{partActivityLabels[activity.type]}</span>{activity.type === "COUNTDOWN" ? <p className="break-words py-2 font-medium">{activity.title}</p> : <button type="button" onClick={() => setSelectedActivity(activity)} className="block min-h-11 w-full break-words py-2 text-left underline decoration-border underline-offset-4">{activity.title}</button>}{activity.type === "COUNTDOWN" ? <p className="text-sm text-muted-foreground">Divisi: {String(activity.metadata.divisionName || "Belum ditentukan")} · PIC: {String(activity.metadata.picName || "Belum ditentukan")}</p> : null}</td><td className="p-3">{activity.metadata.progressPercent == null ? "-" : `${activity.metadata.progressPercent}%`}</td><td className="p-3">{humanizeCodeLabel(activity.status)}</td>{["targetHours", "totalActualHours", "remainingHours"].map(field => <td key={field} className="p-3 tabular-nums">{partHours(activity.metadata[field])}</td>)}<td /></tr>)}
        {detail?.materials?.length ? <tr className="border-t border-border"><td colSpan={7} style={{ paddingLeft: (depth + 1) * 20 }} className="p-3"><Link prefetch={false} href={`/units/${encodeURIComponent(unitId)}/panels/panel-${part.id}#materials`} className="inline-flex min-h-11 items-center underline">Bahan & penggunaan ({detail.materials.length})</Link></td></tr> : null}
        {detail && !detail.activities.length && !detail.materials?.length && !children.length ? <tr><td colSpan={7} className="p-3 text-sm text-muted-foreground" style={{ paddingLeft: (depth + 1) * 20 }}>Belum ada aktivitas. Buka Detail untuk menambahkan pekerjaan atau dokumen.</td></tr> : null}
        {children.map(child => partRows(child, siblings, depth + 1, next))}
      </> : null}
    </Fragment>;
  }
  return <section className="space-y-3 text-foreground">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-semibold">Part & pekerjaan</h2><p className="mt-1 text-sm text-muted-foreground">Pilih komponen, lalu buka bagian dan panel/part untuk melihat item serta pekerjaannya.</p></div>
      <div className="flex flex-wrap gap-2">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Tambah dan data Part">
          {permissions.canCreatePanel ? <button type="button" className={buttonClass} onClick={() => setCreate({ category: componentFilter === "BELUM DITENTUKAN" ? "" : componentFilter, section: "", parentId: null })}>+ Tambah panel / part</button> : null}
          {permissions.canManage ? <button type="button" className={buttonClass} onClick={() => setEditor(true)}>Data Part</button> : null}
        </div>
        <button type="button" className={buttonClass} disabled={loading} onClick={() => void reload()}><RefreshCw className="h-4 w-4" aria-hidden="true" />Muat ulang</button>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-3"><label className="flex min-h-11 items-center gap-2 text-sm">Komponen<select aria-label="Filter komponen" className="min-h-11 max-w-full border border-border bg-card px-3" value={componentFilter} onChange={event => setComponentFilter(event.target.value)}><option value="">Semua komponen</option>{componentOptions.map(component => <option key={component} value={component}>{component}</option>)}</select></label><label className="flex min-w-0 flex-1 items-center gap-2 border border-border bg-card px-3"><Search className="h-4 w-4 shrink-0" aria-hidden="true" /><input aria-label="Cari bagian, panel, part, atau item" className="min-h-11 min-w-0 flex-1 bg-transparent text-sm outline-none" value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari bagian, panel, part, atau item..." /></label><button type="button" className={buttonClass} onClick={() => { setOpen(new Set()); setSearch(""); }}>Tutup semua</button></div>
    {error && !create ? <p role="alert" className="border border-destructive/40 p-3 text-sm">{error}</p> : null}
    {loading ? <p role="status" className="p-4 text-sm">Memuat daftar Part...</p> : <div className="overflow-x-auto border border-border bg-card"><table className="w-full min-w-[1000px] table-fixed text-left text-sm"><thead className="bg-muted"><tr><th className="w-[38%] p-3">Bagian / Panel / Part / Item</th>{["Progres", "Status", "Target", "Aktual", "Sisa"].map(label => <th key={label} className="p-3 font-medium">{label}</th>)}<th className="w-44 p-3 text-right font-medium">Tindakan</th></tr></thead><tbody>{visibleGroups.map(group => {
      if (query && !group.parts.some(matches)) return null;
      const key = `component:${group.category}`;
      return <Fragment key={key}>{group.sections.map(section => {
        if (query && !section.parts.some(matches)) return null;
        const sectionKey = `${key}:section:${section.section}`;
        return <Fragment key={sectionKey}><tr className="border-t border-border bg-muted/25">{nameCell(`${section.section} · ${section.count} part${componentFilter ? "" : ` · ${group.category}`}`, sectionKey, 0, 0)}{metrics(section.progress, section.status, section.totalHours, section.remainingHours, section.totalActualHours)}{actions(group.category === "BELUM DITENTUKAN" ? "" : group.category, section.section, null)}</tr>{expanded(sectionKey) ? section.parts.filter(part => !section.parts.some(candidate => candidate.id === part.parentId)).map(part => partRows(part, section.parts, 1)) : null}</Fragment>;
      })}</Fragment>;
    })}{!visibleGroups.some(group => !query || group.parts.some(matches)) ? <tr><td colSpan={7} className="p-6 text-muted-foreground">{query ? "Tidak ada Part yang sesuai pencarian." : "Belum ada panel atau Part untuk unit ini."}</td></tr> : null}</tbody></table></div>}
    <p className="text-xs text-muted-foreground">Target, Aktual, dan sisa diringkas dari Countdown. Jam ditampilkan dalam jam:menit.</p>
    {selectedPart !== null && partCreateType ? details[selectedPart] ? <PartCreateDialog key={`${selectedPart}:${partCreateType}`} detail={details[selectedPart]} type={partCreateType} onClose={() => { setSelectedPart(null); setPartCreateType(null); }} onCreated={() => { setSelectedPart(null); setPartCreateType(null); void refreshPart(); }} /> : <WorkspaceDialog title={`Tambah ${partActionLabels[partCreateType]}`} onClose={() => { setSelectedPart(null); setPartCreateType(null); }}><p role={partErrors[selectedPart] ? "alert" : "status"}>{partErrors[selectedPart] ?? "Memuat data Part..."}</p>{partErrors[selectedPart] ? <button type="button" className={buttonClass} onClick={() => void loadPart(selectedPart)}>Coba lagi</button> : null}</WorkspaceDialog> : null}
    {selectedActivity ? <WorkspaceDialog title="Detail pekerjaan / dokumen" onClose={() => setSelectedActivity(null)}><PartActivityDetail key={`${selectedActivity.type}:${selectedActivity.id}`} activity={selectedActivity} /></WorkspaceDialog> : null}
    {create ? <MasterPanelCreateForm records={flat} initialCategory={create.category} initialSection={create.section} initialParentId={create.parentId} lockContext={Boolean(create.category)} isSaving={saving} error={error} onClose={() => { setCreate(null); setError(null); }} onSubmit={save} /> : null}
    {editor ? <WorkspaceDialog title="Ubah data panel / part" onClose={() => { setEditor(false); void reload(); }}>{renderEditor()}</WorkspaceDialog> : null}
  </section>;
}
