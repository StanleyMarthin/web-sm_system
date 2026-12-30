"use client";

import type { GridMeta } from "@smsystem/contracts/grid";
import type { UnitBoardRow } from "@smsystem/contracts/unit";
import type { ColDef, ICellRendererParams } from "ag-grid-community";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { gridPageParams, useCompleteGridRows } from "@/shared/datagrid/complete-grid-rows";
import { fetchUnitBoard } from "@/shared/api/units/units";
import { DataGridStatusBadge } from "@/shared/datagrid/status-badge";
import type { UnitSurfacePermissions } from "../unit-access";
import { unitTabHref } from "../unit-navigation";
import type { UnitContentTab } from "./unit-tab-content";

const unitStatusLabels: Record<UnitBoardRow["status"], string> = {
  PLAN: "Rencana",
  ON_PROGRESS: "Sedang dikerjakan",
  HOLD: "Ditahan",
  DONE: "Sudah diserahkan",
};

const tabActionLabels: Record<UnitContentTab, string> = {
  catalog: "Buka pendataan",
  "master-panel": "Buka tracking",
};

const tabHeadingLabels: Record<UnitContentTab, string> = {
  catalog: "Pendataan Unit",
  "master-panel": "Tracking Unit",
};

const defaultColDef: ColDef<UnitBoardRow> = {
  floatingFilter: true,
  filter: "agTextColumnFilter",
  filterParams: { trimInput: true, debounceMs: 150 },
};

export function UnitAllUnitsShell({ tab, rows: pageRows, meta: pageMeta, search }: {
  tab: UnitContentTab;
  rows: UnitBoardRow[];
  meta: GridMeta;
  search: string;
  permissions: UnitSurfacePermissions;
}) {
  const query = useMemo(() => ({ search }), [search]);
  const fetchPage = useCallback((page: number) => fetchUnitBoard("", gridPageParams(query, page)), [query]);
  const complete = useCompleteGridRows({ rows: pageRows, meta: pageMeta, query, fetchPage, rowKey: "unitId" });
  const { rows, meta } = complete;
  const pageHref = (page: number) => `/units?${new URLSearchParams({ tab, search, page: String(page), limit: String(meta.limit) })}`;
  const start = rows.length === 0 ? 0 : (meta.page - 1) * meta.limit + 1;
  const end = rows.length === 0 ? 0 : start + rows.length - 1;
  const rangeLabel = rows.length === 0
    ? "Tidak ada unit sesuai pencarian dan akses Anda."
    : `Menampilkan ${start}–${end} dari ${meta.total} unit · Halaman ${meta.page} dari ${meta.totalPages}`;

  const columns = useMemo<ColDef<UnitBoardRow>[]>(() => [
    {
      field: "unitName",
      headerName: "Unit",
      minWidth: 210,
      flex: 1.3,
      cellRenderer: (params: ICellRendererParams<UnitBoardRow, string>) => (
        <div className="flex h-full items-center">
          <span className="font-medium text-foreground">{params.value || "-"}</span>
        </div>
      ),
    },
    {
      field: "customerName",
      headerName: "Pemilik",
      minWidth: 180,
      flex: 1,
      valueFormatter: (params) => params.value || "Pemilik belum dicatat",
    },
    {
      field: "status",
      headerName: "Status unit",
      minWidth: 165,
      filterValueGetter: (params) => (params.data?.status ? unitStatusLabels[params.data.status] : ""),
      cellRenderer: (params: ICellRendererParams<UnitBoardRow, UnitBoardRow["status"]>) => (
        <DataGridStatusBadge
          value={params.value ?? null}
          label={params.value ? unitStatusLabels[params.value] : undefined}
        />
      ),
    },
    {
      colId: "open-tab",
      headerName: "Aksi",
      pinned: "right",
      sortable: false,
      filter: false,
      width: 156,
      cellRenderer: (params: ICellRendererParams<UnitBoardRow>) => {
        if (!params.data) return null;
        return (
          <div className="flex h-full items-center">
            <Link
              href={unitTabHref(tab, params.data.unitId)}
              aria-label={`${tabActionLabels[tab]} ${params.data.unitName}`}
              className="inline-flex h-7 items-center border border-primary/30 bg-primary/[0.04] px-2.5 text-[11px] font-medium text-app-accent-ink hover:border-primary/60 hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-primary"
            >
              {tabActionLabels[tab]}
            </Link>
          </div>
        );
      },
    },
  ], [tab]);

  return (
    <section className="border border-border bg-card dark:border-white/[0.06]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 dark:border-white/[0.06]">
        <div>
          <h2 className="text-sm font-semibold text-foreground">{tabHeadingLabels[tab]}</h2>
          <p className="mt-0.5 text-[12px] text-muted-foreground">Pilih unit, lalu klik {tabActionLabels[tab]}.</p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">{rangeLabel}</p>
        </div>
      </div>
      <SmsAgGrid<UnitBoardRow>
        key={complete.key}
        filterRows={complete.filterRows}
        heightClassName="h-[calc(100svh-280px)] min-h-[22rem]"
        rowData={rows}
        columnDefs={columns}
        defaultColDef={defaultColDef}
        getRowId={(params) => params.data.unitId}
        emptyMessage="Tidak ada unit sesuai pencarian dan akses Anda."
      />
      <nav aria-label="Halaman unit" className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-[12px] text-muted-foreground dark:border-white/[0.06]">
        <span>{meta.total} unit</span>
        <div className="flex items-center gap-2">
          {meta.hasPrev ? (
            <Link href={pageHref(meta.page - 1)} className="inline-flex min-h-8 items-center border border-border px-2.5 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary">
              Sebelumnya
            </Link>
          ) : null}
          <span>Halaman {meta.page}/{meta.totalPages}</span>
          {meta.hasNext ? (
            <Link href={pageHref(meta.page + 1)} className="inline-flex min-h-8 items-center border border-border px-2.5 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary">
              Berikutnya
            </Link>
          ) : null}
        </div>
      </nav>
    </section>
  );
}
