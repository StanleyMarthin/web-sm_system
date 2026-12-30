"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fetchUnitBoard } from "@/shared/api/units/units";
import { SearchableSelect } from "@/shared/ui/compact";
import { unitScopeOptions, unitTabHref, type UnitTab } from "../unit-navigation";

interface UnitScopeFilterProps {
  tab: UnitTab | null;
  unitId?: string | null;
  unitName?: string;
  options?: Array<{ value: string; label: string }>;
  canDiscoverUnits: boolean;
}

export function UnitScopeFilter({ tab, unitId, unitName, options = [], canDiscoverUnits }: UnitScopeFilterProps) {
  const router = useRouter();
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [found, setFound] = useState(options);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [nextPage, setNextPage] = useState<number | null>(null);
  const query = useRef("");
  const version = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    version.current += 1;
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function load(search: string, page: number, requestVersion: number) {
    setLoading(true);
    setError(undefined);
    const { payload, status } = await fetchUnitBoard("", { search, page: String(page), limit: "25" });
    if (requestVersion !== version.current) return;
    setLoading(false);
    if (!payload) {
      setError(status === 403 ? "Izin untuk melihat daftar unit belum tersedia." : "Daftar unit belum bisa dimuat. Ketik kembali untuk mencoba lagi.");
      return;
    }
    const choices = unitScopeOptions(payload.data);
    setFound(current => page === 1 ? choices : [...new Map([...current, ...choices].map(option => [option.value, option])).values()]);
    setNextPage(payload.meta.hasNext ? page + 1 : null);
  }

  const choices = unitId && !found.some(option => option.value === unitId)
    ? [{ value: unitId, label: unitName ?? unitId }, ...found]
    : found;

  return (
    <div className="flex flex-wrap items-center gap-3 border border-border bg-card px-4 py-3" aria-busy={pending}>
      <label htmlFor={id} className="text-sm font-medium text-foreground">Filter unit</label>
      <SearchableSelect
        id={id}
        ariaLabel="Filter unit"
        value={unitId ?? ""}
        options={choices}
        placeholder="Semua unit"
        disabled={pending}
        className="w-full sm:w-80"
        loading={loading}
        searchError={error}
        hasMore={nextPage !== null}
        onLoadMore={nextPage ? () => void load(query.current, nextPage, ++version.current) : undefined}
        onSearchChange={canDiscoverUnits ? search => {
          query.current = search;
          const requestVersion = ++version.current;
          setNextPage(null);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void load(search, 1, requestVersion), 200);
        } : undefined}
        onChange={value => startTransition(() => router.push(unitTabHref(tab, value || null)))}
      />
      {unitId ? <button type="button" disabled={pending} onClick={() => startTransition(() => router.push(unitTabHref(tab)))} className="min-h-11 px-3 text-sm text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-primary">Hapus filter unit</button> : null}
    </div>
  );
}
