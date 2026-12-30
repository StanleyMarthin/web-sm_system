"use client";

import {useEffect,useRef,useState} from "react";
import type {WarehouseMasterRecord,SaveWarehouseMaster} from "@smsystem/contracts/warehouse";
import {saveWarehouseMasterSchema} from "@smsystem/contracts/warehouse";
import type {ColDef} from "ag-grid-community";
import {SmsAgGrid} from "@/shared/datagrid/sms-ag-grid";
import {WorkspaceDialog} from "@/shared/ui/workspace-dialog";
import {ActionButton,CompactInput,EmptyRow,SearchableSelect} from "@/shared/ui/compact";
import {useSweetAlert} from "@/shared/ui/sweet-alert";
import {useCommandIntent} from "@/shared/hooks/use-command-intent";
import {fetchWarehouseMastersClient,saveWarehouseMaster} from "@/shared/api/warehouse/warehouse";

const typeOptions=[{value:"RESTORE",label:"Restore"},{value:"STOCK",label:"Stock"},{value:"BAHAN",label:"Bahan"},{value:"TOOLS",label:"Tools"}];
const empty={warehouseCode:"",warehouseName:"",warehouseType:"RESTORE",isActive:true};
const buttonClass="min-h-11 normal-case tracking-normal";
type Fields=typeof empty;

export function WarehouseMasterDialog({onClose,onChanged}:{onClose:()=>void;onChanged:()=>void}){
 const alert=useSweetAlert(),intent=useCommandIntent(),attempted=useRef<SaveWarehouseMaster|null>(null),errorRef=useRef<HTMLParagraphElement>(null);
 const [query,setQuery]=useState({search:"",page:1,sortBy:"warehouseName",sortDirection:"asc"}),[search,setSearch]=useState("");
 const [result,setResult]=useState<Awaited<ReturnType<typeof fetchWarehouseMastersClient>>["payload"]>(null),[loading,setLoading]=useState(true),[loadError,setLoadError]=useState(""),[reload,setReload]=useState(0);
 const [selected,setSelected]=useState<WarehouseMasterRecord|null>(null),[fields,setFields]=useState<Fields>(empty),[pending,setPending]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState("");
 const baseline=selected?{warehouseCode:selected.warehouseCode,warehouseName:selected.warehouseName,warehouseType:selected.warehouseType,isActive:selected.isActive}:empty;
 const dirty=JSON.stringify(fields)!==JSON.stringify(baseline);
 useEffect(()=>{
  const controller=new AbortController();let active=true;setLoading(true);setLoadError("");
  fetchWarehouseMastersClient(new URLSearchParams({...query,page:String(query.page),limit:"25"}),controller.signal).then(response=>{
   if(!active)return;
   if(!response.payload){setResult(null);setLoadError(response.status===403?"Anda tidak memiliki akses untuk melihat gudang.":response.status===401?"Sesi berakhir. Masuk kembali untuk melanjutkan.":response.message||"Daftar gudang belum dapat dimuat. Coba kembali.");}
   else setResult(response.payload);
  }).catch(()=>{if(active){setResult(null);setLoadError("Daftar gudang belum dapat dihubungi. Periksa koneksi lalu coba kembali.");}}).finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;controller.abort();};
 },[query,reload]);
 useEffect(()=>{if(error)errorRef.current?.focus();},[error]);
 const choose=async(row:WarehouseMasterRecord|null)=>{
  if(pending||uncertain)return;
  if(dirty&&!await alert.confirm({title:"Ganti formulir?",description:"Isian yang belum disimpan akan hilang.",confirmLabel:"Ganti formulir",cancelLabel:"Lanjut mengisi"}))return;
  setSelected(row);setFields(row?{warehouseCode:row.warehouseCode,warehouseName:row.warehouseName,warehouseType:row.warehouseType,isActive:row.isActive}:empty);setError("");intent.reset();attempted.current=null;
 };
 const close=async()=>{if(pending||uncertain)return;if(!dirty||await alert.confirm({title:"Tutup pengelolaan gudang?",description:"Isian yang belum disimpan akan hilang.",confirmLabel:"Tutup",cancelLabel:"Lanjut mengisi"}))onClose();};
 const submit=async()=>{
  if(pending)return;
  const body={...fields,...(selected?{warehouseId:selected.warehouseId,expected:baseline}:{})};
  const parsed=saveWarehouseMasterSchema.safeParse({...body,operationKey:"validation",businessEventKey:"validation"});
  if(!uncertain&&!parsed.success){setError(parsed.error.issues.some(issue=>issue.path[0]==="warehouseType")?"Pilih jenis gudang Restore, Stock, Bahan, atau Tools.":"Lengkapi kode dan nama gudang. Kode maksimal 30 karakter dan nama maksimal 255 karakter.");return;}
  if(!uncertain&&selected&&(selected.isActive&&!fields.isActive||selected.warehouseType!==fields.warehouseType)&&!await alert.confirm({title:fields.isActive?"Ganti jenis gudang?":"Nonaktifkan gudang?",description:fields.isActive?"Jenis gudang yang masih berisi barang tidak dapat diganti.":"Gudang tidak dapat dipilih untuk lokasi baru. Pastikan semua lokasi sudah kosong dan nonaktif.",confirmLabel:fields.isActive?"Ganti jenis":"Nonaktifkan",cancelLabel:"Periksa kembali"}))return;
  const key=intent.key(body),command=uncertain&&attempted.current?attempted.current:{...body,operationKey:key,businessEventKey:key} as SaveWarehouseMaster;
  attempted.current=command;setPending(true);setError("");
  try{
   const response=await saveWarehouseMaster(command);
   if(!response.success){setUncertain(response.uncertain);setError(response.message||"Gudang belum dapat disimpan. Periksa isian lalu coba kembali.");return;}
   setUncertain(false);setSelected(response.result);setFields({warehouseCode:response.result.warehouseCode,warehouseName:response.result.warehouseName,warehouseType:response.result.warehouseType,isActive:response.result.isActive});intent.reset();attempted.current=null;setReload(value=>value+1);onChanged();alert.notifySuccess("Gudang disimpan");
  }catch{setUncertain(true);setError("Hasil penyimpanan belum pasti. Periksa hasil transaksi untuk melanjutkan tanpa membuat gudang ganda.");}finally{setPending(false);}
 };
 const columns:ColDef<WarehouseMasterRecord>[]=[{field:"warehouseName",headerName:"Gudang",minWidth:200,flex:1},{field:"warehouseCode",headerName:"Kode",minWidth:130},{field:"warehouseType",headerName:"Jenis",minWidth:130,valueFormatter:params=>typeOptions.find(option=>option.value===params.value)?.label??String(params.value)},{field:"isActive",headerName:"Status",minWidth:120,valueFormatter:params=>params.value?"Aktif":"Nonaktif"},{field:"locationCount",headerName:"Lokasi",minWidth:110}];
 return <WorkspaceDialog title="Kelola gudang" onClose={()=>void close()} pending={pending||uncertain}>{alert.alertElement}<div className="space-y-4">
  <form onSubmit={event=>{event.preventDefault();setQuery(current=>({...current,search,page:1}));}} className="flex flex-wrap items-end gap-2"><label className="min-w-40 flex-1 text-sm">Cari gudang<CompactInput className="mt-1 min-h-11" type="search" value={search} onChange={event=>setSearch(event.target.value)} maxLength={100} placeholder="Nama, kode, atau jenis"/></label><ActionButton sentenceCase className={buttonClass} type="submit" disabled={loading}>Cari</ActionButton></form>
  {loading?<p role="status" className="text-sm">Memuat gudang...</p>:loadError?<div role="alert" className="space-y-2 text-sm"><p>{loadError}</p><ActionButton sentenceCase className={buttonClass} onClick={()=>setReload(value=>value+1)}>Coba kembali</ActionButton></div>:result?.data.length?<SmsAgGrid<WarehouseMasterRecord> className="sms-touch-grid" heightClassName="h-60" rowData={result.data} defaultColDef={{comparator:()=>0}} suppressMultiSort columnDefs={columns.map(column=>({...column,filter:false,sort:column.field===query.sortBy?query.sortDirection as "asc"|"desc":undefined}))} getRowId={params=>String(params.data.warehouseId)} rowHeight={46} onRowClicked={event=>void choose(event.data??null)} onCellKeyDown={event=>{if((event.event as KeyboardEvent)?.key==="Enter")void choose(event.data??null);}} onSortChanged={event=>{if(event.source!=="uiColumnSorted")return;const sort=event.api.getColumnState().find(column=>column.sort);setQuery(current=>({...current,page:1,sortBy:sort?.colId??"warehouseName",sortDirection:sort?.sort??"asc"}));}}/>:<EmptyRow message={query.search?"Tidak ada gudang yang cocok. Coba kata lain.":"Belum ada gudang. Tambahkan gudang pertama melalui formulir di bawah."}/>}
  {result&&!loading?<nav aria-label="Halaman daftar gudang" className="flex flex-wrap items-center justify-between gap-2 text-sm"><span>{result.meta.total} gudang</span><div className="flex gap-2"><ActionButton sentenceCase className={buttonClass} disabled={!result.meta.hasPrev} onClick={()=>setQuery(current=>({...current,page:current.page-1}))}>Sebelumnya</ActionButton><ActionButton sentenceCase className={buttonClass} disabled={!result.meta.hasNext} onClick={()=>setQuery(current=>({...current,page:current.page+1}))}>Berikutnya</ActionButton></div></nav>:null}
  <form onSubmit={event=>{event.preventDefault();void submit();}} className="space-y-3 border-t border-border pt-4"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{selected?"Edit gudang":"Tambah gudang"}</h3>{selected?<ActionButton sentenceCase className={buttonClass} disabled={pending||uncertain} onClick={()=>void choose(null)}>Tambah baru</ActionButton>:null}</div>
   {error?<p ref={errorRef} tabIndex={-1} role="alert" className="border border-destructive/40 bg-destructive/5 p-3 text-sm">{error}</p>:null}
   {uncertain?<p role="status" className="text-sm text-muted-foreground">Isian dikunci sampai hasil transaksi diketahui. Gunakan Periksa hasil transaksi untuk mencoba kembali.</p>:null}
   <fieldset disabled={pending||uncertain} className="grid gap-3 sm:grid-cols-2 [&_button]:min-h-11"><label className="text-sm">Kode<CompactInput className="mt-1 min-h-11" required maxLength={30} value={fields.warehouseCode} onChange={event=>setFields(current=>({...current,warehouseCode:event.target.value}))}/></label><label className="text-sm">Nama gudang<CompactInput className="mt-1 min-h-11" required maxLength={255} value={fields.warehouseName} onChange={event=>setFields(current=>({...current,warehouseName:event.target.value}))}/></label><label className="text-sm" htmlFor="warehouse-master-type">Jenis<SearchableSelect id="warehouse-master-type" ariaLabel="Jenis gudang" value={fields.warehouseType} options={typeOptions} onChange={value=>setFields(current=>({...current,warehouseType:value}))}/></label><label className="flex min-h-11 items-center gap-2 self-end text-sm"><input type="checkbox" checked={fields.isActive} onChange={event=>setFields(current=>({...current,isActive:event.target.checked}))}/>Aktif</label></fieldset>
   <div className="flex justify-end"><ActionButton sentenceCase variant="primary" className={buttonClass} type="submit" disabled={pending}>{pending?"Menyimpan...":uncertain?"Periksa hasil transaksi":"Simpan gudang"}</ActionButton></div>
  </form>
 </div></WorkspaceDialog>;
}
