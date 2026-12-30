"use client";

import type {
  GalleryQuery,
  GalleryRecord,
  GalleryReferences,
} from "@smsystem/contracts/gallery";
import type { ColDef, ICellRendererParams } from "ag-grid-community";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  RefreshCcw,
  Search,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { gridPageParams, useCompleteGridRows } from "@/shared/datagrid/complete-grid-rows";
import { fetchGalleryGrid } from "@/shared/api/gallery/gallery";
import { DataGridStatusBadge } from "@/shared/datagrid/status-badge";
import { CompactDateInput } from "@/shared/ui/compact";
import { GalleryPhotoDrawer } from "./gallery-photo-drawer";
import { galleryTextClass } from "../gallery-media";

interface GalleryShellProps {
  rows: GalleryRecord[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
  state: GalleryQuery;
  references: GalleryReferences;
  canManagePhotos: boolean;
  canDownloadPhotos: boolean;
}

export function GalleryShell({
  rows: pageRows,
  meta: pageMeta,
  state,
  references,
  canManagePhotos,
  canDownloadPhotos,
}: GalleryShellProps) {
  const fetchPage = useCallback((page: number) => fetchGalleryGrid("", gridPageParams(state, page)), [state]);
  const complete = useCompleteGridRows({ rows: pageRows, meta: pageMeta, query: state, fetchPage, rowKey: "actualId" });
  const { rows, meta } = complete;
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const linkedActualId = searchParams.get("actualId");
  const [isPending, startTransition] = useTransition();
  const [selectedActualId, setSelectedActualId] = useState<string | null>(linkedActualId);
  const [search, setSearch] = useState(state.search);
  useEffect(() => setSearch(state.search), [state.search]);
  useEffect(
    () => setSelectedActualId(linkedActualId),
    [
      state.date,
      state.unitId,
      state.divisionId,
      state.panelId,
      state.status,
      state.search,
      state.page,
      linkedActualId,
    ],
  );
  function change(values: Record<string, string>) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("actualId");
    params.set("page", "1");
    for (const [key, value] of Object.entries(values)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    startTransition(() =>
      router.replace(`${pathname}?${params}`, { scroll: false }),
    );
  }
  const columns = useMemo<ColDef<GalleryRecord>[]>(
    () => [
      { field: "unitName", headerName: "Unit", minWidth: 180, flex: 1, wrapText: true, autoHeight: true },
      { field: "divisionName", headerName: "Divisi", width: 140 },
      {
        headerName: "Panel / part",
        wrapText: true, autoHeight: true,
        minWidth: 200,
        valueGetter: ({ data }) =>
          data
            ? [data.panelName, data.partName]
                .filter((value) => value && value !== "-")
                .join(" / ")
            : "",
      },
      { field: "jobName", headerName: "Jobdesc", minWidth: 190, wrapText: true, autoHeight: true },
      {
        field: "jobDescription",
        headerName: "Instruksi kerja",
        minWidth: 240,
        tooltipField: "jobDescription",
        wrapText: true, autoHeight: true,
      },
      { field: "employeeName", headerName: "Pekerja", minWidth: 180 },
      {
        field: "actualStatus",
        headerName: "Status aktual",
        width: 150,
        cellRenderer: ({ value }: ICellRendererParams<GalleryRecord>) => (
          <DataGridStatusBadge value={value} />
        ),
      },
      {
        field: "progressPercent",
        headerName: "Progres",
        width: 100,
        valueFormatter: ({ value }) => `${value ?? 0}%`,
      },
      {
        field: "photoCount",
        headerName: "Media",
        width: 100,
        pinned: "right",
        cellRenderer: ({ data }: ICellRendererParams<GalleryRecord>) =>
          data ? (
            <button
              type="button"
              className="inline-flex h-9 items-center gap-2 px-2 text-app-accent-ink focus-visible:outline-2"
              aria-label={`Buka ${data.photoCount} media ${data.jobName}`}
              onClick={(event) => {
                event.stopPropagation();
                setSelectedActualId(data.actualId);
              }}
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              {data.photoCount}
            </button>
          ) : null,
      },
    ],
    [],
  );
  const inputClass =
    "min-h-11 min-w-0 border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary";
  return (
    <div className="space-y-3" aria-busy={isPending}>
      <div className="flex flex-wrap items-center justify-between gap-3 border border-border bg-card p-3">
        <div>
          <h1 className="text-base font-semibold">Gallery pekerjaan</h1>
          <p className="text-sm text-muted-foreground">
            Pilih pekerjaan untuk melihat atau menambahkan foto.
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-3">
          <CompactDateInput
            value={state.date}
            onChange={(date) => {
              if (date) change({ date });
            }}
            className="w-60 shrink-0"
          />
          <button
            type="button"
            aria-label="Muat ulang gallery"
            title="Muat ulang"
            disabled={isPending}
            onClick={() => startTransition(() => router.refresh())}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center border border-border text-muted-foreground hover:bg-muted focus-visible:outline-2"
          >
            <RefreshCcw className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 border border-border bg-card p-3">
        <form
          className="flex min-w-0 flex-1 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            change({ search: search.trim() });
          }}
        >
          <input
            aria-label="Cari pekerjaan gallery"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Cari unit, jobdesc, atau pekerja"
            className={`${inputClass} w-full min-w-40`}
          />
          <button
            type="submit"
            aria-label="Cari gallery"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center border border-border hover:bg-muted focus-visible:outline-2"
          >
            <Search className="h-4 w-4" />
          </button>
        </form>
        {(
          [
            ["unitId", "Semua unit", references.units],
            ["divisionId", "Semua divisi", references.divisions],
            ["panelId", "Semua panel", references.panels],
            ["status", "Semua status", references.statuses],
          ] as const
        ).map(([key, label, options]) => (
          <select
            key={key}
            aria-label={label}
            value={state[key] ?? ""}
            onChange={(event) => change({ [key]: event.target.value })}
            className={`${inputClass} max-w-full`}
          >
            <option value="">{label}</option>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ))}
      </div>
      <SmsAgGrid<GalleryRecord>
        key={complete.key}
        filterRows={complete.filterRows}
        rowData={rows}
        columnDefs={columns}
        getRowId={({ data }) => data.actualId}
        loading={isPending}
        heightClassName="h-[calc(100svh-340px)] min-h-[24rem]"
        defaultColDef={{
          filter: true,
          floatingFilter: true,
          headerClass: "text-xs",
          cellClass: ({ value }) => galleryTextClass(typeof value === "string" ? value : null),
        }}
        onRowClicked={({ data }) => {
          if (data) setSelectedActualId(data.actualId);
        }}
        emptyMessage="Belum ada aktual sesuai filter. Pilih tanggal atau filter lain."
      />
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <span>
          {meta.total} aktual · {complete.isComplete ? "Seluruh halaman" : `Halaman ${meta.page} dari ${meta.totalPages}`}
        </span>
        <div className="flex items-center gap-2">
          <select
            aria-label="Jumlah aktual per halaman"
            className={inputClass}
            value={complete.isComplete ? "all" : state.limit}
            disabled={complete.isComplete}
            onChange={(event) => change({ limit: event.target.value })}
          >
            {complete.isComplete ? <option value="all">Semua hasil</option> : null}
            {[25, 50, 100, 200].map((limit) => (
              <option key={limit} value={limit}>
                {limit} / halaman
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label="Halaman sebelumnya"
            disabled={!meta.hasPrev || isPending}
            onClick={() => change({ page: String(meta.page - 1) })}
            className="inline-flex h-11 w-11 items-center justify-center border border-border disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Halaman berikutnya"
            disabled={!meta.hasNext || isPending}
            onClick={() => change({ page: String(meta.page + 1) })}
            className="inline-flex h-11 w-11 items-center justify-center border border-border disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>
      <GalleryPhotoDrawer
        key={selectedActualId ?? "closed"}
        actualId={selectedActualId}
        isOpen={selectedActualId !== null}
        canManagePhotos={canManagePhotos}
        canDownloadPhotos={canDownloadPhotos}
        onClose={() => {
          setSelectedActualId(null);
          if (linkedActualId) {
            const params = new URLSearchParams(searchParams.toString());
            params.delete("actualId");
            router.replace(`${pathname}?${params}`, { scroll: false });
          }
        }}
      />
    </div>
  );
}
