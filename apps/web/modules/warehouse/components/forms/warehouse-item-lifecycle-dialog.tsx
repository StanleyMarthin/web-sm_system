"use client";

import { useEffect,useRef,useState } from "react";
import type { WarehouseItemRecord } from "@smsystem/contracts/warehouse";
import { ActionButton,CompactInput,FieldLabel,SearchableSelect } from "@/shared/ui/compact";
import { WorkspaceDialog } from "@/shared/ui/workspace-dialog";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { createCommandIntent } from "@/shared/api/command-intent";
import { searchWarehouseCanonicalItems,updateWarehouseItemLifecycle } from "@/shared/api/warehouse/warehouse";

export function WarehouseItemLifecycleDialog({item,onClose,onSaved}:{item:WarehouseItemRecord;onClose:()=>void;onSaved:()=>void}){
  const sweetAlert=useSweetAlert(),intent=useRef(createCommandIntent());
  const [search,setSearch]=useState(""),[targetId,setTargetId]=useState(""),[targets,setTargets]=useState<WarehouseItemRecord[]>([]);
  const [pending,setPending]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState<string|null>(null),[hasNext,setHasNext]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      setLoading(true);setError(null);
      searchWarehouseCanonicalItems(search,controller.signal).then(result=>{
        if(controller.signal.aborted)return;
        if(!result.success){setError(result.message);setTargets([]);return;}
        setTargets(result.items.filter(row=>row.itemId!==item.itemId));setHasNext(result.hasNext);
      }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?"Daftar barang belum dapat dimuat. Coba kembali.":"Daftar barang belum dapat dimuat.");})
        .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    },250);
    return()=>{clearTimeout(timer);controller.abort();};
  },[search,item.itemId]);
  async function redirect(){
    const target=targets.find(row=>row.itemId===targetId);if(!target)return;
    if(!await sweetAlert.confirm({title:"Gunakan barang yang sudah ada?",description:`${item.itemName} akan diarahkan ke ${target.itemName}. Histori tetap tersimpan. Stok dan transaksi berjalan harus diselesaikan terlebih dahulu.`,confirmLabel:"Arahkan barang",tone:"warning"}))return;
    setPending(true);setError(null);
    const payload={action:"REDIRECT" as const,itemId:item.itemId,canonicalItemId:targetId,expectedVersion:item.documentVersion??1};
    const key=intent.current.key(payload);
    try{
      const result=await updateWarehouseItemLifecycle({...payload,operationKey:key,businessEventKey:`item:${key}`});
      if(!result.success){setError(result.message);return;}
      intent.current.reset();sweetAlert.notifySuccess("Barang diarahkan",`Gunakan ${target.itemName} untuk transaksi berikutnya.`);onSaved();
    }catch{setError("Perubahan belum dapat dipastikan. Coba kembali dengan pilihan yang sama.");}finally{setPending(false);}
  }
  return <WorkspaceDialog title="Gunakan barang yang sudah ada" pending={pending} onClose={onClose}>
    <form className="space-y-4" onSubmit={event=>{event.preventDefault();void redirect();}}>
      <p className="text-sm text-muted-foreground">Pilih SKU terverifikasi untuk menggantikan {item.itemName} pada transaksi baru. Histori barang sementara tetap dapat dibaca.</p>
      <label className="block"><FieldLabel>Cari barang tujuan</FieldLabel><CompactInput className="min-h-11" value={search} onChange={event=>{setSearch(event.target.value);setTargetId("");}} placeholder="Nama, kode, alias, atau part number" disabled={pending} /></label>
      <div><FieldLabel required>Barang tujuan</FieldLabel><SearchableSelect ariaLabel="Barang tujuan" value={targetId} onChange={setTargetId} disabled={pending||loading} options={targets.map(row=>({value:row.itemId,label:`${row.itemName} · ${row.itemCode??row.partNumber??row.uom??"Tanpa kode"}`}))} placeholder={loading?"Memuat barang...":"Pilih SKU terverifikasi"} /></div>
      {!loading&&!error&&!targets.length?<p role="status" className="text-sm text-muted-foreground">Belum ada barang terverifikasi yang cocok. Ubah pencarian atau verifikasi barang tujuan terlebih dahulu.</p>:null}
      {hasNext?<p className="text-xs text-muted-foreground">Persempit pencarian untuk menemukan barang lain.</p>:null}
      {error?<p role="alert" className="text-sm text-destructive">{error}</p>:null}
      <div className="flex justify-end gap-2"><ActionButton type="button" disabled={pending} onClick={onClose}>Batal</ActionButton><ActionButton type="submit" variant="success" disabled={pending||loading||!targetId}>{pending?"Menyimpan...":"Arahkan barang"}</ActionButton></div>
    </form>
  </WorkspaceDialog>;
}
