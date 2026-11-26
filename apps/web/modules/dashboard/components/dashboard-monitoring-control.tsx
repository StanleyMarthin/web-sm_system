"use client";

import type { JobPlanRuntimeReadItem } from "@smsystem/contracts/job-plan-runtime";
import { RefreshCcw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchDashboardMonitoringPlans,
  type DashboardFilterParams,
} from "@/shared/api/dashboard/dashboard";
import {
  buildDashboardMonitoringRows,
  type DashboardMonitoringRow,
} from "./dashboard-monitoring";

type Category =
  "notStarted" | "running" | "notSubmitted" | "unmonitored" | "awaitingQc";
const columns: { key: Category; label: string; title: string }[] = [
  {
    key: "notStarted",
    label: "Belum mulai",
    title: "Belum memulai tugas aktif pada tanggal yang dipilih",
  },
  { key: "running", label: "Berjalan", title: "Sedang mengerjakan tugas" },
  {
    key: "notSubmitted",
    label: "Sudah kirim",
    title:
      "Semua tugas aktif sudah diselesaikan. Klik untuk melihat yang belum kirim",
  },
  {
    key: "unmonitored",
    label: "Belum dicek",
    title: "Sudah mulai, belum ada monitoring",
  },
  {
    key: "awaitingQc",
    label: "Menunggu QC",
    title: "Hasil pekerjaan Done dan belum diperiksa QA",
  },
];

export function useDashboardWorkData(
  userId: string | undefined,
  filters: DashboardFilterParams,
) {
  const { date, dateFrom, dateTo, divisionId, unitId } = filters;
  const query = useMemo(
    () => ({ date, dateFrom, dateTo, divisionId, unitId }),
    [date, dateFrom, dateTo, divisionId, unitId],
  );
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    query: DashboardFilterParams;
    rows: DashboardMonitoringRow[] | null;
    plans: JobPlanRuntimeReadItem[] | null;
    observedAt: Date;
    error: string | null;
    loading: boolean;
  } | null>(null);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    let latest = 0;
    const load = async () => {
      const request = ++latest;
      setState((previous) => ({
        query,
        rows: previous?.query === query ? previous.rows : null,
        plans: previous?.query === query ? previous.plans : null,
        observedAt: previous?.observedAt ?? new Date(),
        error: null,
        loading: true,
      }));
      try {
        const items = await fetchDashboardMonitoringPlans(userId, query);
        const rows = buildDashboardMonitoringRows(items, query);
        if (active && request === latest)
          setState({
            query,
            rows,
            plans: items,
            observedAt: new Date(),
            error: null,
            loading: false,
          });
      } catch (error) {
        if (active && request === latest)
          setState({
            query,
            rows: null,
            plans: null,
            observedAt: new Date(),
            error:
              error instanceof Error
                ? error.message
                : "Data monitoring belum bisa dimuat.",
            loading: false,
          });
      }
    };
    void load();
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [userId, query, revision]);
  const current = state?.query === query ? state : null;
  return { query, current, reload: () => setRevision((value) => value + 1) };
}

export function DashboardMonitoringControl({
  data,
}: {
  data: ReturnType<typeof useDashboardWorkData>;
}) {
  const { query, current, reload } = data;
  const { date, dateFrom, dateTo } = query;
  const [selection, setSelection] = useState<{
    query: DashboardFilterParams;
    divisionId: number;
    category: Category;
  } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const rows = current?.rows ?? [];
  const chosen =
    selection?.query === query
      ? rows.find((row) => row.divisionId === selection.divisionId)
      : undefined;
  const category = selection?.category ?? "notStarted";
  const workers = chosen?.[category] ?? [];
  const label =
    category === "notSubmitted"
      ? "Belum kirim"
      : columns.find((column) => column.key === category)?.label;
  const period =
    dateFrom || dateTo
      ? `${dateFrom ?? "Awal"} s.d. ${dateTo ?? "Akhir"}`
      : date === "all"
        ? "Semua tanggal"
        : date;
  useEffect(() => {
    if (chosen && dialog.current && !dialog.current.open)
      dialog.current.showModal();
    if (!chosen && dialog.current?.open) dialog.current.close();
  }, [chosen]);
  function open(row: DashboardMonitoringRow, key: Category) {
    setSelection({ query, divisionId: row.divisionId, category: key });
  }
  return (
    <section
      className="border border-border bg-card"
      aria-labelledby="dashboard-monitoring-title"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h2
          id="dashboard-monitoring-title"
          className="font-mono text-[14px] uppercase tracking-widest text-muted-foreground"
        >
          Control Monitoring per Divisi
        </h2>
        <button
          type="button"
          title="Muat ulang monitoring"
          aria-label="Muat ulang monitoring"
          disabled={current?.loading}
          onClick={reload}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50"
        >
          <RefreshCcw className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {current?.error ? (
        <div role="alert" className="px-4 pb-4 text-sm text-destructive">
          {current.error}
        </div>
      ) : !current?.rows ? (
        <p role="status" className="px-4 pb-4 text-sm text-muted-foreground">
          Memuat monitoring...
        </p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-sm">
              <thead>
                <tr className="border-y border-border text-left text-xs text-muted-foreground">
                  <th scope="col" className="px-4 py-3 font-medium">
                    Divisi
                  </th>
                  {columns.map((column) => (
                    <th
                      key={column.key}
                      scope="col"
                      title={column.title}
                      className="px-2 py-3 text-center font-medium"
                    >
                      {column.label}
                      {column.key === "notSubmitted" ? " (%)" : ""}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.divisionId}
                    className="border-b border-border hover:bg-muted/40"
                  >
                    <th scope="row" className="px-4 py-2 text-left font-medium">
                      {row.divisionName}
                    </th>
                    {columns.map((column) => {
                      const count = row[column.key].length;
                      const submit = column.key === "notSubmitted";
                      return (
                        <td key={column.key} className="px-2 text-center">
                          <button
                            type="button"
                            disabled={!submit && count === 0}
                            title={column.title}
                            aria-label={`${submit ? "Belum kirim" : column.label}: ${count} pekerja ${row.divisionName}`}
                            onClick={() => open(row, column.key)}
                            className="min-h-11 min-w-11 px-2 font-mono text-foreground underline decoration-border underline-offset-4 hover:text-app-accent-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:text-muted-foreground disabled:no-underline"
                          >
                            {submit ? `${row.submissionPercent}%` : count}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              Belum ada tugas aktif pada tanggal ini.
            </p>
          ) : null}
        </>
      )}
      <dialog
        ref={dialog}
        onClose={() => setSelection(null)}
        aria-labelledby="monitoring-worker-title"
        className="m-auto max-h-[80vh] w-[min(32rem,calc(100%-2rem))] border border-border bg-card p-0 text-foreground backdrop:bg-black/60"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border p-4">
          <div>
            <h3 id="monitoring-worker-title" className="font-semibold">
              {label} · {chosen?.divisionName}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {period} · {workers.length} pekerja
            </p>
          </div>
          <button
            type="button"
            aria-label="Tutup daftar pekerja"
            onClick={() => dialog.current?.close()}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto">
          {workers.length ? (
            <ul className="divide-y divide-border">
              {workers.map((worker) => (
                <li key={worker.employeeId} className="px-4 py-3">
                  <p className="text-sm font-medium">{worker.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {worker.employeeId}
                    {category === "notSubmitted"
                      ? ` · ${worker.notSubmittedTasks} tugas belum dikirim`
                      : ""}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="p-6 text-sm text-muted-foreground">
              {category === "notSubmitted"
                ? "Semua pekerja sudah kirim."
                : "Tidak ada pekerja pada daftar ini."}
            </p>
          )}
        </div>
      </dialog>
    </section>
  );
}
