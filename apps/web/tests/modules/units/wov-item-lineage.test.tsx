import { afterEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ColDef } from "ag-grid-community";
import type { VendorDetailItem, VendorRecord } from "@smsystem/contracts/vendor";
import { createVendor, fetchVendorContextReferences, fetchVendorDetail } from "@/shared/api/vendor/vendor";
import { createVendorRequestSchema } from "@smsystem/contracts/vendor";

const grids: Array<{rowData: Array<Record<string, unknown>>; columnDefs: ColDef[]; getRowId: (input:{data:Record<string,unknown>})=>string}> = [];
mock.module("@/shared/datagrid/sms-ag-grid",()=>({SmsAgGrid:(props:typeof grids[number])=>{grids.push(props);return <div data-grid-boundary="sms-ag-grid">{props.rowData.map(row=><span key={String(row.detailId??row.wovId)}>{String(row.itemName)} · {String(row.panelName??"")} · {String(row.countdownJobName??"")}</span>)}</div>;}}));
const { VendorDetailShell } = await import("@/modules/vendor/components/vendor-detail-shell");
const { VendorListShell, buildVendorCreateItems } = await import("@/modules/vendor/components/vendor-list-shell");
const router: AppRouterInstance = {back(){},forward(){},refresh(){},push(){},replace(){},prefetch(){},bfcacheId:"synthetic"};
const originalFetch = global.fetch;
afterEach(()=>{grids.length=0;global.fetch=originalFetch;});
const ticket: VendorRecord = {
 wovId:"wov-canonical",wovNumber:"WOV-SYN-047",documentVersion:2,carId:"unit-canonical",unitName:"Unit sintetis",customerName:"Pelanggan sintetis",coreId:null,prId:null,divisionName:"Workshop",requestedBy:"SYN-MAKER",requestedByName:"Pembuat sintetis",accTracking:"PENDING_ADV",status:"OPEN",vendorId:null,vendorName:"Belum dipilih",picVendor:null,itemName:"Ringkasan lama",quantity:1,uom:"pcs",goodsConditionOut:"Kondisi ringkasan",goodsConditionIn:null,dateOut:null,targetDateReturn:null,dateIn:null,qcStatus:null,estimatedCost:null,actualCost:null,remarks:null,createdAt:"2026-12-05 01:00:00",updatedAt:null,agingDays:0,riskScore:0,isCritical:false,
};
const items = [
 {detailId:"line-a",masterItemId:null,itemName:"Pekerjaan pertama",quantity:1.000001,uom:"pcs",masterPanelId:11,countdownId:"countdown-a",panelName:"Panel depan",countdownJobName:"Perbaikan depan",goodsConditionOut:"Retak depan",estimatedCost:"100.000001"},
 {detailId:"line-b",masterItemId:null,itemName:"Pekerjaan kedua",quantity:2.000001,uom:"pcs",masterPanelId:12,countdownId:"countdown-b",panelName:"Panel belakang",countdownJobName:"Perbaikan belakang",goodsConditionOut:"Retak belakang",estimatedCost:"200.000002"},
];
function render(itemsInput?: VendorDetailItem[]) {
 return renderToStaticMarkup(<AppRouterContext.Provider value={router}><VendorDetailShell {...{ticket,items:itemsInput,currentEmployeeId:"SYN-MAKER",canSubmit:false,canCancel:false,canPurchase:false}}/></AppRouterContext.Provider>);
}
test("WOV detail gives existing AG Grid every canonical line and its own parent context",()=>{
 const html=render(items);
 expect(grids.length).toBe(1);
 expect(grids[0]!.rowData.length).toBe(2);
 expect(grids[0]!.rowData.map(row=>row.itemName)).toEqual(["Pekerjaan pertama","Pekerjaan kedua"]);
 expect(grids[0]!.rowData.map(row=>row.quantity)).toEqual([1.000001,2.000001]);
 expect(grids[0]!.rowData.map(row=>row.goodsConditionOut)).toEqual(["Retak depan","Retak belakang"]);
 expect(grids[0]!.rowData.map(row=>row.estimatedCost)).toEqual(["100.000001","200.000002"]);
 expect(grids[0]!.getRowId({data:grids[0]!.rowData[0]!})).toBe("line-a");
 expect(grids[0]!.getRowId({data:grids[0]!.rowData[1]!})).toBe("line-b");
 expect(grids[0]!.columnDefs.map(column=>column.field)).toContain("panelName");
 expect(grids[0]!.columnDefs.map(column=>column.field)).toContain("countdownJobName");
 expect(grids[0]!.columnDefs.map(column=>column.field)).toContain("estimatedCost");
 const costFormat=grids[0]!.columnDefs.find(column=>column.field==="estimatedCost")!.valueFormatter;
 expect(typeof costFormat==="function"?costFormat({value:"999999999999.123456"} as never):null).toBe("999.999.999.999,123456");
 expect(html).toContain("Panel depan");expect(html).toContain("Perbaikan belakang");
 expect(html).not.toContain("Batalkan WOV");expect(html).not.toContain("Kelola di Purchase");
});
test("WOV legacy header condition is retained as a document note without assigning it to every canonical item",()=>{
 const legacyItems=items.map(item=>({...item,goodsConditionOut:null,estimatedCost:null}));
 const html=render(legacyItems);
 expect(grids[0]!.rowData.map(row=>row.goodsConditionOut)).toEqual([null,null]);
 expect(html).toContain("Catatan kondisi pada pengajuan: Kondisi ringkasan");
});
test("WOV detail retains one legacy header fallback when no canonical items exist",()=>{
 for(const input of [undefined,[]]){
  render(input);const grid=grids.at(-1)!;
  expect(grid.rowData.length).toBe(1);expect(grid.rowData[0]!.itemName).toBe(ticket.itemName);
  expect(grid.getRowId({data:grid.rowData[0]!})).toBe(ticket.wovId);
 }
});
test("WOV detail transport keeps canonical contexts and does not turn forbidden into an empty document",async()=>{
 global.fetch=mock(async()=>Response.json({success:true,message:"ok",data:{ticket,items}}));
 const result=await fetchVendorDetail("",ticket.wovId);
 expect(result.status).toBe(200);expect(result.payload?.data.items).toEqual(items);
 for(const status of [401,403,503]){
  global.fetch=mock(async()=>Response.json({success:false,message:"Unavailable"},{status}));
  const failed=await fetchVendorDetail("",ticket.wovId);expect(failed.status).toBe(status);expect(failed.payload).toBe(null);
 }
});

test("WOV recommendation sends distinct item contexts while blank optional parents preserve the legacy payload",async()=>{
 const draft=(itemName:string,masterPanelId:string,countdownId:string)=>({itemName,masterPanelId,countdownId,quantity:"1.000001",uom:"pcs",goodsConditionOut:"",estimatedCost:""});
 const lines=buildVendorCreateItems([draft("Pekerjaan pertama","11","countdown-a"),draft("Pekerjaan kedua","12","countdown-b")]);
 expect(lines.map(row=>[row.masterPanelId,row.countdownId])).toEqual([[11,"countdown-a"],[12,"countdown-b"]]);
 const input={carId:"unit-canonical",items:lines};
 expect(createVendorRequestSchema.safeParse(input).success).toBe(true);
 let sent:Record<string,unknown>|undefined;
 global.fetch=mock(async(_url,init)=>{sent=JSON.parse(String(init?.body));return Response.json({success:true,message:"ok",data:{wovId:ticket.wovId,accTracking:"PENDING_ADV",status:"OPEN"}});});
 expect((await createVendor(createVendorRequestSchema.parse(input))).success).toBe(true);
 expect(sent!.items).toEqual(lines);
 const legacy=buildVendorCreateItems([draft("Pekerjaan tanpa parent","","")])[0]!;
 expect(Object.hasOwn(legacy,"masterPanelId")).toBe(false);expect(Object.hasOwn(legacy,"countdownId")).toBe(false);
});

test("WOV context references reuse the scoped existing endpoint and preserve forbidden and unavailable states",async()=>{
 const data={panels:[{value:"11",label:"Panel depan"}],countdowns:[{value:"countdown-a",label:"Perbaikan depan",masterPanelId:11}]};
 let requested:URL|undefined,options:RequestInit|undefined;
 global.fetch=mock(async(url,init)=>{requested=new URL(String(url));options=init;return Response.json({success:true,message:"ok",data});});
 expect((await fetchVendorContextReferences("unit/canonical")).payload).toEqual(data);
 expect(requested!.pathname).toBe("/sm/wov/references");expect(requested!.searchParams.get("carId")).toBe("unit/canonical");expect(options!.credentials).toBe("include");expect(options!.cache).toBe("no-store");
 for(const status of [401,403,503]){
  global.fetch=mock(async()=>Response.json({success:false,message:"Denied"},{status}));
  const result=await fetchVendorContextReferences("unit-canonical");expect(result.status).toBe(status);expect(result.payload).toBe(null);
 }
 global.fetch=mock(async()=>Response.json({success:true,data:{panels:"invalid",countdowns:[]}}));
 expect((await fetchVendorContextReferences("unit-canonical")).status).toBe(503);
});

test("WOV existing recommendation form includes per-item parent controls without enabling unauthorized creation",()=>{
 const html=renderToStaticMarkup(<AppRouterContext.Provider value={router}><VendorListShell rows={[]} meta={{page:1,limit:25,total:0,totalPages:0,hasNext:false,hasPrev:false}} state={{page:1,limit:25,search:"",sortBy:"createdAt",sortDirection:"desc",view:null,filters:[],viewMode:"active"}} references={{units:[],divisions:[],statuses:[],approvalStages:[],vendors:[]}} summary={{pendingApproval:0,activeVendorCount:0,overdueCount:0,reworkCount:0}} canCreate={false}/></AppRouterContext.Provider>);
 expect(html).toContain('aria-label="Panel / part item 1 (opsional)"');expect(html).toContain('aria-label="Countdown item 1 (opsional)"');
 expect(html).toContain("Simpan rekomendasi WOV");expect(html).toContain("disabled");
});
