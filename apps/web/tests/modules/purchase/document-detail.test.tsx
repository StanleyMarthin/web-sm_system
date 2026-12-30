import { afterEach,expect,mock,test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ColDef } from "ag-grid-community";
import type { PurchaseDocumentDetail } from "@smsystem/contracts/purchase";
import { fetchPurchaseDetail,PurchaseRequestError } from "@/shared/api/purchase/purchase";

interface GridInput{rowData:Array<Record<string,unknown>>;columnDefs:ColDef<Record<string,unknown>>[];pagination?:boolean;getRowId:(input:{data:Record<string,unknown>})=>string}
const grids:GridInput[]=[];
mock.module("@/shared/datagrid/sms-ag-grid",()=>({SmsAgGrid:(props:GridInput)=>{grids.push(props);return <div data-grid-boundary="sms-ag-grid"/>;}}));
const {PurchaseDocumentContent,purchaseDetailValue}=await import("@/modules/purchase/components/purchase-document-detail");
const originalFetch=global.fetch;
afterEach(()=>{global.fetch=originalFetch;grids.length=0;});
const page={offset:25,limit:25,total:52,hasMore:true};
const detail:PurchaseDocumentDetail={section:"receiving",id:"gr-canonical",header:{grNumber:"GR-SYN-01",vendor:"Vendor sintetis",status:"POSTED",receivedQty:"999999999999.123456",makerId:"private-identity",documentHash:"private-hash"},lines:{...page,rows:[{id:"gr-line",item:"Barang sintetis",serialNumber:"SYN-01",receivedQty:"2.000001",acceptedQty:"1",rejectedQty:"0.000001",pendingQty:"1",stockCardItemId:"private-card",discrepancyNotes:"Diterima bertahap"}]},history:{...page,rows:[{id:"qc-event",type:"QC",occurredAt:"2026-11-30T03:00:00Z",actor:"Pemeriksa sintetis",acceptedQty:"1.000001",notes:"Pemeriksaan sintetis"}]},asOf:"2026-11-30T04:00:00Z"};
test("Purchase detail renders canonical lines and history with independent server pagers and exact quantities",()=>{
 const html=renderToStaticMarkup(<PurchaseDocumentContent detail={detail} onLinesPage={()=>{}} onHistoryPage={()=>{}}/>);
 expect(grids.length).toBe(2);expect(grids[0]!.rowData).toEqual(detail.lines.rows);expect(grids[1]!.rowData).toEqual(detail.history.rows);
 expect(grids[0]!.getRowId({data:detail.lines.rows[0]!})).toBe("gr-line");
 expect(grids[0]!.columnDefs.every(column=>column.sortable===false&&column.filter===false)).toBe(true);
 expect(grids[0]!.pagination).not.toBe(true);
 expect(grids[0]!.columnDefs.map(column=>column.field)).toContain("discrepancyNotes");
 expect(grids[0]!.columnDefs.some(column=>column.field==="stockCardItemId")).toBe(false);
 expect(html).toContain("999.999.999.999,123456");expect(html).toContain("26–26 dari 52 baris");
 expect(html).toContain('aria-label="Halaman rincian dokumen"');expect(html).toContain('aria-label="Halaman riwayat dokumen"');
 expect(html).not.toContain("private-identity");expect(html).not.toContain("private-hash");
 expect(purchaseDetailValue("acceptedQty","0.000001")).toBe("0,000001");
});
test("Purchase detail empty state distinguishes a missing page from no recorded history",()=>{
 const html=renderToStaticMarkup(<PurchaseDocumentContent detail={{...detail,lines:{...page,rows:[]},history:{rows:[],offset:0,limit:25,total:0,hasMore:false}}} onLinesPage={()=>{}} onHistoryPage={()=>{}}/>);
 expect(grids.length).toBe(0);expect(html).toContain("Halaman ini tidak berisi rincian");expect(html).toContain("Belum ada riwayat dokumen");
});

test("shipment detail labels planned departure and arrival without presenting either as an actual event",()=>{
 const html=renderToStaticMarkup(<PurchaseDocumentContent detail={{...detail,section:"shipments",header:{number:"SYN-ETD",estimatedDeparture:"2026-12-04",estimatedArrival:"2026-12-07"}}} onLinesPage={()=>{}} onHistoryPage={()=>{}}/>);
 expect(html).toContain("Estimasi berangkat");expect(html).toContain("Estimasi tiba");
 expect(purchaseDetailValue("estimatedDeparture","2026-12-04")).toBe(purchaseDetailValue("estimatedArrival","2026-12-04"));
});
test("Purchase detail transport binds document and independent page offsets, preserves exact values and surfaces forbidden errors",async()=>{
 let requested:URL|undefined,options:RequestInit|undefined;
 global.fetch=mock(async(input,init)=>{requested=new URL(String(input));options=init;return Response.json({success:true,data:detail});});
 const query={section:"receiving",id:"gr-canonical",offset:50,historyOffset:25,limit:25} as const;
 expect(await fetchPurchaseDetail(query)).toEqual(detail);expect(requested!.pathname).toBe("/api/purchase/detail");expect(requested!.searchParams.get("offset")).toBe("50");expect(requested!.searchParams.get("historyOffset")).toBe("25");expect(requested!.searchParams.get("id")).toBe("gr-canonical");expect(options!.credentials).toBe("include");expect(options!.cache).toBe("no-store");
 for(const status of [401,403,404,503]){
  global.fetch=mock(async()=>Response.json({success:false,message:"SQL internal secret"},{status}));
  try{await fetchPurchaseDetail(query);throw new Error("Expected failure");}catch(cause){expect(cause).toBeInstanceOf(PurchaseRequestError);expect((cause as PurchaseRequestError).status).toBe(status);expect((cause as Error).message).not.toContain("SQL internal");}
 }
});

test("QC history shows correction reason and readable status while keeping transaction identity hidden",()=>{
 const html=renderToStaticMarkup(<PurchaseDocumentContent detail={{...detail,history:{...page,rows:[{id:"qc-current",inspectionId:"internal-inspection",inspectorId:"internal-inspector",sourceVersion:4,supersedesInspectionId:"internal-prior",type:"QC_CORRECTION",status:"CURRENT",correctionReason:"Pembagian jumlah salah dicatat",acceptedQty:"1.000001",rejectedQty:"0",actor:"Pemeriksa lain"}]}}} onLinesPage={()=>{}} onHistoryPage={()=>{}} onAssignmentSelect={()=>{}}/>);
 const fields=grids[1]!.columnDefs.map(column=>column.field);
 expect(fields).toContain("correctionReason");
 for(const key of ["inspectionId","inspectorId","sourceVersion","supersedesInspectionId"])expect(fields).not.toContain(key);
 expect(purchaseDetailValue("type","QC_CORRECTION")).toBe("Koreksi hasil QC");
 expect(purchaseDetailValue("status","CURRENT")).toBe("Berlaku");
 expect(purchaseDetailValue("status","SUPERSEDED")).toBe("Telah dikoreksi");
 expect(html).not.toContain("internal-inspection");
});


test("receipt detail distinguishes actual arrival from ledger posting and shows its recorded reason",()=>{
 const header={number:"SYN-GR-TIME",occurredAt:"2026-12-04T08:30:00Z",postedAt:"2026-12-05T08:00:00Z",lateEntryReason:"Tiba kemarin, dicatat setelah pengecekan."};
 const html=renderToStaticMarkup(<PurchaseDocumentContent detail={{...detail,header}} onLinesPage={()=>{}} onHistoryPage={()=>{}}/>);
 expect(html).toContain("Waktu kejadian");expect(html).toContain("Waktu pencatatan stok");expect(html).toContain("Alasan pencatatan berbeda waktu");expect(html).toContain(header.lateEntryReason);
 expect(purchaseDetailValue("postedAt",header.postedAt)).not.toBe(purchaseDetailValue("occurredAt",header.occurredAt));
});
