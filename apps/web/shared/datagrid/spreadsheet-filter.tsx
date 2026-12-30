"use client";

import type { ColDef, ColGroupDef, IDoesFilterPassParams } from "ag-grid-community";
import { useGridFilter, type CustomFilterProps, type CustomFloatingFilterProps } from "ag-grid-react";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { SpreadsheetRowsController } from "./complete-grid-rows";

export function positionSpreadsheetFilterPopup(popup: HTMLElement) {
  if (!popup.querySelector(".sms-spreadsheet-filter")) return;
  popup.classList.add("sms-spreadsheet-popup");
  const view = popup.ownerDocument.defaultView;
  if (!view) return;
  const viewport = view.visualViewport;
  const left = (viewport?.offsetLeft ?? 0) + 12;
  const top = (viewport?.offsetTop ?? 0) + 12;
  const width = (viewport?.width ?? view.innerWidth) - 24;
  const height = Math.max(0, (viewport?.height ?? view.innerHeight) - 24);
  popup.style.setProperty("--sms-filter-max-height", `${height}px`);
  const bounds = popup.getBoundingClientRect();
  const x = Math.max(left, Math.min(bounds.left, left + width - bounds.width));
  const y = Math.max(top, Math.min(bounds.top, top + height - bounds.height));
  popup.style.left = `${(parseFloat(popup.style.left) || 0) + x - bounds.left}px`;
  popup.style.top = `${(parseFloat(popup.style.top) || 0) + y - bounds.top}px`;
}

export interface SpreadsheetFilterModel {
  filterType: "set";
  values: string[];
  exclude?: boolean;
}
export interface SpreadsheetFilterOption { value: string; label: string }
export type SpreadsheetFilterValues = (input: { field: string; search: string; signal: AbortSignal }) => Promise<{ values: SpreadsheetFilterOption[] }>;

export function spreadsheetValue(value: unknown): string {
  return value == null ? "" : String(value).toLocaleUpperCase("id-ID");
}
export function matchesSpreadsheetFilter(model: SpreadsheetFilterModel | null, value: unknown): boolean {
  if (!model) return true;
  const included = model.values.includes(spreadsheetValue(value));
  return model.exclude ? !included : included;
}
export function toggleSpreadsheetValue(model: SpreadsheetFilterModel, value: string): SpreadsheetFilterModel {
  return { ...model, values: model.values.includes(value) ? model.values.filter(item => item !== value) : [...model.values, value] };
}
export function spreadsheetSearchSelection(model: SpreadsheetFilterModel, values: string[], search: string): SpreadsheetFilterModel {
  return search.trim() && model.exclude ? { filterType: "set", values: values.filter(value => matchesSpreadsheetFilter(model, value)) } : model;
}
function summary(model: SpreadsheetFilterModel | null) {
  if (!model) return "Semua";
  return model.exclude ? `Semua kecuali ${model.values.length}` : `${model.values.length} dipilih`;
}

export function SpreadsheetColumnFilter({ api, column, getValue, doesRowPassOtherFilter, model, onModelChange, getFilterValues, filterRows }: CustomFilterProps<unknown, unknown, SpreadsheetFilterModel> & { getFilterValues?: SpreadsheetFilterValues; filterRows?: SpreadsheetRowsController }) {
  const [draft, setDraft] = useState<SpreadsheetFilterModel>(model ?? { filterType: "set", values: [], exclude: true });
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<SpreadsheetFilterOption[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const allCheckbox = useRef<HTMLInputElement>(null);
  const close = useRef<(() => void) | undefined>(undefined);
  const preparationAbort = useRef<AbortController | null>(null);
  const refresh = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    if (!open) return;
    const popup = root.current?.closest<HTMLElement>(".ag-popup-child");
    const view = popup?.ownerDocument.defaultView;
    if (!popup || !view) return;
    const reposition = () => positionSpreadsheetFilterPopup(popup);
    reposition();
    const observer = new ResizeObserver(reposition);
    observer.observe(popup);
    view.addEventListener("resize", reposition);
    view.addEventListener("scroll", reposition, true);
    view.visualViewport?.addEventListener("resize", reposition);
    view.visualViewport?.addEventListener("scroll", reposition);
    return () => {
      observer.disconnect();
      view.removeEventListener("resize", reposition);
      view.removeEventListener("scroll", reposition, true);
      view.visualViewport?.removeEventListener("resize", reposition);
      view.visualViewport?.removeEventListener("scroll", reposition);
    };
  }, [open]);

  const doesFilterPass = useCallback(({ node }: IDoesFilterPassParams) => matchesSpreadsheetFilter(model, getValue(node)), [model, getValue]);
  useGridFilter({
    doesFilterPass,
    getModelAsString: summary,
    onNewRowsLoaded: refresh,
    onAnyFilterChanged: refresh,
    afterGuiAttached: (params) => {
      close.current = params?.hidePopup; setOpen(true);
      setDraft(model ?? { filterType: "set", values: [], exclude: true });
      setSearch(""); refresh(); input.current?.focus();
    },
    afterGuiDetached: () => { preparationAbort.current?.abort(); setOpen(false); filterRows?.close(); },
  });

  const localOptions = useCallback(() => {
    const values = new Map<string, string>();
    api.forEachLeafNode(node => {
      if (!node.data || !doesRowPassOtherFilter(node)) return;
      const value = spreadsheetValue(getValue(node));
      if (!values.has(value)) values.set(value, value === "" ? "(Kosong)" : String(api.getCellValue({ rowNode: node, colKey: column, useFormatter: true }) ?? value));
    });
    return [...values].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, "id", { numeric: true }));
  }, [api, column, getValue, doesRowPassOtherFilter]);

  const preparationComplete = useEffectEvent(() => {
    if (!getFilterValues) setOptions(localOptions());
  });

  useEffect(() => {
    if (!open || !filterRows) return;
    const abort = new AbortController();
    preparationAbort.current = abort;
    setPreparing(true); setPrepareError(null);
    void filterRows.prepare(abort.signal).then(() => {
      if (!abort.signal.aborted) preparationComplete();
    }).catch(() => {
      if (!abort.signal.aborted) setPrepareError("Daftar nilai belum bisa dimuat.");
    }).finally(() => { if (!abort.signal.aborted) setPreparing(false); });
    return () => { abort.abort(); if (preparationAbort.current === abort) preparationAbort.current = null; };
  }, [open, filterRows, retry]);

  useEffect(() => {
    if (!open || preparing || prepareError) return;
    if (!getFilterValues) {
      setOptions(localOptions());
      return;
    }
    const abort = new AbortController();
    setLoading(true); setError(null);
    const timer = setTimeout(() => {
      void getFilterValues({ field: column.getColId(), search, signal: abort.signal }).then(result => {
        if (!abort.signal.aborted) { setOptions(result.values); }
      }).catch(() => {
        if (!abort.signal.aborted) setError("Daftar nilai belum bisa dimuat.");
      }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    }, 150);
    return () => { clearTimeout(timer); abort.abort(); setLoading(false); };
  }, [getFilterValues, search, revision, open, preparing, prepareError, localOptions, column]);

  const matching = getFilterValues ? options : options.filter(option => option.label.toLocaleLowerCase("id-ID").includes(search.toLocaleLowerCase("id-ID")));
  const appliedDraft = spreadsheetSearchSelection(draft, matching.map(option => option.value), search);
  const selectionTooLarge = Boolean(getFilterValues) && (appliedDraft.values.length > 1000 || encodeURIComponent(JSON.stringify(appliedDraft.values)).length > 6000);
  const selected = (value: string) => matchesSpreadsheetFilter(draft, value);
  const all = !search && draft.exclude && draft.values.length === 0 || matching.length > 0 && matching.every(option => selected(option.value));
  const partial = !all && matching.some(option => selected(option.value));
  useEffect(() => { if (allCheckbox.current) allCheckbox.current.indeterminate = partial; }, [partial]);

  function selectAll(checked: boolean) {
    if (!search) { setDraft({ filterType: "set", values: [], exclude: checked }); return; }
    setDraft(current => matching.reduce((next, option) => matchesSpreadsheetFilter(next, option.value) === checked ? next : toggleSpreadsheetValue(next, option.value), current));
  }
  function apply(value: SpreadsheetFilterModel | null) {
    filterRows?.filterChanged(value !== null || Object.keys(api.getFilterModel()).some(field => field !== column.getColId()));
    onModelChange(value); close.current?.();
  }
  const busy = loading || preparing;
  const failure = prepareError ?? error;

  return <div ref={root} className="sms-spreadsheet-filter bg-popover p-3 text-popover-foreground" aria-label={`Filter ${column.getColDef().headerName ?? column.getColId()}`}>
    <input ref={input} maxLength={getFilterValues ? 100 : undefined} aria-label="Cari nilai filter" value={search} onChange={event => { setSearch(event.target.value); }} placeholder="Cari nilai..." className="mb-2 min-h-11 w-full shrink-0 border bg-background px-2 text-foreground" />
    <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-3 border-b border-border pb-1">
      <input ref={allCheckbox} type="checkbox" checked={all} onChange={event => selectAll(event.target.checked)} />{search ? "Pilih semua hasil yang tampil" : "Pilih semua"}
    </label>
    <div className="my-2 min-h-0 overflow-auto overscroll-contain" aria-label="Daftar nilai filter" aria-busy={busy}>
      {busy ? <p role="status" className="py-3 text-muted-foreground">Memuat daftar nilai...</p> : failure ? <div role="alert"><p>{failure}</p><button type="button" onClick={() => { setRetry(value => value + 1); refresh(); }} className="min-h-11 underline">Coba lagi</button></div> : matching.length === 0 ? <p className="py-3 text-muted-foreground">{search ? "Nilai tidak ditemukan." : "Belum ada nilai."}</p> : matching.map(option => <label key={option.value} className="flex min-h-11 cursor-pointer items-center gap-3 py-1 hover:bg-muted">
        <input type="checkbox" className="shrink-0" checked={selected(option.value)} onChange={() => setDraft(current => toggleSpreadsheetValue(current, option.value))} /><span className="min-w-0 break-words">{option.label}</span>
      </label>)}
    </div>
    {selectionTooLarge ? <p role="alert" className="shrink-0 pb-2 text-destructive">Pilihan terlalu banyak. Pilih semua, lalu hilangkan nilai yang tidak diperlukan.</p> : null}
    <div className="flex shrink-0 justify-end gap-2 border-t border-border pt-2">
      <button type="button" onClick={() => apply(null)} className="min-h-11 border border-border px-3 hover:bg-muted">Reset</button>
      <button type="button" disabled={busy || Boolean(failure) || selectionTooLarge} onClick={() => apply(appliedDraft.exclude && appliedDraft.values.length === 0 ? null : appliedDraft)} className="min-h-11 border border-primary bg-primary px-3 text-primary-foreground disabled:opacity-50">Terapkan</button>
    </div>
  </div>;
}

export function SpreadsheetFloatingFilter({ model, showParentFilter }: CustomFloatingFilterProps<never, unknown, unknown, SpreadsheetFilterModel>) {
  return <button type="button" onClick={() => showParentFilter()} title={summary(model)} className="h-7 w-full truncate border border-border bg-background px-2 text-left text-xs text-foreground">{summary(model)}</button>;
}

const standardFilters = new Set<unknown>([true, "agTextColumnFilter", "agNumberColumnFilter", "agDateColumnFilter", "agBigIntColumnFilter"]);
export function spreadsheetColumn<T>(definition: ColDef<T>, inheritedFilter?: unknown, getFilterValues?: SpreadsheetFilterValues, filterRows?: SpreadsheetRowsController): ColDef<T> {
  if (!standardFilters.has(definition.filter ?? inheritedFilter)) return definition;
  return { ...definition, filter: SpreadsheetColumnFilter, floatingFilterComponent: SpreadsheetFloatingFilter, filterParams: { ...definition.filterParams, getFilterValues, filterRows } };
}
export function spreadsheetColumns<T>(definitions: (ColDef<T> | ColGroupDef<T>)[] | null | undefined, inheritedFilter?: unknown, getFilterValues?: SpreadsheetFilterValues, filterRows?: SpreadsheetRowsController): (ColDef<T> | ColGroupDef<T>)[] | null | undefined {
  return definitions?.map(definition => "children" in definition ? { ...definition, children: spreadsheetColumns(definition.children, inheritedFilter, getFilterValues, filterRows) ?? [] } : spreadsheetColumn(definition, inheritedFilter, getFilterValues, filterRows));
}
