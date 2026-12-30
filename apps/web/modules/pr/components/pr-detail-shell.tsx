"use client";

import type { CancelPrRequest, PrItemRecord, PrRecord } from "@smsystem/contracts/pr";
import type { ColDef } from "ag-grid-community";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { cancelPr } from "@/shared/api/pr/pr";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import {formatDecimalQuantity} from "@/shared/format/quantity";
import { ApprovalPanel } from "@/shared/ui/approval-panel";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { ActionButton, CompactTextarea, MetricBar, PageHeader, SectionCard } from "@/shared/ui/compact";
import {useCommandIntent} from "@/shared/hooks/use-command-intent";
import {useSweetAlert} from "@/shared/ui/sweet-alert";

const columns: ColDef<PrItemRecord>[] = [
  { field: "itemName", headerName: "Barang", flex: 1, minWidth: 180 },
  { field: "panelName", headerName: "Master Panel", minWidth: 170, valueFormatter:({value})=>value??"-" },
  { field: "description", headerName: "Keterangan", minWidth: 180 },
  { field: "originType", headerName: "Asal permintaan", minWidth: 150 },
  { field: "originalQuantity", headerName: "Jumlah awal", width: 135, valueFormatter:({value,data})=>formatDecimalQuantity(value??String(data?.qty??"")) },
  { field: "cancelledQuantity", headerName: "Dibatalkan", width: 130, valueFormatter:({value})=>formatDecimalQuantity(value) },
  { field: "effectiveQuantity", headerName: "Kebutuhan aktif", width: 145, valueFormatter:({value})=>formatDecimalQuantity(value) },
  { field: "receivedQuantity", headerName: "Diterima", width: 120, valueFormatter:({value})=>formatDecimalQuantity(value) },
  { field: "uom", headerName: "Satuan", width: 110 },
  { field: "vendorName", headerName: "Vendor", minWidth: 160 }, { field: "processingStatus", headerName: "Status proses", minWidth: 150, valueFormatter:({value,data})=>humanizeCodeLabel(value??data?.status??"HUNTING") },
  { field: "huntingNotes", headerName: "Catatan sourcing", minWidth: 180 },
  { field: "processingResult", headerName: "Hasil akhir", minWidth: 180 },
  { field: "arrivalDate", headerName: "Tiba", minWidth: 140 },
  { field: "photoUrl", headerName: "Dokumentasi", minWidth: 130, cellRenderer: ({ value }: { value: string | null }) => value ? <a href={value} target="_blank" rel="noopener noreferrer" className="text-app-accent-ink underline">Lihat foto</a> : "-" },
];
export function PrDetailShell({ header, items, currentEmployeeId, canSubmit, canCancel, canPurchase }: { header: PrRecord; items: PrItemRecord[]; currentEmployeeId: string; canSubmit: boolean; canCancel: boolean; canPurchase: boolean }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uncertain,setUncertain]=useState(false);
  const attempted=useRef<CancelPrRequest|null>(null),intent=useCommandIntent(),alert=useSweetAlert();
  const cancelRequest = async () => {
    setPending(true); setError(null); setMessage(null);
    try {
      if(!uncertain&&!await alert.confirm({title:"Batalkan PR?",description:"Pengajuan yang dibatalkan tidak dapat diproses lagi. Pembatalan ditolak bila masih terkait PO atau penerimaan. Periksa alasan sebelum melanjutkan.",confirmLabel:"Batalkan PR",cancelLabel:"Periksa kembali"}))return;
      const payload=attempted.current??{reason:reason.trim(),expectedVersion:header.documentVersion};
      const key=intent.key(payload);attempted.current={...payload,operationKey:payload.operationKey??key,businessEventKey:payload.businessEventKey??key};
      const result=await cancelPr(header.prId,attempted.current);
      if(!result.success){const unknown=result.status>=500||[408,425,429].includes(result.status);setUncertain(unknown);if(!unknown){attempted.current=null;intent.reset();}setError(result.message||"PR belum dapat dibatalkan. Periksa status dan kewenangan Anda.");return;}
      attempted.current=null;intent.reset();setUncertain(false);setMessage("PR dibatalkan.");router.refresh();
    }
    catch {setUncertain(true);setError("Hasil pembatalan belum pasti. Pilih Periksa hasil transaksi untuk mencoba kembali dengan permintaan yang sama.");}
    finally { setPending(false); }
  };
  return <div className="space-y-4">
    {alert.alertElement}
    <PageHeader eyebrow="Operational / PR" title={header.prNumber} actions={<><Link className="border border-border px-3 py-2 text-xs text-muted-foreground" href="/requests/list">Monitoring permintaan</Link>{canPurchase ? <Link href="/purchase?section=requests" className="border border-primary/30 px-3 py-2 text-xs text-app-accent-ink">Kelola di Purchase</Link> : null}</>} />
    <MetricBar items={[{ label: "Status proses", value: humanizeCodeLabel(header.processingStatus??header.status) }, { label: "Unit", value: header.unitName }, { label: "Jumlah item", value: header.totalItems }]} />
    <SectionCard label="Rekomendasi kebutuhan"><p className="text-sm">{header.notes || "Tidak ada catatan tambahan."}</p><p className="text-xs text-muted-foreground">Pembuat rekomendasi: {header.requestedByName} · {header.divisionName} · Target: {header.targetDate ?? "Belum ditentukan"} · Pelanggan: {header.customerName}</p></SectionCard>
    {error ? <p role="alert" className="border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</p> : null}
    {message ? <p role="status" className="border border-success/30 bg-success/5 p-3 text-sm text-success">{message}</p> : null}
    <ApprovalPanel reference={{ subjectType: "PR", subjectId: header.prId }} canStart={canSubmit&&header.status!=="CANCELLED"} />
    <SectionCard label="Rincian item" count={items.length}><SmsAgGrid<PrItemRecord> rowData={items} columnDefs={items.some(item=>item.sourceTransactionItemId)?[
      {field:"sourceRequestNumber",headerName:"Permintaan gudang asal",minWidth:190,valueFormatter:({value,data})=>value??data?.sourceRequestId??"-"},...columns]:columns} getRowId={params => params.data.itemId} heightClassName="h-80" /></SectionCard>
    {canCancel && !["ARRIVED", "CANCELLED"].includes(header.status) ? <SectionCard label="Pembatalan permintaan"><label htmlFor="pr-cancel-reason" className="block text-xs text-muted-foreground">Alasan pembatalan</label><CompactTextarea id="pr-cancel-reason" value={reason} disabled={pending||uncertain} onChange={event => setReason(event.target.value)} rows={2} />{uncertain?<p role="status" className="text-sm text-muted-foreground">Alasan dikunci selama hasil pembatalan belum pasti.</p>:null}<ActionButton sentenceCase className="min-h-11" variant="danger" disabled={pending || !reason.trim()} onClick={() => void cancelRequest()}>{pending?"Memproses...":uncertain?"Periksa hasil transaksi":"Batalkan PR"}</ActionButton></SectionCard> : null}
  </div>;
}
