"use client";

import type { UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import { GitBranch } from "lucide-react";
import dynamic from "next/dynamic";
import { useId, useState } from "react";

const PartWorkflowCanvas = dynamic(() => import("./part-workflow-canvas"), {
  ssr: false,
  loading: () => <p role="status" className="p-4 text-sm text-muted-foreground">Memuat alur kerja...</p>,
});

export function PartWorkflowPanel({ detail }: { detail: UnitPanelDetail }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="border border-border bg-card">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}
        className="inline-flex min-h-11 items-center gap-2 px-4 py-3 text-[14px] font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary">
        <GitBranch className="h-4 w-4" aria-hidden="true" />
        {open ? "Tutup alur kerja" : "Lihat alur kerja"}
      </button>
      <div id={id} hidden={!open}>
        {open ? <>
          <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">Hubungan pekerjaan dan dokumen pada Part ini. Pilih kotak untuk membaca detail. Garis menunjukkan keterkaitan, bukan urutan wajib.</p>
          {detail.activities.length ? <PartWorkflowCanvas detail={detail} /> : <p className="px-4 pb-4 text-sm text-muted-foreground">Belum ada pekerjaan atau dokumen yang tercatat pada Part ini.</p>}
        </> : null}
      </div>
    </section>
  );
}
