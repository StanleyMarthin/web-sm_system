"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import {serverListHref,type ServerListQuery} from "@/shared/ui/server-list-query";
import {purchaseListSortFields,purchaseDetailSections,type PurchaseDetailQuery} from "@smsystem/contracts/purchase";
import type { ColDef } from "ag-grid-community";
import type { PurchaseQueue, PurchaseRow, PurchaseSection, PurchaseWorkspace } from "@smsystem/contracts/purchase";
import { ActionButton, CompactInput, EmptyRow, MetricBar, PageHeader, SectionCard,SearchableSelect } from "@/shared/ui/compact";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";
import { purchaseActions, type PurchaseAction } from "../command-form";
import { purchaseNavigation, purchaseSectionHelp, purchaseSectionLabels } from "../config";
import { purchaseQcCorrectionValues,canCompletePriceCheck,canCompleteHunting,formatPurchaseDate, formatPurchaseDecimal, purchaseStatusLabel } from "../presentation";
import { PurchaseCommandDialog } from "./purchase-command-dialog";
import { PurchaseDocumentDetail } from "./purchase-document-detail";
import { ApprovalPanel } from "@/shared/ui/approval-panel";

const buttonClass="min-h-11 normal-case tracking-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const linkClass="inline-flex min-h-11 items-center gap-2 px-3 py-2 text-sm text-app-accent-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-primary";
const contextualActions=new Set(["receipt.correct-inspection","wov.correct-inspection","request.complete-price-check","request.complete-information","request.cancel-remainder","shipment.track","order.revise","order.release","order.purchase","order.number","request.accept","wov.release","wov.cycle","wov.inspect","wov.dispatch","wov.return"]);
const statusFilters:Record<PurchaseSection,readonly string[]>={overview:["OPEN","HUNTING","ORDERED","ARRIVED","CANCELLED"],requests:["OPEN","HUNTING","ORDERED","PARTIAL","ARRIVED","COMPLETED","CANCELLED"],assignments:["ACTIVE","ENDED"],sourcing:["RECORDED"],orders:["DRAFT","DRAFT_REVISION","RELEASED","PURCHASED","CLOSED"],shipments:["IN_TRANSIT","DELAYED","ARRIVED"],receiving:["POSTED"],handovers:["POSTED"],returns:["POSTED"],wov:["OPEN","SENT","PROSES_VENDOR","DONE_VENDOR","COMPLETED","CANCELLED"],vendors:["ACTIVE","INACTIVE"],reports:[]};

export function PurchaseWorkspaceShell({section,queue="all",workspace,permissions,currentEmployeeId,filters={}}:{section:PurchaseSection;queue?:PurchaseQueue;filters?:ServerListQuery;workspace:PurchaseWorkspace;permissions:string[];currentEmployeeId:string}){
 const router=useRouter();
 const [pending,startTransition]=useTransition();
 const [action,setAction]=useState<PurchaseAction|null>(null);
 const [message,setMessage]=useState<string|null>(null);
 const [search,setSearch]=useState(filters.search??"");
 const [selection,setSelected]=useState<PurchaseRow|null>(null);
 const selected=workspace.rows.find(row=>row.id===selection?.id)??null;
 const [selectedAssignment,setSelectedAssignment]=useState<{id:string;makerId?:string}|null>(null);
 const [selectedInspection,setSelectedInspection]=useState<Record<string,unknown>|null>(null);
 const correctionValues=purchaseQcCorrectionValues(selectedInspection,currentEmployeeId,permissions);
 const correctionAction=correctionValues?purchaseActions.find(action=>action.type===(section==="receiving"?"receipt.correct-inspection":"wov.correct-inspection")):undefined;
 const details=useRef<HTMLElement>(null);
 const group=purchaseNavigation.find(group=>group.sections.includes(section))!;
 const selectedOrder=selected&&section==="orders"?workspace.references.orders.find(order=>order.id===selected.id):null;
 const meta=workspace.meta;
 const availableActions=purchaseActions.filter(action=>(action.section===section||action.type==="request.accept"&&section==="wov")&&permissions.includes(action.permission)&&(action.type!=="request.accept"||workspace.capabilities?.canAcceptRequests===true));
 const mainActions=availableActions.filter(action=>!contextualActions.has(action.type));
 const selectedRequest=selected&&section==="requests"?{subjectType:"PR" as const,subjectId:selected.subjectId??workspace.references.requestItems.find(item=>item.id===selected.id)?.prId??selected.id}:selected&&section==="wov"?{subjectType:"WOV" as const,subjectId:selected.id}:undefined;
 const requestReference=selectedRequest?(selectedRequest.subjectType==="PR"?workspace.references.requests:workspace.references.wov).find(request=>request.id===selectedRequest.subjectId):undefined;
 const rowActions=availableActions.filter(action=>contextualActions.has(action.type)).filter(action=>{
  if(action.type.endsWith(".correct-inspection"))return false;
  if(action.type==="request.complete-price-check")return !!selected&&canCompletePriceCheck(selected,workspace.references);
  if(action.type==="request.complete-information")return !!selected&&canCompleteHunting(selected,workspace.references);
  if(action.type==="request.cancel-remainder")return !!selected?.receivedBy&&!!selected.remainingQuantity&&!/^0+(?:\.0+)?$/u.test(selected.remainingQuantity)&&!['COMPLETED','CANCELLED','REJECTED'].includes(selected.status);
  if(action.type==="request.accept")return !!requestReference?.submittedBy&&!requestReference.receivedBy&&requestReference.approvalDecision==="APPROVED";
  if(!selected)return false;
  if(action.type==="order.release")return ["DRAFT","DRAFT_REVISION"].includes(selected.status)&&!!selectedOrder?.pendingRevisionId;
  if(action.type==="order.purchase")return selected.status==="RELEASED";
  if(action.type==="order.number")return selected.number===selected.id;
  return selected.status!=="CLOSED";
 });
 const open=(action:PurchaseAction)=>{setMessage(null);setAction(action);};
 const rows=workspace.rows;
 const columns=useMemo<ColDef<PurchaseRow>[]>(()=>{
  const base:ColDef<PurchaseRow>[]=[{field:"number",headerName:section==="vendors"?"Kode vendor":"Nomor",minWidth:165,valueFormatter:({value,data})=>value===data?.id?"Belum diberi nomor":value},{field:"title",headerName:section==="vendors"?"Nama vendor":section==="orders"||section==="reports"?"Vendor":"Keterangan",flex:1,minWidth:240}];
  if(section==="requests")base.push({field:"unitName",headerName:"Unit",minWidth:155},{field:"divisionName",headerName:"Divisi",minWidth:130},{field:"requesterName",headerName:"Pemohon",minWidth:160});
  if(section==="assignments"||section==="wov")base.push({field:"processingEmployeeName",headerName:section==="wov"?"Koordinator Purchasing":"Anggota Purchasing",minWidth:170});
  base.push({field:"status",headerName:"Status",minWidth:170,valueFormatter:({value})=>purchaseStatusLabel(String(value)),cellRenderer:({value}: {value:string})=><span className="inline-flex items-center border border-border bg-muted px-2 py-0.5 text-xs text-foreground">{purchaseStatusLabel(value)}</span>});
  if(section!=="vendors")base.push({field:"qty",headerName:"Jumlah",minWidth:115,valueFormatter:({value})=>formatPurchaseDecimal(value),cellClass:"font-mono tabular-nums"});
  if(section==="shipments")base.push({field:"estimatedArrival",headerName:"Estimasi tiba",minWidth:145,valueFormatter:({value})=>formatPurchaseDate(value)});
  if(["sourcing","orders","reports"].includes(section))base.push({field:"amount",headerName:"Nilai",minWidth:175,valueFormatter:({value,data})=>`${data?.currency??""} ${formatPurchaseDecimal(value)}`.trim(),cellClass:"font-mono tabular-nums"});
  base.push({field:"updatedAt",headerName:"Diperbarui",minWidth:145,valueFormatter:({value})=>formatPurchaseDate(value)});
  return base;
 },[section]);
 const pageHref=(offset:number)=>serverListHref(`/purchase?section=${section}&queue=${queue}`,filters,offset);
 const applyQuery=(query:ServerListQuery)=>startTransition(()=>router.push(serverListHref(`/purchase?section=${section}&queue=${queue}`,query)));
 const choose=(row:PurchaseRow|null,focus=false)=>{setSelected(row);setSelectedAssignment(null);setSelectedInspection(null);if(focus)requestAnimationFrame(()=>details.current?.focus());};
 return <div className="min-w-0 space-y-4" aria-busy={pending}>
  <PageHeader eyebrow="Purchase" title={purchaseSectionLabels[section]} actions={<>
   <ActionButton sentenceCase className={buttonClass} disabled={pending} onClick={()=>startTransition(()=>router.refresh())}><RefreshCw aria-hidden="true" className="h-4 w-4"/>{pending?"Memuat...":"Muat ulang"}</ActionButton>
   {mainActions[0]?<ActionButton sentenceCase className={buttonClass} variant="primary" onClick={()=>{if(section==="vendors")setSelected(null);open(mainActions[0]);}}>{mainActions[0].label}</ActionButton>:null}
  </>}/>
  <p className="max-w-3xl text-sm leading-6 text-muted-foreground">{purchaseSectionHelp[section]}</p>
  {group.sections.length>1?<nav aria-label={group.label} className="flex flex-wrap gap-1 border-b border-border">
   {group.sections.map(id=><Link key={id} href={`/purchase?section=${id}`} aria-current={section===id?"page":undefined} className={`inline-flex min-h-11 items-center border-b-2 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary ${section===id?"border-primary font-medium text-app-accent-ink":"border-transparent text-muted-foreground hover:bg-muted hover:text-foreground"}`}>{purchaseSectionLabels[id]}</Link>)}
  </nav>:null}
  {section==="overview"?<>
   <MetricBar items={[{label:"PR terbuka",value:workspace.summary.openRequests},{label:"PO terbuka",value:workspace.summary.openOrders},{label:"Item menunggu QC",value:workspace.summary.pendingReceipts},{label:"Penugasan vendor aktif",value:workspace.summary.activeVendorWork}]}/>
   <SectionCard label="Tindak lanjut"><div className="grid gap-2 sm:grid-cols-2">
    <Link className={`${linkClass} justify-between border border-border`} href="/purchase?section=requests&queue=incoming">Permintaan siap diproses{workspace.summary.incomingRequests!==undefined?<span className="font-mono">{workspace.summary.incomingRequests}</span>:<ArrowRight aria-hidden="true" className="h-4 w-4"/>}</Link>
    <Link className={`${linkClass} justify-between border border-border`} href="/purchase?section=requests&queue=mine">Penugasan saya{workspace.summary.myAssignments!==undefined?<span className="font-mono">{workspace.summary.myAssignments}</span>:<ArrowRight aria-hidden="true" className="h-4 w-4"/>}</Link>
    <Link className={linkClass} href="/purchase?section=orders">Pantau PO<ArrowRight aria-hidden="true" className="h-4 w-4"/></Link>
    <Link className={linkClass} href="/purchase?section=receiving">Periksa penerimaan barang<ArrowRight aria-hidden="true" className="h-4 w-4"/></Link>
   </div></SectionCard>
  </>:null}
  {message?<div role="status" className="border border-success/30 bg-success/5 p-3 text-sm text-foreground">{message}</div>:null}
  {section==="requests"?<nav aria-label="Filter permintaan" className="flex flex-wrap gap-2">{([ ["incoming","Siap diproses",workspace.summary.incomingRequests],["mine","Penugasan saya",workspace.summary.myAssignments],["all","Semua PR",undefined] ] as const).map(([id,label,count])=><Link key={id} href={`/purchase?section=requests&queue=${id}`} aria-current={queue===id?"page":undefined} className={`inline-flex min-h-11 items-center gap-2 border px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary ${queue===id?"border-primary/50 bg-primary/10 font-medium text-app-accent-ink":"border-border text-foreground hover:bg-muted"}`}>{label}{count!==undefined?<span className="font-mono text-xs">{count}</span>:null}</Link>)}</nav>:null}
  {section==="assignments"||section==="wov"?<nav aria-label="Filter penugasan" className="flex flex-wrap gap-2">{([["all","Semua penugasan"],["mine","Penugasan saya"]] as const).map(([id,label])=><Link key={id} href={`/purchase?section=${section}&queue=${id}`} aria-current={queue===id?"page":undefined} className={`inline-flex min-h-11 items-center gap-2 border px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary ${queue===id?"border-primary/50 bg-primary/10 font-medium text-app-accent-ink":"border-border text-foreground hover:bg-muted"}`}>{label}</Link>)}</nav>:null}
  <div className="flex flex-wrap items-end gap-3">
   <form className="flex min-w-0 flex-1 basis-64 items-end gap-2" onSubmit={event=>{event.preventDefault();applyQuery({...filters,search});}}><label className="min-w-0 flex-1"><span className="mb-1 block text-xs font-medium text-foreground">Cari seluruh data</span><CompactInput className="min-h-11 sm:min-h-9" type="search" value={search} onChange={event=>setSearch(event.target.value)} placeholder={section==="vendors"?"Nama atau kode vendor":"Nomor, keterangan, atau status"}/></label><ActionButton sentenceCase className={buttonClass} type="submit" disabled={pending}>Cari</ActionButton></form>
   {mainActions.slice(1).map(action=><ActionButton sentenceCase key={action.type} className={buttonClass} onClick={()=>open(action)}>{action.label}</ActionButton>)}
  </div>
  <div className="flex flex-wrap items-end gap-3"><label className="min-w-0 basis-60"><span className="mb-1 block text-xs font-medium">Status</span><SearchableSelect ariaLabel="Filter status Purchase" value={filters.status??""} options={[{value:"",label:"Semua status"},...statusFilters[section].map(value=>({value,label:purchaseStatusLabel(value)}))]} disabled={pending} onChange={status=>applyQuery({...filters,status:status||undefined})}/></label>{filters.search||filters.status?<ActionButton sentenceCase className={buttonClass} disabled={pending} onClick={()=>{setSearch("");applyQuery({sortBy:filters.sortBy,sortDirection:filters.sortDirection});}}>Hapus filter</ActionButton>:null}</div>
  {rows.length?<div className="min-w-0" role="region" aria-label={`Daftar ${purchaseSectionLabels[section]}`}><SmsAgGrid<PurchaseRow> rowData={rows} defaultColDef={{comparator:()=>0}} suppressMultiSort columnDefs={columns.map(column=>({...column,sortable:purchaseListSortFields[section].includes(String(column.field)),filter:false,sort:column.field===filters.sortBy?filters.sortDirection??"asc":undefined}))} onSortChanged={event=>{if(event.source!=="uiColumnSorted")return;const sort=event.api.getColumnState().find(column=>column.sort);applyQuery({...filters,sortBy:sort?.colId,sortDirection:sort?.sort??undefined});}} getRowId={params=>params.data.id} rowHeight={46} heightClassName="h-[28rem]" onRowClicked={event=>choose(event.data??null)} onCellKeyDown={event=>{if((event.event as KeyboardEvent)?.key==="Enter")choose(event.data??null,true);}}/></div>:<EmptyRow message={search?"Tidak ada hasil yang cocok. Coba kata pencarian lain.":section==="requests"&&queue==="incoming"?"Belum ada PR yang siap diproses. Pengajuan yang selesai disetujui akan muncul di sini.":"Belum ada transaksi pada bagian ini."}/>}
  {rows.length&&!selected?<p className="text-xs text-muted-foreground">Pilih baris untuk melihat detail dan tindakan. Dengan keyboard, tekan Enter pada baris.</p>:null}
  {selected?<section ref={details} tabIndex={-1} aria-label="Detail dokumen terpilih" className="space-y-3 border border-border bg-card p-4 focus-visible:outline-2 focus-visible:outline-primary">
   <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-semibold">{selected.number===selected.id?selected.title:selected.number}</h2><p className="mt-1 text-sm text-muted-foreground">{selected.title} · {purchaseStatusLabel(selected.status)}</p></div><ActionButton sentenceCase className={buttonClass} onClick={()=>choose(null)}>Tutup detail</ActionButton></div>
   {section==="requests"?<MetricBar items={[{label:"Jumlah awal",value:formatPurchaseDecimal(selected.originalQuantity)},{label:"Dibatalkan",value:formatPurchaseDecimal(selected.cancelledQuantity)},{label:"Diterima",value:formatPurchaseDecimal(selected.receivedQuantity)},{label:"Sisa kebutuhan",value:formatPurchaseDecimal(selected.remainingQuantity)}]}/>:null}
   <div className="flex flex-wrap gap-2">{rowActions.map(action=><ActionButton sentenceCase key={action.type} className={buttonClass} variant="primary" onClick={()=>open(action)}>{action.label}</ActionButton>)}
    {section==="vendors"&&mainActions[0]?<ActionButton sentenceCase className={buttonClass} onClick={()=>open(mainActions[0])}>Ubah vendor</ActionButton>:null}
    {selectedRequest?<Link className={linkClass} href={`/${selectedRequest.subjectType==="PR"?"pr":"vendor"}/${encodeURIComponent(selectedRequest.subjectId)}`}>Buka detail {selectedRequest.subjectType}<ArrowRight aria-hidden="true" className="h-4 w-4"/></Link>:null}
   </div>
   {purchaseDetailSections.includes(section as PurchaseDetailQuery["section"])?<PurchaseDocumentDetail key={`${section}:${selected.id}:${workspace.asOf}`} section={section as PurchaseDetailQuery["section"]} id={selected.id} onAssignmentSelect={section==="wov"||section==="receiving"?row=>{setSelectedInspection(row);if(section==="wov"&&typeof row.assignmentId==="string")setSelectedAssignment({id:row.assignmentId,makerId:typeof row.makerId==="string"?row.makerId:undefined});}:undefined}/>:null}
   {correctionAction&&correctionValues?<div className="flex flex-wrap items-center gap-2"><p className="text-sm text-muted-foreground">Pemeriksaan dipilih: {correctionValues.inspectionLabel}</p><ActionButton sentenceCase className={buttonClass} onClick={()=>open(correctionAction)}>{correctionAction.label}</ActionButton></div>:null}
   {section==="receiving"&&permissions.includes("QC_VALIDATE")&&permissions.includes("QC_SUBMIT")?<p className="text-xs text-muted-foreground">Untuk mengoreksi hasil, pilih pemeriksaan yang masih berlaku pada riwayat. Pemeriksa lain harus mencatat koreksinya.</p>:null}
   {selectedOrder?.pendingRevisionId?<ApprovalPanel key={selectedOrder.pendingRevisionId} reference={{subjectType:"PO_REVISION",subjectId:selectedOrder.pendingRevisionId}} canStart={selectedOrder.makerId===currentEmployeeId}/>:null}
   {section==="wov"?<p className="text-xs text-muted-foreground">Pilih penugasan vendor pada riwayat untuk memeriksa persetujuan komersialnya.</p>:null}
   {selectedAssignment?<ApprovalPanel key={selectedAssignment.id} reference={{subjectType:"WOV_ASSIGNMENT",subjectId:selectedAssignment.id}} canStart={selectedAssignment.makerId===currentEmployeeId}/>:null}
  </section>:null}
  {meta?<nav aria-label="Halaman data Purchase" className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><p>{meta.total===undefined?`Halaman ${Math.floor(meta.offset/meta.limit)+1} · ${workspace.rows.length} baris dimuat`:workspace.rows.length?`${meta.offset+1}–${meta.offset+workspace.rows.length} dari ${meta.total} baris`:meta.total?`0 dari ${meta.total} baris`:"0 baris"}</p><div className="flex gap-2">{meta.offset>0?<Link className={linkClass} href={pageHref(Math.max(0,meta.offset-meta.limit))}>Sebelumnya</Link>:null}{meta.hasMoreRows?<Link className={linkClass} href={pageHref(meta.offset+meta.limit)}>Berikutnya</Link>:null}</div></nav>:null}
  <p className="text-xs text-muted-foreground">Diperbarui {formatPurchaseDate(workspace.asOf)}</p>
  {action?<PurchaseCommandDialog key={action.type} action={action} workspace={workspace} selected={selected} initialRequest={selectedRequest} initialValues={action.type.endsWith(".correct-inspection")?correctionValues??undefined:undefined} onClose={()=>setAction(null)} onComplete={message=>{setMessage(message);setAction(null);setSelectedInspection(null);startTransition(()=>router.refresh());}}/>:null}
 </div>;
}
