"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { encodeGridFilterToken, type GridFilter, type GridMeta } from "@smsystem/contracts/grid";

export interface SpreadsheetRowsController {
  prepare(signal: AbortSignal): Promise<void>;
  close(): void;
  filterChanged(active: boolean): void;
}

interface GridPage<T> { data: T[]; meta: GridMeta }

export function gridPageParams(query: object, page: number): Record<string, string | string[]> {
  const params: Record<string, string | string[]> = {};
  for (const [field, value] of Object.entries(query)) {
    if (value == null) continue;
    if (field === "filters") params.filter = (value as GridFilter[]).map(encodeGridFilterToken);
    else if (Array.isArray(value)) params[field] = value.map(String);
    else if (["string", "number", "boolean"].includes(typeof value)) params[field] = String(value);
    else throw new Error("INVALID_GRID_QUERY");
  }
  return { ...params, page: String(page), limit: "100" };
}

export async function loadAllGridPages<T>(fetchPage: (page: number) => Promise<GridPage<T>>, rowKey: keyof T, signal: AbortSignal): Promise<T[]> {
  const rows: T[] = [];
  const keys = new Set<string>();
  let total: number | undefined;
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const result = await fetchPage(page);
    signal.throwIfAborted();
    if (!Array.isArray(result.data) || !Number.isSafeInteger(result.meta.total) || result.meta.total < 0 || result.meta.page !== page) throw new Error("INVALID_GRID_PAGE");
    total ??= result.meta.total;
    if (result.meta.total !== total) throw new Error("GRID_DATA_CHANGED");
    for (const row of result.data) {
      const value = row[rowKey];
      if (value == null || String(value) === "" || keys.has(String(value))) throw new Error("GRID_DATA_CHANGED");
      keys.add(String(value)); rows.push(row);
    }
    if (rows.length > total || result.meta.hasNext && result.data.length === 0) throw new Error("INVALID_GRID_PAGE");
    if (!result.meta.hasNext) {
      if (rows.length !== total) throw new Error("GRID_DATA_CHANGED");
      return rows;
    }
  }
}

export function useCompleteGridRows<T>({ rows: pageRows, meta: pageMeta, query, fetchPage, rowKey }: {
  rows: T[]; meta: GridMeta; query: object; rowKey: keyof T;
  fetchPage: (page: number) => Promise<{ payload: GridPage<T> | null }>;
}) {
  const queryKey = JSON.stringify(query);
  const [source, setSource] = useState({ rows: pageRows, queryKey, total: pageMeta.total, version: 0 });
  let version = source.version;
  if (source.rows !== pageRows || source.queryKey !== queryKey || source.total !== pageMeta.total) {
    version++;
    setSource({ rows: pageRows, queryKey, total: pageMeta.total, version });
  }
  const key = String(version);
  const [cache, setCache] = useState<{ key: string; rows: T[] } | null>(null);
  const cached = useRef(cache);
  const pageFetcher = useRef(fetchPage);
  const [mode, setMode] = useState({ key, open: false, active: false });
  const [commit, setCommit] = useState(0);
  const ready = useRef<{ resolve(): void; reject(error: unknown): void } | null>(null);

  useEffect(() => { cached.current = cache; }, [cache]);
  useEffect(() => { pageFetcher.current = fetchPage; }, [fetchPage]);
  useEffect(() => { ready.current?.resolve(); ready.current = null; }, [commit]);
  useEffect(() => () => { ready.current?.reject(new DOMException("Grid closed", "AbortError")); }, []);

  const filterRows = useMemo<SpreadsheetRowsController>(() => ({
    async prepare(signal) {
      const rows = cached.current?.key === key ? cached.current.rows : pageMeta.page === 1 && !pageMeta.hasNext && !pageMeta.hasPrev && pageRows.length === pageMeta.total ? pageRows : await loadAllGridPages(async page => {
        const { payload } = await pageFetcher.current(page);
        if (!payload) throw new Error("GRID_PAGE_UNAVAILABLE");
        return payload;
      }, rowKey, signal);
      signal.throwIfAborted();
      return new Promise<void>((resolve, reject) => {
        ready.current?.reject(new DOMException("Grid request replaced", "AbortError"));
        const onAbort = () => { signal.removeEventListener("abort", onAbort); reject(signal.reason); };
        signal.addEventListener("abort", onAbort, { once: true });
        ready.current = {
          resolve() { signal.removeEventListener("abort", onAbort); resolve(); },
          reject(error) { signal.removeEventListener("abort", onAbort); reject(error); },
        };
        setCache({ key, rows });
        setMode(current => ({ key, open: true, active: current.key === key && current.active }));
        setCommit(value => value + 1);
      });
    },
    close() { setMode(current => current.key === key && current.open ? { ...current, open: false } : current); },
    filterChanged(active) { setMode(current => current.key === key && current.active === active ? current : { key, open: current.key === key && current.open, active }); },
  }), [key, pageRows, pageMeta.total, pageMeta.page, pageMeta.hasNext, pageMeta.hasPrev, rowKey]);

  const isComplete = cache?.key === key && mode.key === key && (mode.open || mode.active);
  const rows = isComplete ? cache.rows : pageRows;
  const meta = isComplete ? { ...pageMeta, page: 1, limit: rows.length || pageMeta.limit, total: rows.length, totalPages: 1, hasNext: false, hasPrev: false } : pageMeta;
  return { key, rows, meta, isComplete, filterRows };
}
