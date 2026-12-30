"use client";

import { buildJobPlanHoursTree, jobPlanHoursStatus } from "../job-plan-hours";
import { minutesToDuration, type JobPlanEmployeeOption, type JobPlanRuntimeDisplayRow } from "../job-plan-planner";

export function JobPlanHoursTree({ rows, employees, date, divisionFilter, loading, error, onRetry }: {
  rows: JobPlanRuntimeDisplayRow[];
  employees: JobPlanEmployeeOption[];
  date: string;
  divisionFilter: string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (loading) return <p role="status" className="border border-border bg-card p-4 text-sm">Memuat jam Plan pada tanggal terpilih...</p>;
  if (error) return <div role="alert" className="space-y-2 border border-border bg-card p-4 text-sm"><p>{error}</p><button type="button" onClick={onRetry} className="min-h-11 border border-border px-3 hover:bg-muted">Muat ulang jam kerja</button></div>;
  const divisions = buildJobPlanHoursTree(rows, employees, date, divisionFilter);
  return <section aria-label="Jam kerja Plan per divisi dan anggota" className="space-y-3">
    <div className="space-y-1 text-sm">
      <h2 className="font-semibold">Jam Plan · {date}</h2>
      <p className="text-muted-foreground">Jam Plan bersih setelah istirahat. Jam normal yang disetujui dibandingkan dengan patokan harian kalender kerja. Lembur dan draft/review dihitung terpisah.</p>
      <p className="text-muted-foreground">Menampilkan anggota sesuai hak akses Anda. Buka nama anggota untuk melihat rincian Plan.</p>
    </div>
    {!divisions.length ? <p className="border border-border bg-card p-4 text-sm text-muted-foreground">Belum ada anggota atau Plan pada divisi yang dipilih.</p> : divisions.map(division => <details key={`${date}:${division.key}`} open className="border border-border bg-card">
      <summary className="min-h-11 cursor-pointer p-3 focus-visible:outline-2 focus-visible:outline-primary">
        <span className="ml-1 font-semibold">{division.name}</span>
        <span className="ml-3 text-sm tabular-nums">Normal {minutesToDuration(division.normalMinutes)} / {minutesToDuration(division.members.reduce((total, member) => total + member.requiredMinutes, 0))} · Lembur {minutesToDuration(division.overtimeMinutes)}</span>
        <span className="mt-1 block text-sm text-muted-foreground">{division.fulfilledMembers} dari {division.members.length} anggota terpenuhi{division.pendingMinutes > 0 ? ` · Draft/review ${minutesToDuration(division.pendingMinutes)}` : ""}</span>
      </summary>
      <div className="border-t border-border pl-3 sm:pl-6">{division.members.map(member => {
        const status = jobPlanHoursStatus(member);
        return <details key={member.employeeId} className="border-b border-border last:border-b-0">
          <summary className="min-h-11 cursor-pointer py-3 pr-3 focus-visible:outline-2 focus-visible:outline-primary">
            <span className="ml-1 font-medium">{member.employeeName}</span>
            <span className="ml-3 text-sm tabular-nums">Normal {minutesToDuration(member.normalMinutes)} / {minutesToDuration(member.requiredMinutes)}</span>
            <span className={`ml-3 text-sm ${status === "Terpenuhi" ? "text-success" : "text-muted-foreground"}`}>{status}{member.requiredMinutes > member.normalMinutes ? ` · Kurang ${minutesToDuration(member.requiredMinutes - member.normalMinutes)}` : ""}</span>
            {member.overtimeMinutes > 0 || member.pendingMinutes > 0 ? <span className="mt-1 block text-sm text-muted-foreground">Lembur {minutesToDuration(member.overtimeMinutes)} · Draft/review {minutesToDuration(member.pendingMinutes)}</span> : null}
          </summary>
          <div className="space-y-2 pb-3 pl-4 pr-3">
            {!member.plans.length ? <p className="text-sm text-muted-foreground">Belum ada Plan untuk anggota ini pada tanggal terpilih.</p> : <ul className="divide-y divide-border border border-border">{member.plans.map(plan => <li key={plan.planId ?? plan.clientId} className="space-y-1 p-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2"><span className="font-medium tabular-nums">{plan.startTime}–{plan.finishTime} · {plan.durationText} · {plan.workMode === "overtime" ? "Lembur" : "Normal"}</span><span className="text-muted-foreground">{plan.approval}</span></div>
              <p className="whitespace-pre-wrap break-words">{plan.jobDescription}</p>
              <p className="whitespace-pre-wrap break-words text-muted-foreground">{plan.unitName} · {plan.panelName}</p>
            </li>)}</ul>}
          </div>
        </details>;
      })}</div>
    </details>)}
  </section>;
}
