"use client";

import { ZodError } from "zod";
import { useRef, useState } from "react";
import type { InventoryCommand, InventoryWorkspace } from "@smsystem/contracts/inventory";
import { ActionButton, CompactInput, CompactTextarea, SearchableSelect } from "@/shared/ui/compact";
import { WorkspaceDialog } from "@/shared/ui/workspace-dialog";
import { executeInventoryCommand,InventoryRequestError } from "@/shared/api/warehouse/inventory";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { inventoryOptionLabels,inventoryRiskDescriptions } from "../inventory-navigation";
import { InventoryReferenceSelect } from "./inventory-reference-select";
import { buildInventoryCommand,inventorySelectionValues, type InventoryAction, type InventoryField } from "../inventory-command-form";

const buttonClass="min-h-11 normal-case tracking-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
export function InventoryCommandDialog({ action, workspace, selected, onClose, onComplete,own=false }: {
  action: InventoryAction; workspace: InventoryWorkspace; selected?:Record<string,unknown>|null; onClose: () => void; onComplete: (message: string, warning?:boolean) => void;own?:boolean;
}) {
  const [references,setReferences]=useState(workspace.references);
  const [values, setValues] = useState<Record<string,string>>(()=>{
    if(!selected)return {active:"true",decimalAllowed:"true",usable:"true"};
    const position=references.positions.find(position=>position.id===selected.id);
    const selectedItems=Array.isArray(selected.items)?selected.items as Array<{id:string}>:[];
    const request=selectedItems.length===1?references.requestItems.find(item=>item.id===selectedItems[0].id):null;
    if(action.action==="CONFIGURE_LOCATION_CAPACITY")return{locationId:String(selected.id),expectedVersion:String(selected.version),parentLocationId:String(selected.parentLocationId??""),capacityMethod:String(selected.capacityMethod??"NONE"),capacityItemId:String(selected.capacityItemId??""),capacityQuantity:String(selected.capacityQuantity??""),manualOccupancy:String(selected.manualOccupancy??"UNKNOWN"),notes:String(selected.notes??"")};
    if(action.action==="REPLACEMENT_DISPOSITION")return{replacementId:String(selected.id),expectedVersion:String(selected.version)};
    if(action.action==="RELEASE_PART_ALLOCATION")return{allocationId:String(selected.id)};
    if(["SAVE_UOM","SAVE_ITEM_GROUP","SAVE_ITEM_CATEGORY","SAVE_ITEM_CONDITION"].includes(action.action))return Object.fromEntries(Object.entries(selected).filter(([,value])=>value!==null&&typeof value!=="object").map(([key,value])=>[key,["active","decimalAllowed","usable"].includes(key)?String(value===true||Number(value)===1):String(value)]));
    return {...(position?{balanceId:position.id,sourceBalanceId:position.id,...(action.action==="COUNT"?{expectedVersion:position.version}:{})}:{}),...(request?inventorySelectionValues(action.action,references,"requestItemId",request.id):{}),...(action.action==="INVESTIGATE_INCIDENT"?{incidentId:String(selected.id),expectedVersion:String(selected.version)}:{}),...(action.action==="SETTLE_REPLACEMENT"?{transferId:String(selected.id)}:{}),...(["CONSUME_MATERIAL","RETURN_MATERIAL"].includes(action.action)?inventorySelectionValues(action.action,references,"materialIssueId",String(selected.id)):{}),...(action.action==="RETURN_LOAN"?{loanId:String(selected.id)}:{}),...(action.action==="REVERSE"?{movementId:String(selected.id)}:{}),...(action.action==="ADJUST_COUNT"?{countId:String(selected.id)}:{})};
  });
  const [lines, setLines] = useState<Record<string, string>[]>([{}]);
  const [pending, setPending] = useState(false);
  const [uncertain,setUncertain]=useState(false);
  const attempted=useRef<InventoryCommand|null>(null);
  const [error, setError] = useState<string | null>(null);
  const alert=useSweetAlert();
  const [dirty,setDirty]=useState(false);
  const close=async()=>{if(uncertain){setError("Hasil transaksi belum pasti. Pilih Periksa hasil transaksi sebelum menutup formulir.");return;}if(!dirty||await alert.confirm({title:"Tutup formulir?",description:"Isian yang belum disimpan akan hilang. Kembali ke formulir jika masih ingin melanjutkan.",confirmLabel:"Tutup formulir",cancelLabel:"Lanjut mengisi"}))onClose();};
  const errorBox=useRef<HTMLDivElement>(null);
  const intent = useRef<{ operationKey: string; businessEventKey: string } | null>(null);
  const update = (key: string, value: string, index?: number) => {
    if(pending||uncertain)return;
    intent.current = null;setDirty(true);
    setError(null);
    if(key==="carId")setLines(current=>current.map(line=>({...line,masterPanelId:"",countdownId:""})));
    if (index === undefined) {
      setValues(current => ({ ...current,...inventorySelectionValues(action.action,references,key,value),...(key==="carId"?{masterPanelId:""}:{}),...(key==="sourceBalanceId"?{partAllocationId:""}:{}) }));
    } else setLines(current => current.map((line, i) => i === index ? { ...line,...inventorySelectionValues(action.action,references,key,value),...(key==="masterPanelId"?{countdownId:""}:{}),...(key==="sourceBalanceId"?{partAllocationId:""}:{}) } : line));
  };
  const renderField = (field: InventoryField, index?: number) => {
    if(field.key==="expectedVersion"||field.key==="newBorrowerId")return null;
    if(field.key==="sourceBalanceId"&&["CONSUME_MATERIAL","RETURN_MATERIAL"].includes(action.action))return null;
    const current = index === undefined ? values : lines[index];
    const value = current[field.key] ?? "";
    let options = field.source ? (references[field.source]??[]).map(entry => ({ id: String(entry.id), label: "label" in entry ? entry.label : entry.name })) : field.options?.map(value => ({ id: value, label: inventoryOptionLabels[value]??value }));
    const panelUnit=field.key==="destinationMasterPanelId"?values.destinationCarId:values.carId;
    if(field.source==="masterPanels"&&action.action!=="MAP_ITEM_PANEL")options=references.masterPanels?.filter(panel=>panel.carId===panelUnit);
    if(field.source==="countdownJobs")options=references.countdownJobs?.filter(job=>job.carId===values.carId&&(!current.masterPanelId||String(job.panelId)===current.masterPanelId));
    if(field.source==="replacementReceipts")options=references.replacementReceipts?.filter(item=>item.carId===values.carId);
    if(field.source==="materialIssues")options=references.materialIssues?.filter(item=>!/^0+(?:\.0+)?$/u.test(item.remainingQuantity));
    if(action.action==="TRANSFER_LOAN_CUSTODY"&&field.key==="destination.custodianPartyId")options=references.parties.filter(party=>party.type==="EMPLOYEE"&&party.employeeId).map(party=>({id:party.id,label:party.name}));
    if(field.source==="substitutions")options=references.substitutions?.filter(item=>item.decision===(action.action==="DECIDE_SUBSTITUTION"?"PENDING":"APPROVED")&&(!values.requestItemId||item.requestItemId===values.requestItemId));
    if(field.source==="masterPanels"||field.source==="countdownJobs"||field.source==="substitutions"||field.source==="materialIssues")options??=[];
    const remote=field.source&&(field.source==="items"||["partySubjects","replacementReceipts","replacementInstallations","replacements","partAllocations","uoms","lots","groups","categories","locationRules","partTransfers","movementItems","incidents"].includes(field.source)||workspace.referenceMeta?.[field.source]?.truncated);
    const unitReference=(field.source==="masterPanels"||field.source==="countdownJobs")&&action.action!=="MAP_ITEM_PANEL";
    const prerequisite=field.source==="replacementReceipts"&&!values.carId?"Pilih bukti pemasangan part baru terlebih dahulu.":unitReference&&!panelUnit?"Pilih unit terlebih dahulu.":undefined;
    if(field.key==="partAllocationId"&&!current.sourceBalanceId)return null;
    if(field.key==="destinationMasterPanelId"&&(values.movementType!=="UNIT_TRANSFER"||!current.sourceBalanceId))return null;
    if(field.key==="returnDeadlineAt"&&current.purpose!=="LOAN")return null;
    if(["capacityItemId","capacityQuantity"].includes(field.key)&&values.capacityMethod!=="QUANTITY")return null;
    if(field.optional&&options?.length===0&&unitReference&&!remote)return null;
    const acceptEntry=(entry:Record<string,unknown>)=>field.source==="replacementReceipts"?entry.carId===values.carId:field.source==="replacements"?["STORED","REJECTED"].includes(String(entry.status)):field.source==="partAllocations"&&field.key==="partAllocationId"?entry.balanceId===current.sourceBalanceId:field.source==="masterPanels"&&unitReference?entry.carId===panelUnit:field.source==="countdownJobs"?entry.carId===values.carId&&(!current.masterPanelId||String(entry.panelId)===current.masterPanelId):field.source==="substitutions"?entry.decision===(action.action==="DECIDE_SUBSTITUTION"?"PENDING":"APPROVED")&&(!values.requestItemId||entry.requestItemId===values.requestItemId):action.action==="TRANSFER_LOAN_CUSTODY"&&field.key==="destination.custodianPartyId"?entry.type==="EMPLOYEE"&&Boolean(entry.employeeId):true;
    const inputId = `inventory-${field.key}-${index ?? "header"}`;
    const requestQuantity=action.action==="REQUEST"&&field.key==="quantity",unit=requestQuantity?references.items.find(item=>item.id===current.itemId)?.unit:null;
    if(field.kind==="date")return <div key={field.key}><label htmlFor={inputId} className="mb-1.5 block text-sm font-medium">{field.label}{field.optional?" (opsional)":""}</label><CompactInput id={inputId} className="min-h-11" type="date" value={value} disabled={pending} required={!field.optional} onChange={event=>update(field.key,event.target.value,index)}/></div>;
    return <div key={field.key} className={field.kind === "textarea" ? "md:col-span-2" : ""}>
      {field.kind === "boolean" ? <label htmlFor={inputId} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"><input id={inputId} type="checkbox" className="h-4 w-4 accent-primary focus-visible:outline-2 focus-visible:outline-primary" checked={value === "true"} disabled={pending} onChange={event => update(field.key, String(event.target.checked), index)} />{field.label}</label> : <>
        <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium text-foreground">{field.label}{field.optional&&field.key!=="returnDeadlineAt" ? " (opsional)" : ""}</label>
        {options&&remote&&field.source?<InventoryReferenceSelect key={`${inputId}-${panelUnit??""}-${current.sourceBalanceId??""}-${current.masterPanelId??""}-${values.requestItemId??""}`} source={field.source} parentId={field.source==="replacementReceipts"?values.carId:unitReference?panelUnit:field.key==="partAllocationId"?current.sourceBalanceId:undefined} panelId={field.source==="countdownJobs"?current.masterPanelId:undefined} own={own} acceptEntry={acceptEntry} onLoaded={(source,entries)=>setReferences(previous=>({...previous,[source]:[...new Map([...(previous[source]??[]),...entries].map(entry=>[String(entry.id),entry])).values()]}))} id={inputId} ariaLabel={field.label} describedBy={prerequisite?`${inputId}-help`:undefined} value={value} disabled={pending||!!prerequisite} onChange={value=>update(field.key,value,index)} options={options.map(option=>({value:option.id,label:option.label}))} placeholder={`Pilih ${field.label.toLocaleLowerCase("id-ID")}`}/>:options ? <SearchableSelect id={inputId} ariaLabel={field.label} describedBy={prerequisite?`${inputId}-help`:undefined} value={value} disabled={pending||!!prerequisite} onChange={value=>update(field.key,value,index)} options={options.map(option=>({value:option.id,label:option.label}))} placeholder={field.optional?"Tidak dipilih":`Pilih ${field.label.toLocaleLowerCase("id-ID")}`} /> : field.kind === "textarea" ? <CompactTextarea id={inputId} rows={3} value={value} disabled={pending} required={!field.optional||field.key==="returnDeadlineAt"&&current.purpose==="LOAN"} onChange={event => update(field.key, field.kind==="quantity"?event.target.value.replace(",","."):event.target.value, index)} /> : <CompactInput className="min-h-11" id={inputId} aria-describedby={requestQuantity?`${inputId}-unit`:undefined} value={value} disabled={pending} required={!field.optional||field.key==="returnDeadlineAt"&&current.purpose==="LOAN"} inputMode={field.kind === "quantity" ? "decimal" : undefined} pattern={field.kind === "quantity" ? "[0-9]+([.][0-9]{1,6})?" : undefined} min={field.kind === "integer" ? 1 : undefined} type={field.kind === "integer" ? "number" : field.kind === "datetime-local" ? "datetime-local" : "text"} onChange={event => update(field.key, field.kind==="quantity"?event.target.value.replace(",","."):event.target.value, index)} />}
        {requestQuantity?<p id={`${inputId}-unit`} className="mt-1 text-xs text-muted-foreground">{unit?`Satuan: ${unit}`:current.itemId?"Satuan barang belum diverifikasi.":"Pilih barang untuk melihat satuannya."}</p>:null}
        {prerequisite?<p id={`${inputId}-help`} className="mt-1 text-xs text-muted-foreground">{prerequisite}</p>:field.source&&!remote&&!options?.length?<p className="mt-1 text-xs text-muted-foreground">Belum ada referensi yang tersedia untuk dipilih.</p>:null}
      </>}
    </div>;
  };
  return <WorkspaceDialog title={action.label} pending={pending} onClose={()=>void close()}>
    {alert.alertElement}
    <form className="space-y-4" onSubmit={async event => {
      event.preventDefault(); setError(null);
      try {
        for(const [index,input] of [values,...(action.lines?lines:[])].entries())for(const field of index===0?action.fields:action.lines!){
          if(!field.optional&&field.kind!=="boolean"&&!(input[field.key]??"").trim())throw new Error(field.key==="expectedVersion"?"Pilih dokumen untuk memuat versi terbaru. Jika belum tersedia, tutup formulir dan muat ulang.":`Lengkapi ${field.label.toLocaleLowerCase("id-ID")}${index>0?` pada item ${index}`:""}.`);
        }
        intent.current ??= { operationKey: crypto.randomUUID(), businessEventKey: crypto.randomUUID() };
        const command = uncertain&&attempted.current?attempted.current:buildInventoryCommand(action, values, lines, intent.current);
        const risk=inventoryRiskDescriptions[action.action]??(action.sections.includes("catalog")?"Pengaturan ini digunakan bersama oleh Warehouse dan Purchasing. Periksa pilihan, satuan, dan keterangan sebelum menyimpan.":undefined);
        if(!uncertain&&risk&&!await alert.confirm({title:`${action.label}?`,description:risk,confirmLabel:action.label,cancelLabel:"Periksa kembali"}))return;
        attempted.current=command;
        setPending(true);
        const result=await executeInventoryCommand(command);
        onComplete(result.approvalStartError&&["RECORD_REPLACEMENT","REPLACEMENT_DISPOSITION"].includes(action.action)?"Pengajuan scrap tersimpan. Persetujuan PM belum dimulai. Pilih catatan untuk mencoba lagi atau hubungi admin.":result.approvalStartError?"Permintaan sudah tersimpan. Alur persetujuan belum dimulai. Pilih permintaan untuk mencoba lagi, atau hubungi admin untuk memeriksa pengaturan approver.":`${action.label} berhasil disimpan.`,Boolean(result.approvalStartError));
      } catch (cause) {setUncertain(cause instanceof InventoryRequestError&&cause.resultUncertain);setError(cause instanceof ZodError?"Periksa isian dan jumlah barang. Gunakan maksimal 6 angka desimal.":cause instanceof Error?cause.message:"Transaksi belum tersimpan. Periksa isian dan coba kembali.");requestAnimationFrame(()=>errorBox.current?.focus()); }
      finally { setPending(false); }
    }}>
      {uncertain?<p role="status" className="border border-warning/40 bg-warning/5 p-3 text-sm">Hasil transaksi belum pasti. Isian dikunci agar tidak tercatat dua kali. Periksa hasil transaksi untuk melanjutkan.</p>:null}
      <fieldset disabled={pending||uncertain} className="min-w-0 space-y-4"><div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{action.fields.map(field => renderField(field))}</div>
      {action.lines ? <section aria-label="Rincian barang" className="space-y-3">{lines.map((_, index) => <fieldset key={index} disabled={pending} className="min-w-0 border border-border p-3"><legend className="px-1 text-xs font-medium">Item {index + 1}</legend><div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{action.lines!.map(field => renderField(field, index))}</div>{lines.length > 1 ? <ActionButton sentenceCase className={`${buttonClass} mt-3`} variant="danger" onClick={() => { intent.current = null; setDirty(true); setLines(current => current.filter((_, i) => i !== index)); }}>Hapus item {index + 1}</ActionButton> : null}</fieldset>)}<ActionButton sentenceCase className={buttonClass} disabled={pending || lines.length >= 100} onClick={() => { intent.current = null; setDirty(true); setLines(current => [...current, {}]); }}>Tambah item</ActionButton></section> : null}
      </fieldset>
      {error ? <div ref={errorBox} tabIndex={-1} role="alert" className="border border-destructive/40 bg-destructive/5 p-3 text-sm leading-6 text-foreground focus-visible:outline-2 focus-visible:outline-destructive">{error}</div> : null}
      <footer className="flex justify-end gap-2 border-t border-border pt-3"><ActionButton sentenceCase className={buttonClass} disabled={pending||uncertain} onClick={()=>void close()}>Batal</ActionButton><ActionButton sentenceCase className={buttonClass} type="submit" variant="primary" disabled={pending}>{pending ? "Menyimpan..." : uncertain?"Periksa hasil transaksi":"Simpan"}</ActionButton></footer>
    </form>
  </WorkspaceDialog>;
}
