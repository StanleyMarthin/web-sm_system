"use client";

import { useEffect, useState } from "react";
import { fetchJobPlanInstructionHistory, type JobPlanInstructionHistoryItem } from "@/shared/api/job-plan/instruction-history";

interface JobPlanInstructionSuggestionsProps {
  userId: string;
  coreId: string;
  onChoose: (instruction: string) => void;
}

export function JobPlanInstructionSuggestions(props: JobPlanInstructionSuggestionsProps) {
  return <InstructionHistory key={`${props.userId}:${props.coreId}`} {...props} />;
}

function InstructionHistory({ userId, coreId, onChoose }: JobPlanInstructionSuggestionsProps) {
  const [items, setItems] = useState<JobPlanInstructionHistoryItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void fetchJobPlanInstructionHistory({ userId, coreId }).then((result) => {
      if (!active) return;
      if (result.success) setItems(result.items);
      else setError(result.message);
      setLoading(false);
    }).catch(() => {
      if (!active) return;
      setError("Riwayat instruksi belum bisa dimuat.");
      setLoading(false);
    });
    return () => { active = false; };
  }, [userId, coreId, attempt]);

  return <section className="border border-border bg-card px-3 py-3" aria-label="Rekomendasi instruksi">
    <p className="text-[12px] font-medium text-foreground">Instruksi dari riwayat</p>
    <p className="mt-1 text-[11px] text-muted-foreground">Pilih untuk memakai instruksi pada rencana yang dipilih. Masih bisa diubah.</p>
    {loading ? <p className="mt-2 text-[12px] text-muted-foreground" role="status">Memuat riwayat…</p> : error ? <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
      <span role="status">{error}</span>
      <button type="button" className="min-h-9 border border-border px-3 text-foreground hover:bg-muted" onClick={() => {
        setError(null); setItems([]); setLoading(true); setAttempt((value) => value + 1);
      }}>Coba lagi</button>
    </div> : items.length === 0 ? <p className="mt-2 text-[12px] text-muted-foreground">Belum ada riwayat instruksi untuk jobdesc ini.</p> : <div className="mt-2 grid gap-2 sm:grid-cols-2">
      {items.map((item) => <button key={item.planId} type="button" className="min-h-11 min-w-0 border border-border px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50" onClick={() => onChoose(item.instruction)}>
        <span className="block whitespace-pre-wrap break-words text-[12px] text-foreground">{item.instruction}</span>
        <span className="mt-1 block text-[11px] text-muted-foreground">{item.taskDate}{item.progressPercent === null ? "" : ` · ${item.progressPercent}%`}</span>
        {item.executionNote ? <span className="mt-1 block break-words text-[11px] text-muted-foreground">Catatan: {item.executionNote}</span> : null}
      </button>)}
    </div>}
  </section>;
}
