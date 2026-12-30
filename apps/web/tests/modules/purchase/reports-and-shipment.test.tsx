import { afterEach,expect,mock,test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PurchaseReportsContent } from "@/modules/purchase/components/purchase-reports-content";
import { PurchaseReportsShell } from "@/modules/purchase/components/purchase-reports-shell";
import { reportPeriod } from "@/shared/format/report-period";
import { buildPurchaseCommand,purchaseActions } from "@/modules/purchase/command-form";
import { purchaseInitialValues,purchaseReceiptTracking } from "@/modules/purchase/presentation";
import { PurchaseCommandDialog } from "@/modules/purchase/components/purchase-command-dialog";
import { fetchPurchaseReferences } from "@/shared/api/purchase/purchase";
import { purchaseCommandSchema,type PurchaseWorkspace,type PurchaseRow } from "@smsystem/contracts/purchase";
const originalFetch=global.fetch;
afterEach(()=>{global.fetch=originalFetch;mock.restore();});
test("report dates reject impossible and repeated values while retaining leap day and Jakarta cutoff",()=>{
 expect(reportPeriod({from:"2024-02-29",to:"2024-02-29"}).toTimestamp).toBe("2024-02-29T17:00:00.000Z");
 for(const params of [{from:"2026-02-29",to:"2026-03-01"},{from:["2026-11-01"],to:"2026-11-02"},{from:"2026-11-29",to:"2026-11-28"}])expect(()=>reportPeriod(params)).toThrow();
});
test("Purchase report preserves exact amounts and inclusive local dates through authenticated transport",async()=>{
 let url:URL|undefined;
 global.fetch=mock(async(input)=>{url=new URL(String(input));return Response.json({success:true,data:{report:"orders",rows:[{id:"IDR:pcs",amount:"999999999999.123456789012"}],pagination:{offset:0,limit:25,total:1,hasMore:false}}});});
 const element=await PurchaseReportsContent({cookie:"synthetic",params:{report:"orders",from:"2026-11-01",to:"2026-11-29"}});
 expect(element.type).toBe(PurchaseReportsShell);expect(element.props.result.rows[0].amount).toBe("999999999999.123456789012");
 expect(url!.pathname).toBe("/api/purchase/reports");expect(url!.searchParams.get("to")).toBe("2026-11-29T17:00:00.000Z");
});
test("Purchase report fails visibly instead of manufacturing an empty result",async()=>{
 global.fetch=mock(async()=>Response.json({success:false},{status:503}));
 expect(renderToStaticMarkup(await PurchaseReportsContent({cookie:"synthetic",params:{from:"2026-11-01",to:"2026-11-29"}}))).toContain("Laporan belum dapat dimuat");
});
test("shipment tracking derives document version and keeps status distinct from inventory receipt",()=>{
 const action=purchaseActions.find(action=>action.type==="shipment.track")!;
 const references={shipments:[{id:"ship-a",label:"TRACK-A",version:7,status:"IN_TRANSIT"}]} as PurchaseWorkspace["references"];
 const initial=purchaseInitialValues(action,references,{id:"ship-a"} as PurchaseRow);
 expect(initial.shipmentId).toBe("ship-a");expect(initial.expectedVersion).toBe("7");
 const command=buildPurchaseCommand(action,{...initial,status:"ARRIVED",occurredAt:"2026-11-29T12:30",notes:"Barang tiba sesuai informasi ekspedisi"},[],{operationKey:"synthetic-command",businessEventKey:"synthetic-event"});
 expect(command).toMatchObject({type:"shipment.track",shipmentId:"ship-a",expectedVersion:7,status:"ARRIVED"});
 expect("items" in command).toBe(false);
});

test("shipment form retains estimated departure separately from arrival and omits an unknown departure",()=>{
 const action=purchaseActions.find(action=>action.type==="shipment.create")!;
 const keys={operationKey:"synthetic-etd-command",businessEventKey:"synthetic-etd-event"},lines=[{poItemId:"po-line",qty:"1.000001"}];
 const values={carrierName:"Ekspedisi sintetis",trackingNumber:"SYN-ETD",estimatedDeparture:"2026-12-04",estimatedArrival:"2026-12-07"};
 expect(buildPurchaseCommand(action,values,lines,keys)).toMatchObject({estimatedDeparture:"2026-12-04",estimatedArrival:"2026-12-07"});
 expect(JSON.parse(JSON.stringify(buildPurchaseCommand(action,{...values,estimatedDeparture:""},lines,keys)))).not.toHaveProperty("estimatedDeparture");
 const workspace={rows:[],summary:{},asOf:"2026-12-05T00:00:00Z",references:{requests:[],requestItems:[],vendors:[],employees:[],items:[],locations:[],parties:[],orders:[],orderItems:[],approvalResults:[],receiptItems:[],wov:[],wovItems:[],assignments:[],assignmentItems:[],cycleItems:[],responsibilities:[]}} as unknown as PurchaseWorkspace;
 const html=renderToStaticMarkup(<PurchaseCommandDialog action={action} workspace={workspace} onClose={()=>{}} onComplete={()=>{}}/>);
 expect(html).toContain("Estimasi berangkat");expect(html).toContain("Estimasi tiba");
});

test("shipment form permits no tracking and retains a 150-character reference",()=>{
 const action=purchaseActions.find(action=>action.type==="shipment.create")!;
 expect(action.fields.find(field=>field.key==="trackingNumber")?.optional).toBe(true);
 const keys={operationKey:"synthetic-no-tracking-command",businessEventKey:"synthetic-no-tracking-event"},lines=[{poItemId:"po-line",qty:"1"}],values={carrierName:"Ekspedisi sintetis"};
 expect(JSON.parse(JSON.stringify(buildPurchaseCommand(action,values,lines,keys)))).not.toHaveProperty("trackingNumber");
 expect(JSON.parse(JSON.stringify(buildPurchaseCommand(action,{...values,trackingNumber:"  "},lines,keys)))).not.toHaveProperty("trackingNumber");
 expect(buildPurchaseCommand(action,{...values,trackingNumber:"T".repeat(150)},lines,keys)).toMatchObject({trackingNumber:"T".repeat(150)});
 expect(()=>buildPurchaseCommand(action,{...values,trackingNumber:"T".repeat(151)},lines,keys)).toThrow();
});

test("receipt and shipment forms expose the PO item while revisions wait for complete server lines",()=>{
 const workspace={rows:[],summary:{},asOf:"2026-11-29T12:00:00Z",references:{requests:[],requestItems:[],vendors:[],employees:[],items:[],locations:[],parties:[],orders:[{id:"po",label:"PO sintetis",version:1}],orderItems:[],approvalResults:[],receiptItems:[],wov:[],wovItems:[],assignments:[],assignmentItems:[],cycleItems:[],responsibilities:[]}} as unknown as PurchaseWorkspace;
 for(const type of ["receipt.create","shipment.create"]){
  const html=renderToStaticMarkup(<PurchaseCommandDialog action={purchaseActions.find(action=>action.type===type)!} workspace={workspace} onClose={()=>{}} onComplete={()=>{}}/>);
  expect(html).toContain('aria-label="Item PO"');
 }
 const revision=renderToStaticMarkup(<PurchaseCommandDialog action={purchaseActions.find(action=>action.type==="order.revise")!} workspace={workspace} selected={{id:"po"} as PurchaseRow} onClose={()=>{}} onComplete={()=>{}}/>);
 expect(revision).toContain("Memuat seluruh rincian PO");
 expect(revision).toMatch(/disabled=""[^>]*>Simpan<\/button>/u);
 expect(revision).not.toContain('aria-label="Item PO yang dipertahankan"');
});

test("tracked receipt preserves exact per-identity quantities without exposing raw JSON input",()=>{
 const action=purchaseActions.find(action=>action.type==="receipt.create")!;
 const command=buildPurchaseCommand(action,{poId:"po"},[{poItemId:"po-line",qty:"10.123456",locationId:"2",ownerPartyId:"company",conditionCode:"GOOD",physicalItems:JSON.stringify([{itemType:"CONTAINER",quantity:"10.123456",serialNumber:"Serial sintetis"}])}],{operationKey:"synthetic-physical",businessEventKey:"synthetic-physical"});
 expect(command).toMatchObject({type:"receipt.create",items:[{qty:"10.123456",physicalItems:[{quantity:"10.123456",serialNumber:"Serial sintetis"}]}]});
});

test("wrong-SKU receipt identity follows the actual item, without inheriting the PO tracking policy",()=>{
 const references:Pick<PurchaseWorkspace["references"],"items"|"orderItems">={items:[{id:"individual",label:"Actual individual",uom:"pcs",trackingPolicy:"INDIVIDUAL"},{id:"container",label:"Actual container",uom:"liter",trackingPolicy:"CONTAINER"},{id:"bulk",label:"Actual bulk",uom:"pcs",trackingPolicy:"QUANTITY"}],orderItems:[{id:"bulk-po",label:"Bulk PO",poId:"po",itemId:"bulk",trackingPolicy:"QUANTITY",qty:"1",unitPrice:"1",uom:"pcs",allocations:[]},{id:"individual-po",label:"Individual PO",poId:"po",itemId:"individual",trackingPolicy:"INDIVIDUAL",qty:"1",unitPrice:"1",uom:"pcs",allocations:[]}]};
 expect(purchaseReceiptTracking(references,{poItemId:"bulk-po"})).toBe("QUANTITY");
 expect(purchaseReceiptTracking(references,{poItemId:"bulk-po",receivedItemId:"individual"})).toBe("INDIVIDUAL");
 expect(purchaseReceiptTracking(references,{poItemId:"bulk-po",receivedItemId:"container"})).toBe("CONTAINER");
 expect(purchaseReceiptTracking(references,{poItemId:"individual-po",receivedItemId:"bulk"})).toBe("QUANTITY");
 expect(purchaseReceiptTracking(references,{poItemId:"bulk-po",receivedItemId:"unloaded"})).toBeUndefined();
});

test("revision line transport binds exact PO before pagination and fails visibly on forbidden response",async()=>{
 let query:URL|undefined;
 global.fetch=mock(async input=>{query=new URL(String(input));return Response.json({success:true,data:{reference:"orderItems",rows:[],meta:{hasMoreRows:false}}});});
 await fetchPurchaseReferences("orderItems","exact-po");
 expect(query!.searchParams.get("parentId")).toBe("exact-po");expect(query!.searchParams.get("limit")).toBe("100");
 global.fetch=mock(async()=>Response.json({success:false},{status:403}));
 expect(fetchPurchaseReferences("orderItems","exact-po")).rejects.toThrow("Rincian PO belum dapat dimuat");
});

test("vendor assignment keeps optional commercial terms absent and exact agreed amounts when supplied",()=>{
 const action=purchaseActions.find(action=>action.type==="wov.assign")!;
 const keys={operationKey:"synthetic-terms",businessEventKey:"synthetic-terms"};
 const base={wovId:"wov",vendorId:"vendor"},lines=[{wovItemId:"wov-item",qty:"1"}];
 expect(buildPurchaseCommand(action,base,lines,keys)).toMatchObject({type:"wov.assign",wovId:"wov",vendorId:"vendor"});
 expect(buildPurchaseCommand(action,{...base,executionLocation:"OFF_SITE",scopeDescription:"Perbaikan sintetis",agreedAmount:"999999999999999.1234",currencyCode:"IDR"},lines,keys)).toMatchObject({agreedAmount:"999999999999999.1234",executionLocation:"OFF_SITE",scopeDescription:"Perbaikan sintetis",currencyCode:"IDR"});
 expect(()=>buildPurchaseCommand(action,{...base,agreedAmount:"1.12345",currencyCode:"IDR"},lines,keys)).toThrow();
});
test("sourcing keeps zero lead days and exact price while document quotation fields stay canonical",()=>{
 const action=purchaseActions.find(action=>action.type==="sourcing.record")!;
 const command=buildPurchaseCommand(action,{prItemId:"pr-line",vendorId:"vendor",qty:"2.000001",unitPrice:"0.123456",currency:"IDR",availability:"AVAILABLE",leadTimeDays:"0",quotationId:"quote",sourceUrl:"https://example.test/synthetic"},[],{operationKey:"synthetic-offer",businessEventKey:"synthetic-offer"});
 expect(command).toMatchObject({type:"sourcing.record",leadTimeDays:0,unitPrice:"0.123456",qty:"2.000001",quotationId:"quote"});
});
test("sourcing form can record unavailable facts without manufacturing vendor, quantity or money",()=>{
 const action=purchaseActions.find(action=>action.type==="sourcing.record")!;
 const command=buildPurchaseCommand(action,{prItemId:"pr-line",availability:"UNAVAILABLE",notes:"Belum ditemukan pemasok; harga belum diketahui."},[],{operationKey:"synthetic-unknown-source",businessEventKey:"synthetic-unknown-source"});
 expect(command).toMatchObject({type:"sourcing.record",prItemId:"pr-line",availability:"UNAVAILABLE",notes:"Belum ditemukan pemasok; harga belum diketahui."});
 for(const field of ["vendorId","qty","unitPrice","currency"])expect((command as unknown as Record<string,unknown>)[field]).toBeUndefined();
 const workspace={rows:[],summary:{},asOf:"2026-12-03T00:00:00Z",references:{requests:[],requestItems:[],vendors:[],employees:[],items:[],locations:[],parties:[],orders:[],orderItems:[],approvalResults:[],receiptItems:[],wov:[],wovItems:[],assignments:[],assignmentItems:[],cycleItems:[],responsibilities:[]}} as unknown as PurchaseWorkspace;
 const html=renderToStaticMarkup(<PurchaseCommandDialog action={action} workspace={workspace} onClose={()=>{}} onComplete={()=>{}}/>);
 expect(html).toContain("harga belum tersedia");expect(html.replace(/<[^>]+>/gu,"")).toContain("Vendor (opsional)");
});
test("shipment and assignment forms retain actual provenance through existing commands",()=>{
 const keys={operationKey:"synthetic-provenance",businessEventKey:"synthetic-provenance"};
 const shipment=buildPurchaseCommand(purchaseActions.find(action=>action.type==="shipment.create")!,{carrierName:"Ekspedisi sintetis",trackingNumber:"SYN-01",origin:"Jakarta",destination:"Workshop"},[{poItemId:"po-line",qty:"2"}],keys);
 expect(shipment).toMatchObject({origin:"Jakarta",destination:"Workshop",items:[{poItemId:"po-line",qty:"2"}]});
 const assignment=buildPurchaseCommand(purchaseActions.find(action=>action.type==="assignment.set")!,{assignmentSubjectType:"PR",prItemId:"pr-line",employeeId:"employee",role:"HUNTER",assignmentReason:"Perubahan jadwal",completionResult:"Sumber awal sudah diperiksa"},[],keys);
 expect(assignment).toMatchObject({assignmentReason:"Perubahan jadwal",completionResult:"Sumber awal sudah diperiksa"});
});
test("price-check dialog identifies the selected canonical row even when it is outside the reference cap",()=>{
 const workspace={rows:[],summary:{},asOf:"2026-11-30T00:00:00Z",references:{requests:[],requestItems:[],vendors:[],employees:[],items:[],locations:[],parties:[],orders:[],orderItems:[],approvalResults:[],receiptItems:[],wov:[],wovItems:[],assignments:[],assignmentItems:[],cycleItems:[],responsibilities:[]}} as unknown as PurchaseWorkspace;
 const selected={id:"old-price-check",number:"PR-LAMA-01",title:"Kebutuhan cek harga sintetis",intent:"PRICE_CHECK",version:7,subjectId:"canonical-pr",qty:"2"} as PurchaseRow;
 const html=renderToStaticMarkup(<PurchaseCommandDialog action={purchaseActions.find(action=>action.type==="request.complete-price-check")!} workspace={workspace} selected={selected} onClose={()=>{}} onComplete={()=>{}}/>);
 expect(html).toContain("PR-LAMA-01 / Kebutuhan cek harga sintetis");expect(html).not.toContain('id="purchase-expectedVersion');
});

test("QC correction dialog binds the selected inspection and version while showing only result quantities and reason",()=>{
 const workspace={rows:[],summary:{},asOf:"2026-11-29T12:00:00Z",references:{requests:[],requestItems:[],vendors:[],employees:[],items:[],locations:[],parties:[],orders:[],orderItems:[],approvalResults:[],receiptItems:[],wov:[],wovItems:[],assignments:[],assignmentItems:[],cycleItems:[],responsibilities:[]}} as unknown as PurchaseWorkspace;
 const values={inspectionId:"canonical-inspection",expectedVersion:"4",acceptedQty:"1.000001",rejectedQty:"2",inspectionLabel:"Barang sintetis"};
 for(const type of ["receipt.correct-inspection","wov.correct-inspection"] as const){
  const html=renderToStaticMarkup(<PurchaseCommandDialog action={purchaseActions.find(action=>action.type===type)!} workspace={workspace} initialValues={values} onClose={()=>{}} onComplete={()=>{}}/>);
  expect(html).toContain("Koreksi pemeriksaan: Barang sintetis");
  expect(html).toContain('value="1.000001"');
  expect(html).toContain('for="purchase-reason-header"');
  expect(html).not.toContain("canonical-inspection");
  expect(html).not.toContain("purchase-inspectionId-header");
  expect(html).not.toContain("purchase-expectedVersion-header");
 }
});

test("shipment carrier master uses the shared form and retains legacy manual carrier input",()=>{
 const action=purchaseActions.find(action=>action.type==="carrier.save")!;
 expect(action).toBeDefined();
 expect(purchaseCommandSchema.safeParse({operationKey:"synthetic-carrier-command",businessEventKey:"synthetic-carrier-event",type:"carrier.save",code:"SYN",name:"Ekspedisi sintetis",active:true,userId:"forged"}).success).toBe(false);
 const keys={operationKey:"synthetic-carrier-command",businessEventKey:"synthetic-carrier-event"};
 expect(buildPurchaseCommand(action,{code:"SYN",name:"Ekspedisi sintetis",trackingUrl:"https://carrier.example.invalid/track",active:"ACTIVE"},[],keys)).toMatchObject({type:"carrier.save",active:true});
 expect(()=>buildPurchaseCommand(action,{code:"SYN",name:"Ekspedisi sintetis",trackingUrl:"javascript:alert(1)",active:"ACTIVE"},[],keys)).toThrow();
 const shipment=purchaseActions.find(action=>action.type==="shipment.create")!;
 expect(buildPurchaseCommand(shipment,{carrierId:"17",trackingNumber:"SYN-TRACK"},[{poItemId:"po-line",qty:"1"}],keys)).toMatchObject({type:"shipment.create",carrierId:"17"});
 expect(buildPurchaseCommand(shipment,{carrierName:"Legacy carrier",trackingNumber:"SYN-TRACK"},[{poItemId:"po-line",qty:"1"}],keys)).toMatchObject({carrierName:"Legacy carrier"});
 expect(()=>buildPurchaseCommand(shipment,{trackingNumber:"SYN-TRACK"},[{poItemId:"po-line",qty:"1"}],keys)).toThrow();
});


test("receipt occurrence override requires its reason and legacy receipts keep both fields absent",()=>{
 const action=purchaseActions.find(action=>action.type==="receipt.create")!;
 const lines=[{poItemId:"synthetic-po-line",qty:"1.000001",locationId:"1",ownerPartyId:"synthetic-company",conditionCode:"GOOD"}],keys={operationKey:"synthetic-receipt-time",businessEventKey:"synthetic-receipt-time"};
 const legacy=JSON.parse(JSON.stringify(buildPurchaseCommand(action,{poId:"synthetic-po"},lines,keys)));
 expect(legacy).not.toHaveProperty("occurredAt");expect(legacy).not.toHaveProperty("reason");
 const occurredAt="2026-12-04T15:30";
 const command=buildPurchaseCommand(action,{poId:"synthetic-po",occurredAt,reason:"Tiba kemarin, dicatat setelah pengecekan."},lines,keys);
 expect(command).toMatchObject({occurredAt:new Date(occurredAt).toISOString(),reason:"Tiba kemarin, dicatat setelah pengecekan."});
 expect(()=>buildPurchaseCommand(action,{poId:"synthetic-po",occurredAt},lines,keys)).toThrow();
 expect(action.fields.find(field=>field.key==="occurredAt")).toMatchObject({kind:"datetime-local",optional:true});
 const workspace={rows:[],summary:{},asOf:"2026-12-05T00:00:00Z",references:{requests:[],requestItems:[],vendors:[],employees:[],items:[],locations:[],parties:[],orders:[],orderItems:[],approvalResults:[],receiptItems:[],wov:[],wovItems:[],assignments:[],assignmentItems:[],cycleItems:[],responsibilities:[]}} as unknown as PurchaseWorkspace;
 const html=renderToStaticMarkup(<PurchaseCommandDialog action={action} workspace={workspace} onClose={()=>{}} onComplete={()=>{}}/>);
 expect(html).toContain("Waktu barang tiba (jika berbeda dari waktu pencatatan)");expect(html).toContain("Alasan pencatatan berbeda waktu");
});
