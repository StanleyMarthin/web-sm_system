"use client";

import type { JobPlanMode } from "@smsystem/contracts/job-plan";
import type { JobPlanRequestKind } from "../job-plan-planner";

export function JobPlanListFilters({ workMode, requestKind, disabled, onWorkModeChange, onRequestKindChange }: {
  workMode: JobPlanMode; requestKind: JobPlanRequestKind | "all"; disabled?: boolean;
  onWorkModeChange(value: JobPlanMode): void; onRequestKindChange(value: JobPlanRequestKind | "all"): void;
}) {
  const field = "min-h-11 w-full border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50";
  return <>
    <label className="min-w-[9rem] flex-1"><span className="sr-only">Jam kerja</span>
      <select aria-label="Jam kerja" value={workMode} disabled={disabled} onChange={event => onWorkModeChange(event.target.value as JobPlanMode)} className={field}>
        <option value="all">Jam kerja: Semua</option><option value="normal">Jam kerja: Normal</option><option value="overtime">Jam kerja: Lembur</option>
      </select>
    </label>
    <label className="min-w-[10rem] flex-1"><span className="sr-only">Jenis tugas</span>
      <select aria-label="Jenis tugas" value={requestKind} disabled={disabled} onChange={event => onRequestKindChange(event.target.value as JobPlanRequestKind | "all")} className={field}>
        <option value="all">Jenis tugas: Semua</option><option value="planned">Rencana awal</option><option value="additional">Tambahan</option><option value="replacement">Penggantian</option><option value="transfer">Peralihan</option>
      </select>
    </label>
  </>;
}
