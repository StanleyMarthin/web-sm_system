"use client";

import { useEffect, useRef, useState } from "react";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { fetchUnitPanels } from "@/shared/api/units/units";
import { buildPartTree, flattenParts } from "@/modules/units/part-tree";
import { panelParentChain } from "@/modules/units/components/master-panel-create-form";

export function jobPlanPanelPath(records: UnitPanelRecord[], part: UnitPanelRecord) {
  return [part.category, part.section, ...panelParentChain(records, part.id).map(item => item.name)]
    .filter((name, index, names) => name && names.indexOf(name) === index).join(" / ") + (part.partNumber ? ` · ${part.partNumber}` : "");
}

export function searchJobPlanPanels(records: UnitPanelRecord[], query: string) {
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return records.filter(part => {
    const text = `${jobPlanPanelPath(records, part)} ${part.aliasName ?? ""}`.toLocaleLowerCase();
    return tokens.every(token => text.includes(token));
  });
}

const field = "min-h-11 w-full min-w-0 border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary";

export function JobPlanPanelPicker({ unitId, value, selectedLabel, label = "Panel / part", records: suppliedRecords, disabled = false, onSelect, fallbackOptions = [], onFallbackSelect }: {
  unitId: string; value: string; selectedLabel: string; label?: string; records?: UnitPanelRecord[];
  disabled?: boolean; onSelect: (record: UnitPanelRecord, path: string) => void;
  fallbackOptions?: Array<{ value: string; label: string }>; onFallbackSelect?: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<UnitPanelRecord[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [useFallback, setUseFallback] = useState(false);
  const sequence = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    sequence.current++; setOpen(false); setRecords([]); setQuery(""); setError(null); setLoading(false); setUseFallback(false);
    return () => { sequence.current++; };
  }, [unitId]);
  async function load() {
    setOpen(true); setQuery(""); setError(null); setUseFallback(false);
    if (suppliedRecords) { setRecords(suppliedRecords); return; }
    const request = ++sequence.current;
    setLoading(true);
    try {
      const result = await fetchUnitPanels("", unitId);
      if (request !== sequence.current) return;
      if (result.status === 403 && fallbackOptions.length && onFallbackSelect) { setUseFallback(true); return; }
      if (!result.payload) throw new Error("Panel/part belum dapat dimuat. Coba lagi.");
      setRecords(flattenParts(result.payload.data.tree));
    } catch (cause) { if (request === sequence.current) setError(cause instanceof Error ? cause.message : "Panel/part belum dapat dimuat."); }
    finally { if (request === sequence.current) setLoading(false); }
  }
  const matches = searchJobPlanPanels(records, query);
  const fallbackMatches = fallbackOptions.filter(option => query.trim().toLowerCase().split(/\s+/).every(word => option.label.toLowerCase().includes(word)));
  const visible = new Set(matches.flatMap(part => panelParentChain(records, part.id).map(parent => parent.id)));
  function close() { setOpen(false); trigger.current?.focus(); }
  function select(part: UnitPanelRecord) { onSelect(part, jobPlanPanelPath(records, part)); close(); }
  function branch(part: UnitPanelRecord, parts: UnitPanelRecord[], ancestors: number[] = []) {
    if (!visible.has(part.id) || ancestors.includes(part.id)) return null;
    const children = parts.filter(child => child.parentId === part.id && visible.has(child.id));
    const button = <button type="button" aria-pressed={value === String(part.id)} className="min-h-11 w-full break-words px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary" onClick={() => select(part)}>{part.name}{part.partNumber ? ` · ${part.partNumber}` : ""}</button>;
    return <li key={part.id}>{children.length ? <details open={query ? true : undefined}><summary className="min-h-11 cursor-pointer py-2 text-sm">{part.name}</summary><div className="pl-3">{button}<ul className="border-l border-border pl-3">{children.map(child => branch(child, parts, [...ancestors, part.id]))}</ul></div></details> : button}</li>;
  }
  return <section aria-label={label} className="min-w-0 space-y-2">
    <p className="text-[11px] text-muted-foreground">{label}</p>
    <button ref={trigger} type="button" disabled={disabled || !unitId} aria-expanded={open} className={`${field} break-words py-2 text-left disabled:opacity-50`} onClick={() => open ? close() : void load()}>{selectedLabel || (unitId ? "Pilih atau cari panel/part" : "Pilih unit terlebih dahulu")}</button>
    {open ? <div data-panel-picker-open className="space-y-2 border border-border bg-card p-3" onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <label className="block text-sm">Cari panel/part<input autoFocus aria-label={`Cari ${label.toLowerCase()}`} className={`mt-1 ${field}`} value={query} onChange={event => setQuery(event.target.value)} placeholder="Nama, nomor part, atau jalur induk" /></label>
      {loading ? <p role="status" className="text-sm text-muted-foreground">Memuat susunan panel/part...</p> : useFallback ? <>
        <p className="text-sm text-muted-foreground">Hirarki tidak tersedia untuk akses akun ini. Pilih dari panel/part yang tersedia pada pekerjaan.</p>
        {!fallbackMatches.length ? <p className="text-sm">Panel/part tidak ditemukan.</p> : fallbackMatches.length <= 5 ? <select aria-label={`Pilih ${label.toLowerCase()}`} className={field} value="" onChange={event => { if (event.target.value) { onFallbackSelect?.(event.target.value); close(); } }}><option value="">Pilih panel/part ({fallbackMatches.length})</option>{fallbackMatches.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : <div className="max-h-72 overflow-y-auto">{fallbackMatches.map(option => <button key={option.value} type="button" className={`${field} break-words py-2 text-left`} onClick={() => { onFallbackSelect?.(option.value); close(); }}>{option.label}</button>)}</div>}
      </> : error ? <div role="alert" className="space-y-2 text-sm"><p>{error}</p><button type="button" className={field} onClick={() => void load()}>Muat ulang panel/part</button></div> : !matches.length ? <p className="text-sm text-muted-foreground">Panel/part tidak ditemukan. Ubah pencarian atau tambahkan panel/part baru.</p> : matches.length <= 5 ? <select aria-label={`Pilih ${label.toLowerCase()}`} className={field} value={matches.some(part => String(part.id) === value) ? value : ""} onChange={event => { const part = records.find(item => String(item.id) === event.target.value); if (part) select(part); }}>
        <option value="">Pilih panel/part ({matches.length})</option>{matches.map(part => <option key={part.id} value={part.id}>{jobPlanPanelPath(records, part)}</option>)}
      </select> : <div className="max-h-72 overflow-y-auto">{buildPartTree(records).filter(group => group.parts.some(part => visible.has(part.id))).map(group => <details key={group.category} open={query ? true : undefined}>
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">{group.category}</summary>
        <div className="border-l border-border pl-3">{group.sections.filter(section => section.parts.some(part => visible.has(part.id))).map(section => <details key={section.section} open={query ? true : undefined}>
          <summary className="min-h-11 cursor-pointer py-3 text-sm">{section.section}</summary>
          <ul className="border-l border-border pl-3">{section.parts.filter(part => !section.parts.some(parent => parent.id === part.parentId)).map(part => branch(part, section.parts))}</ul>
        </details>)}</div>
      </details>)}</div>}
      <button type="button" className="min-h-11 px-3 text-sm underline" onClick={close}>Tutup pilihan</button>
    </div> : null}
  </section>;
}
