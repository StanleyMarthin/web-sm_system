"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ColDef, ICellRendererParams } from "ag-grid-community";
import type { CountdownBoardRow } from "@smsystem/contracts/countdown";
import type { GridMeta } from "@smsystem/contracts/grid";
import { formatDurationHHMM } from "@smsystem/contracts/job-plan-schedule";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { gridPageParams, useCompleteGridRows } from "@/shared/datagrid/complete-grid-rows";
import { fetchCountdownBoard } from "@/shared/api/countdown/countdown";
import { ActionButton, CompactInput, CompactSelect, FieldLabel, PageHeader } from "@/shared/ui/compact";
import { unitTabHref } from "@/modules/units/unit-navigation";
import { formatCountdownRevisionStatus } from "../countdown-revision";

export function CountdownRevisionsShell({ rows: pageRows, meta: pageMeta, units, divisions, stage, unitId, divisionId, search, canRequest }: {
  rows: CountdownBoardRow[]; meta: GridMeta;
  units: Array<{ value: string; label: string }>; divisions: Array<{ value: string; label: string }>;
  stage: string; unitId: string; divisionId: string; search: string; canRequest: boolean;
}) {
  const query = useMemo(() => ({ search, filters: [
    { field: "extensionRequestStatus", operator: "eq" as const, value: stage },
    ...(unitId ? [{ field: "unitId", operator: "eq" as const, value: unitId }] : []),
    ...(divisionId ? [{ field: "divisionId", operator: "eq" as const, value: divisionId }] : []),
  ] }), [search, stage, unitId, divisionId]);
  const fetchPage = useCallback((page: number) => fetchCountdownBoard("", gridPageParams(query, page)), [query]);
  const complete = useCompleteGridRows({ rows: pageRows, meta: pageMeta, query, fetchPage, rowKey: "countdownId" });
  const { rows, meta } = complete;
  const router = useRouter();
  const [text, setText] = useState(search);
  function href(patch: Record<string, string>) {
    const params = new URLSearchParams({ stage, unitId, divisionId, search, page: "1", ...patch });
    for (const [key, value] of params) if (!value) params.delete(key);
    return `/countdown/revisions?${params}`;
  }
  const columns = useMemo<ColDef<CountdownBoardRow>[]>(() => [
    { field: "divisionName", headerName: "Divisi", minWidth: 135 },
    { field: "unitName", headerName: "Unit", minWidth: 200, flex: 1 },
    { field: "panelName", headerName: "Panel / part", minWidth: 170 },
    { field: "jobTypeName", headerName: "Pekerjaan", minWidth: 220, flex: 1 },
    ...([
      ["requestedExtensionHours", "Tambahan diminta"], ["targetHoursInitial", "Target awal"],
      ["timeExtensionHours", "Penambahan"], ["timeReductionHours", "Pengurangan"],
      ["targetHoursRevised", "Target sekarang"], ["totalActualHours", "Aktual"], ["overrunHours", "Overtime target"],
    ] as const).map(([field, headerName]) => ({ field, headerName, width: 145, filter: "agNumberColumnFilter", valueFormatter: ({ value }: { value: unknown }) => formatDurationHHMM(Number(value ?? 0)) })),
    { field: "revisionReason", headerName: "Alasan", minWidth: 200 },
    { field: "extensionRequestStatus", headerName: "Status", minWidth: 170, valueFormatter: ({ value }) => formatCountdownRevisionStatus(value) },
    { colId: "actions", headerName: "Aksi", pinned: "right", width: 96, filter: false, sortable: false,
      cellRenderer: ({ data }: ICellRendererParams<CountdownBoardRow>) => data ? <Link href={`/countdown/${encodeURIComponent(data.countdownId)}#revisi`}
        className="inline-flex h-8 items-center border border-border px-3 text-xs text-app-accent-ink hover:bg-muted"
        aria-label={`Tinjau revisi ${data.jobTypeName ?? data.sectionName}`}>Tinjau</Link> : null },
  ], []);
  const boardHref = unitTabHref("countdown", unitId || null);
  return <div className="space-y-3">
    <PageHeader eyebrow="Countdown" title="Pengajuan & persetujuan" actions={<>
      {canRequest ? <Link href={boardHref} className="inline-flex min-h-9 items-center border border-primary/30 px-3 text-sm text-app-accent-ink">Ajukan revisi</Link> : null}
      <Link href={boardHref} className="inline-flex min-h-9 items-center border border-border px-3 text-sm">Daftar Countdown</Link>
    </>} />
    <form className="flex flex-wrap items-end gap-3 border border-border bg-card p-3" onSubmit={event => { event.preventDefault(); router.push(href({ search: text })); }}>
      <label><FieldLabel>Status pengajuan</FieldLabel><CompactSelect value={stage} onChange={event => router.push(href({ stage: event.target.value }))}>
        {["REQUESTED", "MO_REVIEW", "APPROVED", "REJECTED"].map(value => <option key={value} value={value}>{formatCountdownRevisionStatus(value)}</option>)}
      </CompactSelect></label>
      <label><FieldLabel>Unit</FieldLabel><CompactSelect value={unitId} onChange={event => router.push(href({ unitId: event.target.value }))}>
        <option value="">Semua unit</option>{units.map(unit => <option key={unit.value} value={unit.value}>{unit.label}</option>)}
      </CompactSelect></label>
      <label><FieldLabel>Divisi</FieldLabel><CompactSelect value={divisionId} onChange={event => router.push(href({ divisionId: event.target.value }))}>
        <option value="">Semua divisi</option>{divisions.map(division => <option key={division.value} value={division.value}>{division.label}</option>)}
      </CompactSelect></label>
      <label className="min-w-40 flex-1"><FieldLabel>Cari pekerjaan</FieldLabel><CompactInput value={text} onChange={event => setText(event.target.value)} placeholder="Unit, panel, atau pekerjaan" /></label>
      <button type="submit" className="inline-flex h-9 items-center border border-border px-3 text-sm">Cari</button>
      <ActionButton onClick={() => router.refresh()}>Muat ulang</ActionButton>
    </form>
    <p className="text-xs text-muted-foreground">Pilih Tinjau untuk melihat alasan, riwayat, dan tindakan yang tersedia. Jam ditampilkan sebagai HH:mm.</p>
    <SmsAgGrid<CountdownBoardRow> key={complete.key} filterRows={complete.filterRows} rowData={rows} columnDefs={columns} defaultColDef={{ floatingFilter: true }}
      heightClassName="h-[calc(100svh-310px)] min-h-80" getRowId={({ data }) => data.countdownId}
      emptyMessage="Tidak ada pengajuan dengan filter ini. Pilih status atau unit lain." />
    <nav aria-label="Halaman pengajuan" className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
      <span>{meta.total} pekerjaan · Halaman {meta.page}/{meta.totalPages}</span>
      <div className="flex gap-3">{meta.hasPrev ? <Link href={href({ page: String(meta.page - 1) })}>Sebelumnya</Link> : null}{meta.hasNext ? <Link href={href({ page: String(meta.page + 1) })}>Berikutnya</Link> : null}</div>
    </nav>
  </div>;
}
