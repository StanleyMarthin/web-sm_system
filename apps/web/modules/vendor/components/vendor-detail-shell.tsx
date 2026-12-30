"use client";

import type { CancelVendorRequest, VendorDetailItem, VendorRecord } from "@smsystem/contracts/vendor";
import type { ColDef } from "ag-grid-community";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { cancelVendor } from "@/shared/api/vendor/vendor";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { ApprovalPanel } from "@/shared/ui/approval-panel";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { ActionButton, CompactTextarea, MetricBar, PageHeader, SectionCard } from "@/shared/ui/compact";
import { PanelMediaGallery } from "@/modules/units/components/panel-media-gallery";
import {useCommandIntent} from "@/shared/hooks/use-command-intent";
import {useSweetAlert} from "@/shared/ui/sweet-alert";
import {formatDecimalQuantity} from "@/shared/format/quantity";

type VendorDetailRow = Omit<VendorRecord,"estimatedCost"> & Omit<VendorDetailItem,"quantity"|"uom"|"estimatedCost"> & {estimatedCost:string|number|null};
const columns: ColDef<VendorDetailRow>[] = [
  { field: "itemName", headerName: "Pekerjaan / barang", flex: 1, minWidth: 180 }, { field: "quantity", headerName: "Jumlah", width: 120 }, { field: "uom", headerName: "Satuan", width: 100 },
  { field: "panelName", headerName: "Panel / part", minWidth: 180 }, { field: "countdownJobName", headerName: "Pekerjaan Countdown", minWidth: 220 },
  { field: "vendorName", headerName: "Vendor", minWidth: 170 }, { field: "dateOut", headerName: "Dikirim", minWidth: 140 }, { field: "targetDateReturn", headerName: "Target kembali", minWidth: 140 }, { field: "dateIn", headerName: "Diterima", minWidth: 140 },
  { field: "goodsConditionOut", headerName: "Kondisi dikirim", minWidth: 170 }, { field: "goodsConditionIn", headerName: "Kondisi diterima", minWidth: 170 }, { field: "qcStatus", headerName: "Hasil QC", minWidth: 120 },
  { field: "estimatedCost", headerName: "Estimasi biaya", minWidth: 150, valueFormatter:params=>formatDecimalQuantity(params.value==null?null:String(params.value)) },
];
export function VendorDetailShell({ ticket, items, currentEmployeeId, canSubmit, canCancel, canPurchase }: { ticket: VendorRecord; items?: VendorDetailItem[]; currentEmployeeId: string; canSubmit: boolean; canCancel: boolean; canPurchase: boolean }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uncertain,setUncertain]=useState(false);
  const attempted=useRef<CancelVendorRequest|null>(null),intent=useCommandIntent(),alert=useSweetAlert();
  const rows: VendorDetailRow[] = items?.length
    ? items.map(item=>({...ticket,...item,goodsConditionOut:item.goodsConditionOut??null,estimatedCost:item.estimatedCost??null,goodsConditionIn:null,qcStatus:null}))
    : [{...ticket,detailId:ticket.wovId,masterItemId:null}];
  const cancelRequest = async () => {
    setPending(true); setError(null); setMessage(null);
    try {
      if(!uncertain&&!await alert.confirm({title:"Batalkan WOV?",description:"Pengajuan yang dibatalkan tidak dapat diproses lagi. Pekerjaan yang sudah terkait penugasan vendor harus diselesaikan melalui petugas yang berwenang.",confirmLabel:"Batalkan WOV",cancelLabel:"Periksa kembali"}))return;
      const payload=attempted.current??{reason:reason.trim(),expectedVersion:ticket.documentVersion};
      const key=intent.key(payload);attempted.current={...payload,operationKey:payload.operationKey??key,businessEventKey:payload.businessEventKey??key};
      const result=await cancelVendor(ticket.wovId,attempted.current);
      if(!result.success){const unknown=result.status>=500||[408,425,429].includes(result.status);setUncertain(unknown);if(!unknown){attempted.current=null;intent.reset();}setError(result.message||"WOV belum dapat dibatalkan. Periksa status dan kewenangan Anda.");return;}
      attempted.current=null;intent.reset();setUncertain(false);setMessage("WOV dibatalkan.");router.refresh();
    }
    catch {setUncertain(true);setError("Hasil pembatalan belum pasti. Pilih Periksa hasil transaksi untuk mencoba kembali dengan permintaan yang sama.");}
    finally { setPending(false); }
  };
  return <div className="space-y-4">
    {alert.alertElement}
    <PageHeader eyebrow="Operational / WOV" title={ticket.wovNumber} actions={<><Link className="border border-border px-3 py-2 text-xs text-muted-foreground" href="/requests/list">Monitoring permintaan</Link>{canPurchase ? <Link href="/purchase?section=wov" className="border border-primary/30 px-3 py-2 text-xs text-app-accent-ink">Kelola di Purchase</Link> : null}</>} />
    <MetricBar items={[{ label: "Status transaksi", value: humanizeCodeLabel(ticket.status) }, { label: "Unit", value: ticket.unitName }, { label: "Vendor", value: ticket.vendorName }]} />
    <SectionCard label="Rekomendasi pekerjaan"><p className="text-sm">{ticket.remarks || "Tidak ada catatan tambahan."}</p>{items?.length&&ticket.goodsConditionOut&&!items.some(item=>item.goodsConditionOut)?<p className="text-sm">Catatan kondisi pada pengajuan: {ticket.goodsConditionOut}</p>:null}<p className="text-xs text-muted-foreground">Pembuat rekomendasi: {ticket.requestedByName} · {ticket.divisionName} · Pelanggan: {ticket.customerName}</p></SectionCard>
    {error ? <p role="alert" className="border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</p> : null}
    {message ? <p role="status" className="border border-success/30 bg-success/5 p-3 text-sm text-success">{message}</p> : null}
    <ApprovalPanel reference={{ subjectType: "WOV", subjectId: ticket.wovId }} canStart={canSubmit&&ticket.status!=="CANCELLED"} />
    <SectionCard label="Tracking pekerjaan vendor"><SmsAgGrid<VendorDetailRow> rowData={rows} columnDefs={columns} getRowId={params => params.data.detailId} heightClassName="h-52" /></SectionCard>
    <SectionCard label="Dokumentasi"><PanelMediaGallery key={ticket.wovId} vendorId={ticket.wovId} /></SectionCard>
    {canCancel && !["RECEIVED", "CANCELLED"].includes(ticket.status) ? <SectionCard label="Pembatalan permintaan"><label htmlFor="wov-cancel-reason" className="block text-xs text-muted-foreground">Alasan pembatalan</label><CompactTextarea id="wov-cancel-reason" value={reason} disabled={pending||uncertain} onChange={event => setReason(event.target.value)} rows={2} />{uncertain?<p role="status" className="text-sm text-muted-foreground">Alasan dikunci selama hasil pembatalan belum pasti.</p>:null}<ActionButton sentenceCase className="min-h-11" variant="danger" disabled={pending || !reason.trim()} onClick={() => void cancelRequest()}>{pending?"Memproses...":uncertain?"Periksa hasil transaksi":"Batalkan WOV"}</ActionButton></SectionCard> : null}
  </div>;
}
