"use client";

import { useEffect, useRef, useState } from "react";
import { ZodError } from "zod";
import type { PurchaseCommand,PurchaseRow, PurchaseWorkspace } from "@smsystem/contracts/purchase";
import { executePurchaseCommand,fetchPurchaseReferences,PurchaseRequestError } from "@/shared/api/purchase/purchase";
import { ActionButton, CompactInput, CompactTextarea, SearchableSelect } from "@/shared/ui/compact";
import { PurchasePhysicalFields } from "./purchase-physical-fields";
import { WorkspaceDialog } from "@/shared/ui/workspace-dialog";
import { ReferenceSelect,type ReferenceEntry } from "@/shared/ui/reference-select";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { buildPurchaseCommand, requestAcceptanceValues, type PurchaseAction, type PurchaseField } from "../command-form";
import { purchaseApprovalValues, purchaseInitialValues, purchaseOptionLabels, purchaseRiskDescriptions,purchaseReceiptTracking } from "../presentation";

const buttonClass="min-h-11 normal-case tracking-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const technicalFields=new Set(["expectedVersion","expectedProcessingVersion","approvalResultId","poItemId","sourceBalanceId","id","inspectionId"]);

export function PurchaseCommandDialog({action,workspace,selected,initialRequest,initialValues,onClose,onComplete}:{action:PurchaseAction;workspace:PurchaseWorkspace;selected?:PurchaseRow|null;initialRequest?:{subjectType:"PR"|"WOV";subjectId:string};initialValues?:Record<string,string>;onClose:()=>void;onComplete:(message:string)=>void}){
 const hiddenField=(key:string)=>technicalFields.has(key)&&!(key==="sourceBalanceId"&&action.type==="return.create")&&!(key==="poItemId"&&action.type!=="order.revise");
 const [references,setReferences]=useState(()=>["request.complete-price-check","request.complete-information","request.cancel-remainder"].includes(action.type)&&selected&&!workspace.references.requestItems.some(item=>item.id===selected.id)?{...workspace.references,requestItems:[...workspace.references.requestItems,{id:selected.id,label:`${selected.number} / ${selected.title}`,prId:selected.subjectId??"",itemId:null,qty:selected.qty??"0",uom:"",version:selected.version,intent:selected.intent,processingVersion:selected.processingVersion,originalQuantity:selected.originalQuantity,cancelledQuantity:selected.cancelledQuantity}]}:workspace.references);
 const mergeReferences=(source:keyof PurchaseWorkspace["references"],entries:ReferenceEntry[])=>setReferences(previous=>({...previous,[source]:[...new Map([...(previous[source]??[]),...entries].map(entry=>[String(entry.id),entry])).values()]}));
 const [values,setValues]=useState<Record<string,string>>(()=>action.type==="request.accept"?requestAcceptanceValues(references,initialRequest?.subjectType??"PR",initialRequest?.subjectId??""):{...purchaseInitialValues(action,references,selected),...initialValues});
 const [lines,setLines]=useState<Record<string,string>[]>(()=>action.type==="order.revise"&&selected?references.orderItems.filter(item=>item.poId===selected.id).map(item=>({poItemId:item.id,itemId:item.itemId,qty:item.qty,unitPrice:item.unitPrice,uom:item.uom,allocations:JSON.stringify(item.allocations)})):[{}]);
 const [pending,setPending]=useState(false),[error,setError]=useState<string|null>(null);
 const [uncertain,setUncertain]=useState(false);
 const attempted=useRef<PurchaseCommand|null>(null);
 const locked=pending||uncertain;
 const [dirty,setDirty]=useState(false);
 const [loadingRevision,setLoadingRevision]=useState(action.type==="order.revise");
 const [revisionReady,setRevisionReady]=useState(action.type!=="order.revise");
 const [loadingApproval,setLoadingApproval]=useState(false);
 useEffect(()=>{
  if(action.type!=="order.revise"||!values.poId)return;
  const controller=new AbortController();
  setLoadingRevision(true);setRevisionReady(false);setError(null);
  void fetchPurchaseReferences("orderItems",values.poId,controller.signal).then(page=>{
   if(controller.signal.aborted)return;
   if(page.meta.hasMoreRows||!page.rows.length)throw new Error("Rincian PO belum lengkap. Tutup formulir dan periksa data PO sebelum merevisi.");
   setReferences(previous=>({...previous,orderItems:[...previous.orderItems.filter(item=>item.poId!==values.poId),...page.rows]}));
   setLines(page.rows.map(item=>({poItemId:item.id,itemId:item.itemId,qty:item.qty,unitPrice:item.unitPrice,uom:item.uom,allocations:JSON.stringify(item.allocations)})));
   setRevisionReady(true);
  }).catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:"Rincian PO belum dapat dimuat. Tutup formulir lalu coba kembali.");}).finally(()=>{if(!controller.signal.aborted)setLoadingRevision(false);});
  return ()=>controller.abort();
 },[action.type,values.poId]);
 useEffect(()=>{
  if(action.type!=="order.release"&&action.type!=="wov.release")return;
  const document=action.type==="order.release"?references.orders.find(row=>row.id===values.poId):references.assignments.find(row=>row.id===values.assignmentId);
  const subjectId=action.type==="order.release"?(document as PurchaseWorkspace["references"]["orders"][number]|undefined)?.pendingRevisionId:document?.id;
  setValues(current=>({...current,approvalResultId:""}));
  if(!document||!subjectId)return;
  const controller=new AbortController();setLoadingApproval(true);
  void fetchPurchaseReferences("approvalResults",subjectId,controller.signal).then(page=>{
   if(controller.signal.aborted)return;
   const result=page.rows.find(row=>row.subjectType===(action.type==="order.release"?"PO_REVISION":"WOV_ASSIGNMENT")&&row.subjectId===subjectId&&row.version===document.version);
   setValues(current=>({...current,expectedVersion:String(document.version),approvalResultId:result?.id??""}));
  }).catch(()=>{if(!controller.signal.aborted)setError("Keputusan persetujuan belum dapat dimuat. Tutup formulir lalu coba kembali.");}).finally(()=>{if(!controller.signal.aborted)setLoadingApproval(false);});
  return()=>controller.abort();
 },[action.type,values.poId,values.assignmentId]);
 const errorBox=useRef<HTMLDivElement>(null);
 const alert=useSweetAlert();
 const close=async()=>{if(uncertain){setError("Hasil transaksi belum dapat dipastikan. Pilih Periksa hasil transaksi untuk mencoba kembali dengan identitas yang sama sebelum menutup formulir.");return;}if(!dirty||await alert.confirm({title:"Tutup formulir?",description:"Isian yang belum disimpan akan hilang. Kembali ke formulir jika masih ingin melanjutkan.",confirmLabel:"Tutup formulir",cancelLabel:"Lanjut mengisi"}))onClose();};
 const intent=useRef<{operationKey:string;businessEventKey:string}|null>(null);
 const requestToAccept=(values.subjectType==="WOV"?references.wov:references.requests).find(request=>request.id===values.subjectId);
 const update=(key:string,value:string,index?:number)=>{
  if(locked)return;
  intent.current=null;setDirty(true);setError(null);
  if(index===undefined){
   if(action.type==="assignment.set"&&key==="assignmentSubjectType"){setValues(current=>({...current,assignmentSubjectType:value,prItemId:"",wovId:""}));return;}
   if(action.type==="request.accept"&&(key==="subjectType"||key==="subjectId")){setValues(current=>requestAcceptanceValues(references,key==="subjectType"?value:current.subjectType,key==="subjectId"?value:""));return;}
   const order=key==="poId"?references.orders.find(order=>order.id===value):null;
   const assignment=key==="assignmentId"?references.assignments.find(assignment=>assignment.id===value):null;
   const vendor=key==="id"?references.vendors.find(vendor=>vendor.id===value):null;
   const carrier=key==="carrierId"?references.carriers?.find(row=>row.id===value):null;
   const quotation=key==="quotationId"?references.quotations?.find(row=>row.id===value):null;
   setValues(current=>({...current,[key]:value,...(key==="shipmentId"?{expectedVersion:String(references.shipments?.find(row=>row.id===value)?.version??"")}:{ }),...(key==="poId"||key==="assignmentId"?purchaseApprovalValues(references,order?.id,assignment?.id):{}),...(vendor?{name:vendor.label}:{}),...(action.type==="carrier.save"&&key==="carrierId"?{code:carrier?.code??"",name:carrier?.name??"",trackingUrl:carrier?.trackingUrl??"",active:carrier?Number(carrier.active)===1?"ACTIVE":"INACTIVE":"ACTIVE"}:{}),...(quotation?{currency:quotation.currency}:{})}));
   if(key==="prItemId"&&["request.complete-price-check","request.complete-information","request.cancel-remainder"].includes(action.type))setValues(current=>({...current,expectedVersion:String(references.requestItems.find(item=>item.id===value)?.version??""),expectedProcessingVersion:String(references.requestItems.find(item=>item.id===value)?.processingVersion??"")}));
   if(key==="vendorId")setValues(current=>({...current,quotationId:""}));
   if(key==="poId"&&action.type==="order.revise")setLines(references.orderItems.filter(item=>item.poId===value).map(item=>({poItemId:item.id,itemId:item.itemId,qty:item.qty,unitPrice:item.unitPrice,uom:item.uom,allocations:JSON.stringify(item.allocations)})));
   if(key==="poId"&&action.type==="receipt.create"||key==="wovId"||key==="assignmentId")setLines([{}]);
  }else setLines(current=>current.map((line,i)=>{
   if(i!==index)return line;
   const item=key==="itemId"?references.items.find(item=>item.id===value):null;
   return {...line,[key]:value,...(item?{uom:item.uom}:{}),...(key==="poItemId"?{shipmentItemId:"",physicalItems:"",receivedItemId:""}:key==="receivedItemId"?{physicalItems:""}:{}),...(key==="grItemId"||key==="disposition"?{sourceBalanceId:""}:{})};
  }));
 };
 const renderField=(field:PurchaseField,index?:number)=>{
  if(hiddenField(field.key))return null;
  if(action.type==="shipment.create"&&field.key==="carrierName"&&values.carrierId)return null;
  if(action.type==="assignment.set"&&((field.key==="prItemId"&&values.assignmentSubjectType==="WOV")||(field.key==="wovId"&&values.assignmentSubjectType!=="WOV")))return null;
  const optional=field.optional&&!(action.type==="assignment.set"&&["prItemId","wovId"].includes(field.key));
  const current=index===undefined?values:lines[index],value=current[field.key]??"";
  let options:{id:string;label:string}[]|undefined=field.source?(references[field.source]??[]):field.options?.map(value=>({id:value,label:purchaseOptionLabels[value]??value}));
  if(action.type==="request.accept"&&field.key==="subjectId")options=(values.subjectType==="WOV"?references.wov:references.requests).filter(request=>request.submittedBy&&!request.receivedBy&&request.approvalDecision==="APPROVED");
  if(action.type==="assignment.set"&&field.key==="wovId")options=references.wov.filter(request=>!!request.receivedBy&&request.approvalDecision==="APPROVED");
  if(action.type==="assignment.set"&&field.key==="role"&&values.assignmentSubjectType==="WOV")options=[{id:"HUNTER",label:"Koordinasi WOV"},{id:"ADMIN",label:"Administrasi"}];
  if(field.source==="orderItems"&&values.poId)options=references.orderItems.filter(item=>item.poId===values.poId);
  if(field.source==="shipmentItems")options=references.shipmentItems?.filter(item=>item.poItemId===current.poItemId);
  if(field.source==="wovItems")options=references.wovItems.filter(item=>item.wovId===values.wovId);
  if(field.source==="assignmentItems")options=references.assignmentItems.filter(item=>item.assignmentId===values.assignmentId);
  const source=action.type==="request.accept"&&field.key==="subjectId"&&values.subjectType==="WOV"?"wov":field.source;
  const parentId=source==="quotations"?values.vendorId:source==="orderItems"||source==="receiptItems"?values.poId:source==="wovItems"||source==="assignments"?values.wovId:source==="assignmentItems"||source==="cycleItems"?values.assignmentId:source==="shipmentItems"?current.poItemId:source==="returnSources"?current.grItemId:undefined;
  const prerequisite=source==="quotations"&&!values.vendorId?"Pilih vendor terlebih dahulu.":source==="orderItems"&&action.type==="receipt.create"&&!values.poId?"Pilih Purchase Order terlebih dahulu.":source==="shipmentItems"&&!current.poItemId?"Pilih item PO terlebih dahulu.":source==="wovItems"&&!values.wovId?"Pilih WOV terlebih dahulu.":["assignmentItems","cycleItems"].includes(source??"")&&!values.assignmentId?"Pilih penugasan vendor terlebih dahulu.":source==="returnSources"&&(!current.grItemId||!current.disposition)?"Pilih item penerimaan dan hasil QC terlebih dahulu.":undefined;
  const tracking=purchaseReceiptTracking(references,current);
  if(field.kind==="physical"&&tracking!=="INDIVIDUAL"&&tracking!=="CONTAINER")return null;
  if(field.source==="carriers"&&action.type==="shipment.create")options=(references.carriers??[]).filter(row=>Number(row.active)===1);
  if(field.source==="quotations")options=(references.quotations??[]).filter(row=>!values.vendorId||row.vendorId===values.vendorId);
  if(field.source==="returnSources")options=(references.returnSources??[]).filter(entry=>entry.grItemId===current.grItemId&&entry.disposition===current.disposition);
  const id=`purchase-${field.key}-${index??"header"}`;
  const change=(value:string)=>update(field.key,(field.kind==="quantity"||field.kind==="amount")?value.replace(",","."):value,index);
  return <div key={field.key} className={field.kind==="textarea"||field.kind==="allocations"||field.kind==="physical"||field.kind==="scopes"?"min-w-0 sm:col-span-2":"min-w-0"}>
   {field.kind!=="scopes"&&field.kind!=="physical"?<label htmlFor={id} className="mb-1.5 block text-sm font-medium text-foreground">{field.label}{optional?<span className="font-normal text-muted-foreground"> (opsional)</span>:null}</label>:null}
   {field.kind==="physical"?<PurchasePhysicalFields value={value} policy={tracking as "INDIVIDUAL"|"CONTAINER"} disabled={locked} onChange={change}/>:field.kind==="allocations"?<div className="space-y-2">
    {(JSON.parse(value||"[]") as {prItemId:string;qty:string}[]).map((allocation,allocationIndex,allocations)=><div key={allocationIndex} className="grid grid-cols-1 gap-2 border border-border p-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
     <ReferenceSelect source="requestItems" endpoint="purchase" onLoaded={mergeReferences} ariaLabel={`Item PR alokasi ${allocationIndex+1}`} value={allocation.prItemId} onChange={prItemId=>change(JSON.stringify(allocations.map((entry,i)=>i===allocationIndex?{...entry,prItemId}:entry)))} options={references.requestItems.map(item=>({value:item.id,label:item.label}))} placeholder="Pilih kebutuhan PR" disabled={locked}/>
     <CompactInput className="min-h-11" aria-label={`Jumlah alokasi ${allocationIndex+1}`} value={allocation.qty} required inputMode="decimal" pattern="[0-9]+([.][0-9]{1,6})?" placeholder="Jumlah" disabled={locked} onChange={event=>change(JSON.stringify(allocations.map((entry,i)=>i===allocationIndex?{...entry,qty:event.target.value.replace(",",".")}:entry)))}/>
     <ActionButton sentenceCase className={buttonClass} disabled={locked} aria-label={`Hapus alokasi ${allocationIndex+1}`} onClick={()=>change(JSON.stringify(allocations.filter((_,i)=>i!==allocationIndex)))}>Hapus</ActionButton>
    </div>)}
    <ActionButton sentenceCase className={buttonClass} disabled={locked} onClick={()=>change(JSON.stringify([...JSON.parse(value||"[]"),{prItemId:"",qty:""}]))}>Tambah alokasi PR</ActionButton>
   </div>:field.kind==="scopes"?<fieldset><legend className="mb-2 text-sm font-medium">{field.label} (opsional)</legend><div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{options?.map(option=><label key={option.id} className="flex min-h-11 cursor-pointer items-center gap-3 border border-border px-3 py-2 text-sm"><input type="checkbox" disabled={locked} checked={value.split(",").includes(option.id)} onChange={event=>change((event.target.checked?[...value.split(",").filter(Boolean),option.id]:value.split(",").filter(id=>id!==option.id)).join(","))} className="h-4 w-4 accent-primary focus-visible:outline-2 focus-visible:outline-primary"/>{option.label}</label>)}</div><p className="mt-2 text-xs text-muted-foreground">Digunakan untuk pembagian pekerjaan. Akses anggota tetap mengikuti izin yang diberikan.</p></fieldset>:options&&source?<ReferenceSelect key={`${id}-${source}-${parentId??""}-${field.source==="returnSources"?current.disposition:""}`} disposition={field.source==="returnSources"?current.disposition as "ACCEPTED"|"REJECTED":undefined} source={source} endpoint="purchase" parentId={parentId} onLoaded={mergeReferences} acceptEntry={entry=>source==="carriers"&&action.type==="shipment.create"?Number(entry.active)===1:source==="returnSources"?entry.disposition===current.disposition:action.type==="assignment.set"&&field.key==="wovId"?!!entry.receivedBy&&entry.approvalDecision==="APPROVED":action.type!=="request.accept"||field.key!=="subjectId"||!!entry.submittedBy&&!entry.receivedBy&&entry.approvalDecision==="APPROVED"} id={id} ariaLabel={field.label} describedBy={prerequisite?`${id}-help`:undefined} value={value} onChange={change} options={options.map(option=>({value:option.id,label:option.label}))} placeholder={optional?"Tidak dipilih":`Pilih ${field.label.toLocaleLowerCase("id-ID")}`} disabled={locked||!!prerequisite}/>:options?<SearchableSelect id={id} ariaLabel={field.label} value={value} onChange={change} options={options.map(option=>({value:option.id,label:option.label}))} placeholder={`Pilih ${field.label.toLocaleLowerCase("id-ID")}`} disabled={locked}/>:field.kind==="textarea"?<CompactTextarea id={id} value={value} rows={3} required={!field.optional} disabled={locked} onChange={event=>change(event.target.value)}/>:<CompactInput id={id} className="min-h-11" value={value} required={!field.optional} disabled={locked} readOnly={field.key==="uom"&&!!current.itemId} type={field.kind==="date"||field.kind==="datetime-local"?field.kind:field.kind==="integer"?"number":["sourceUrl","documentUrl","trackingUrl"].includes(field.key)?"url":"text"} min={field.key==="leadTimeDays"?0:field.kind==="integer"?1:undefined} max={field.key==="leadTimeDays"?3650:undefined} step={field.kind==="integer"?1:undefined} inputMode={field.kind==="quantity"||field.kind==="amount"?"decimal":undefined} pattern={field.kind==="amount"?"[0-9]+([.][0-9]{1,4})?":field.kind==="quantity"?"[0-9]+([.][0-9]{1,6})?":undefined} onChange={event=>change(event.target.value)}/>}
   {prerequisite?<p id={`${id}-help`} className="mt-1 text-xs text-muted-foreground">{prerequisite}</p>:null}
  </div>;
 };
 return <WorkspaceDialog title={action.type==="vendor.save"&&values.id?"Ubah vendor":action.label} onClose={()=>void close()} pending={pending}>
  {alert.alertElement}
  <form className="space-y-5" onSubmit={async event=>{
   event.preventDefault();setError(null);
   try{
    if(action.type==="sourcing.record"){
     if(values.unitPrice?.trim()&&!values.currency?.trim())throw new Error("Isi mata uang untuk harga yang sudah diketahui.");
     if(values.quotationId?.trim()&&!values.vendorId?.trim())throw new Error("Pilih vendor yang menerbitkan dokumen penawaran.");
     if((!values.vendorId?.trim()||!values.qty?.trim()||!values.unitPrice?.trim())&&!values.notes?.trim()&&!values.sourceUrl?.trim())throw new Error("Isi hasil pencarian atau tautan sumber. Vendor, jumlah dan harga boleh dikosongkan jika belum diketahui.");
    }
    if(action.type==="wov.assign"&&!!values.agreedAmount?.trim()!==!!values.currencyCode?.trim())throw new Error("Isi nilai pekerjaan beserta mata uangnya, atau kosongkan keduanya.");
    if(action.type==="receipt.create"&&lines.some(line=>line.receivedItemId&&!purchaseReceiptTracking(references,line)))throw new Error("Data barang yang tiba belum lengkap. Pilih kembali barang tersebut sebelum menyimpan.");
    if(!revisionReady)throw new Error("Tunggu hingga rincian PO selesai dimuat sebelum menyimpan revisi.");
    if(action.type==="request.accept"&&(!requestToAccept?.submittedBy||requestToAccept.approvalDecision!=="APPROVED"))throw new Error("Pengajuan belum disetujui sepenuhnya. Selesaikan approval terlebih dahulu.");
    for(const [index,input] of [values,...(action.lines?lines:[])].entries())for(const field of index===0?action.fields:action.lines!){
     if(!field.optional&&!hiddenField(field.key)&&!(input[field.key]??"").trim()){document.getElementById(`purchase-${field.key}-${index===0?"header":index-1}`)?.focus();throw new Error(`Lengkapi ${field.label.toLocaleLowerCase("id-ID")}${index>0?` pada item ${index}`:""}.`);}
    }
    if(action.fields.some(field=>field.key==="expectedVersion")&&!values.expectedVersion)throw new Error("Versi dokumen belum tersedia. Tutup formulir dan muat ulang data sebelum melanjutkan.");
    if(action.fields.some(field=>field.key==="approvalResultId")&&!values.approvalResultId)throw new Error("Persetujuan komersial untuk versi dokumen ini belum tersedia. Selesaikan approval sebelum merilisnya.");
    const postingLines=lines.map(line=>{
     if(action.type!=="return.create")return line;
     const receipt=references.receiptItems.find(item=>item.id===line.grItemId);
     return {...line,sourceBalanceId:line.sourceBalanceId||((line.disposition==="REJECTED"?receipt?.rejectedBalanceId:receipt?.acceptedBalanceId)??"")};
    });
    intent.current??={operationKey:crypto.randomUUID(),businessEventKey:crypto.randomUUID()};
    const command=uncertain&&attempted.current?attempted.current:buildPurchaseCommand(action,values,postingLines,intent.current);
    const risk=purchaseRiskDescriptions[action.type];
    if(!uncertain&&risk&&!await alert.confirm({title:`${action.label}?`,description:risk,confirmLabel:action.label,cancelLabel:"Periksa kembali"}))return;
    attempted.current=command;
    setPending(true);
    await executePurchaseCommand(command);
    setUncertain(false);
    onComplete(action.type==="request.accept"?"Pengajuan diterima untuk diproses Purchasing.":`${action.label} berhasil disimpan.`);
   }catch(cause){
    setUncertain(cause instanceof PurchaseRequestError&&cause.resultUncertain);
    setError(cause instanceof ZodError?"Periksa kelengkapan isian. Jumlah harus positif dan maksimal 6 angka desimal; harga boleh nol. Nilai pekerjaan vendor memakai maksimal 4 angka desimal.":cause instanceof Error?cause.message:"Transaksi belum tersimpan. Periksa isian lalu coba kembali.");
    requestAnimationFrame(()=>errorBox.current?.focus());
   }finally{setPending(false);}
  }}>
   {action.type.endsWith(".correct-inspection")?<p className="text-sm leading-6 text-muted-foreground">Koreksi pemeriksaan: {values.inspectionLabel}. Jumlah total harus tetap sama dengan pemeriksaan yang dipilih.</p>:null}
   {action.type==="request.accept"?<p className="text-sm leading-6 text-muted-foreground">Terima pengajuan yang sudah disetujui untuk mulai dikerjakan tim. Persetujuan PO atau penetapan vendor tetap diproses terpisah.</p>:null}
   {action.type==="sourcing.record"?<p className="text-sm leading-6 text-muted-foreground">Catat informasi yang sudah diketahui. Jika barang belum ditemukan atau harga belum tersedia, kosongkan isian tersebut dan tulis hasil pencarian pada catatan.</p>:null}
   {action.type==="assignment.set"?<p className="text-sm leading-6 text-muted-foreground">Pilih pengajuan yang sudah diterima Purchasing. Penugasan membagi pekerjaan tanpa mengubah izin anggota atau menentukan vendor.</p>:null}
   {uncertain?<p role="status" className="border border-warning/40 bg-warning/5 p-3 text-sm text-foreground">Hasil transaksi belum dapat dipastikan. Isian dikunci agar tidak terkirim sebagai transaksi baru. Periksa hasil dengan mengirim ulang transaksi yang sama.</p>:null}
   {loadingRevision?<p role="status" className="text-sm text-muted-foreground">Memuat seluruh rincian PO...</p>:null}
   {loadingApproval?<p role="status" className="text-sm text-muted-foreground">Memeriksa persetujuan untuk versi dokumen ini...</p>:null}
   <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{action.fields.map(field=>renderField(field))}</div>
   {action.lines?<section className="space-y-3" aria-label="Rincian barang">{lines.map((_,index)=><fieldset key={index} disabled={locked||loadingRevision} className="min-w-0 border border-border p-3"><legend className="px-1 text-sm font-semibold">Item {index+1}</legend><div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{action.lines!.map(field=>renderField(field,index))}</div>{lines.length>1?<ActionButton sentenceCase className={`${buttonClass} mt-3`} variant="danger" onClick={()=>{intent.current=null;setDirty(true);setLines(current=>current.filter((_,i)=>i!==index));}}>Hapus item {index+1}</ActionButton>:null}</fieldset>)}<ActionButton sentenceCase className={buttonClass} disabled={locked||loadingRevision||lines.length>=100} onClick={()=>{intent.current=null;setDirty(true);setLines(current=>[...current,{}]);}}>Tambah item</ActionButton></section>:null}
   {error?<div ref={errorBox} tabIndex={-1} role="alert" className="border border-destructive/40 bg-destructive/5 p-3 text-sm leading-6 text-foreground focus-visible:outline-2 focus-visible:outline-destructive">{error}</div>:null}
   <footer className="flex flex-wrap justify-end gap-2 border-t border-border pt-4"><ActionButton sentenceCase className={buttonClass} disabled={locked} onClick={()=>void close()}>Batal</ActionButton><ActionButton sentenceCase className={buttonClass} type="submit" variant="primary" disabled={pending||!revisionReady||loadingRevision||loadingApproval}>{pending?"Menyimpan...":uncertain?"Periksa hasil transaksi":action.type==="order.create"?"Simpan draft PO":"Simpan"}</ActionButton></footer>
  </form>
 </WorkspaceDialog>;
}
