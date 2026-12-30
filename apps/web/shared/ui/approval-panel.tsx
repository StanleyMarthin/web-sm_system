"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ColDef } from "ag-grid-community";
import { ApprovalRequestError, decideApproval, fetchApprovalRun, fetchApprovalStatus, startApproval, type ApprovalReference, type ApprovalRun, type ApprovalStatus } from "@/shared/api/approval/approval";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { ActionButton, CompactTextarea, SectionCard } from "@/shared/ui/compact";

type StageRow = { code: string; required: number; recorded: number; status: string };
const stageLabel=(code:string)=>({PENDING_KP:"KP",PENDING_ADV:"QA",PENDING_MP:"PM",PENDING_PM:"PM",PENDING_KD:"KD",PENDING_WAREHOUSE_VERIFICATION:"Verifikasi Gudang",PENDING_KEPALA_GUDANG:"Kepala Gudang"}[code]??humanizeCodeLabel(code));
const buttonClass="min-h-11 normal-case tracking-normal focus-visible:outline-2 focus-visible:outline-primary";
const columns: ColDef<StageRow>[] = [{ field: "code", headerName: "Tahap", flex: 1 }, { field: "required", headerName: "Keputusan diperlukan", minWidth: 170 }, { field: "recorded", headerName: "Keputusan tercatat", minWidth: 160 }, { field: "status", headerName: "Status", minWidth: 150 }];
export function ApprovalPanel({ reference, canStart = false, input, onChanged }: { reference: ApprovalReference; canStart?: boolean; input?: Record<string, unknown>; onChanged?: () => void }) {
  const router = useRouter();
  const alert=useSweetAlert();
  const [status, setStatus] = useState<ApprovalStatus | null>(null);
  const [run, setRun] = useState<ApprovalRun | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const operationalRequest = reference.subjectType === "PR" || reference.subjectType === "WOV";
  const apply = (run: ApprovalRun) => {
    setRun(run);
    setStatus({ runKey: run.runKey, subject: run.subject, status: run.status, stageCode: run.policy.stages[run.stageIndex]?.code ?? null, decision: run.finalDecision ?? null });
  };
  const execute = async (action: () => Promise<void>, changed = false) => {
    setPending(true); setError(null);
    try { await action(); if (changed) { router.refresh(); onChanged?.(); } }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Layanan approval belum dapat dihubungi."); }
    finally { setPending(false); }
  };
  return <SectionCard label="Approval dokumen">
    {alert.alertElement}
    {operationalRequest ? <p className="text-xs text-muted-foreground">Rekomendasi anggota diajukan resmi oleh KD, atau KP dengan alokasi divisi yang jelas. Tahap QA mengikuti konfigurasi workflow. Approval pengajuan belum mengotorisasi komitmen komersial.</p> : null}
    <div className="flex flex-wrap gap-2"><ActionButton sentenceCase className={buttonClass} disabled={pending} onClick={() => void execute(async () => {
      const status = await fetchApprovalStatus(reference); setStatus(status);
      setRun(null);
      try { apply(await fetchApprovalRun(status.runKey)); }
      catch (cause) { if (!(cause instanceof ApprovalRequestError) || cause.status !== 403) throw cause; }
    })}>{pending ? "Memproses..." : "Muat status approval"}</ActionButton>{canStart ? <ActionButton sentenceCase className={buttonClass} variant="primary" disabled={pending} onClick={() => void execute(async () => {if(await alert.confirm({title:operationalRequest?`Ajukan ${reference.subjectType} resmi?`:"Mulai alur persetujuan?",description:"Dokumen akan dikirim kepada approver sesuai pengaturan yang berlaku. Periksa isi dokumen sebelum melanjutkan.",confirmLabel:"Ajukan",cancelLabel:"Periksa kembali"}))apply(await startApproval(reference));}, true)}>{operationalRequest ? `Ajukan ${reference.subjectType} resmi` : "Mulai alur persetujuan"}</ActionButton> : null}</div>
    {status ? <p role="status" className="text-sm">Versi {status.subject.documentVersion} · Tahap: {status.stageCode?stageLabel(status.stageCode):"Selesai"} · {status.status==="FINALIZING"?"Menyimpan keputusan akhir":status.status==="TERMINAL"?"Selesai":"Menunggu keputusan"}{status.decision?` · ${humanizeCodeLabel(status.decision)}`:""}</p> : <p className="text-xs text-muted-foreground">Muat status untuk memeriksa tahap dan kewenangan aktif pada server.</p>}
    {run ? <SmsAgGrid<StageRow> rowData={run.policy.stages.map((stage, index) => ({ code: stageLabel(stage.code), required: stage.requiredCount, recorded: run.votes[stage.code]?.length ?? 0, status: index < run.stageIndex ? "Selesai" : index === run.stageIndex ? run.status === "TERMINAL" ? humanizeCodeLabel(run.finalDecision??"CLOSED") : "Tahap saat ini" : "Menunggu" }))} rowHeight={46} columnDefs={columns} getRowId={params => params.data.code} heightClassName="h-48" /> : null}
    {run?.canDecide || run?.canReplay ? <div className="space-y-2"><label htmlFor={`approval-notes-${reference.subjectId}`} className="block text-xs text-muted-foreground">Catatan keputusan</label><CompactTextarea id={`approval-notes-${reference.subjectId}`} rows={2} value={notes} onChange={event => setNotes(event.target.value)} /><p className="text-xs text-muted-foreground">Isi catatan untuk menjelaskan penolakan.</p><div className="flex flex-wrap gap-2"><ActionButton sentenceCase className={buttonClass} variant="success" disabled={pending} onClick={() => void execute(async () => {if(await alert.confirm({title:run.canReplay?"Ulangi penyimpanan keputusan akhir?":"Setujui tahap ini?",description:run.canReplay?"Sistem akan memeriksa hasil sebelumnya dan melanjutkan penyimpanan tanpa mengulangi transaksi yang sudah tercatat.":"Keputusan Anda akan dicatat pada versi dokumen ini. Periksa rincian dan catatan sebelum menyetujui.",confirmLabel:run.canReplay?"Ulangi finalisasi":"Setujui",cancelLabel:"Periksa kembali"}))apply(await decideApproval(run.runKey,run.canReplay?run.finalDecision??"APPROVED":"APPROVED",{...input,notes:notes.trim()||null}));},true)}>{run.canReplay ? "Ulangi finalisasi" : "Setujui tahap saat ini"}</ActionButton>{run.canDecide ? <ActionButton sentenceCase className={buttonClass} variant="danger" disabled={pending || !notes.trim()} onClick={() => void execute(async () => {if(await alert.confirm({title:"Tolak pengajuan ini?",description:"Pengajuan akan ditolak dengan alasan pada catatan Anda. Pengaju perlu memperbaiki dokumen sebelum mengajukan kembali.",confirmLabel:"Tolak pengajuan",cancelLabel:"Periksa kembali",tone:"error"}))apply(await decideApproval(run.runKey,"REJECTED",{...input,notes:notes.trim()}));},true)}>Tolak</ActionButton> : null}</div></div> : null}
    {error ? <p role="alert" className="border border-destructive/40 bg-destructive/5 p-3 text-sm leading-6 text-foreground">{error}</p> : null}
  </SectionCard>;
}
