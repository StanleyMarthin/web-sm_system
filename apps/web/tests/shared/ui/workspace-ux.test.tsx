import {expect,test} from "bun:test";
import {renderToStaticMarkup} from "react-dom/server";
import {AppRouterContext,type AppRouterInstance} from "next/dist/shared/lib/app-router-context.shared-runtime";
import type {PurchaseWorkspace} from "@smsystem/contracts/purchase";
import type {InventoryWorkspace} from "@smsystem/contracts/inventory";
import {PurchaseWorkspaceShell} from "@/modules/purchase/components/purchase-workspace-shell";
import {PurchaseCommandDialog} from "@/modules/purchase/components/purchase-command-dialog";
import {purchaseActions} from "@/modules/purchase/command-form";
import {InventoryWorkspaceShell} from "@/modules/warehouse/components/inventory-workspace-shell";
import {InventoryCommandDialog} from "@/modules/warehouse/components/inventory-command-dialog";
import {inventoryActions} from "@/modules/warehouse/inventory-command-form";
import {isCompactWorkspaceRoute} from "@/components/min-screen-blocker";
import {SearchableSelect} from "@/shared/ui/compact";
const router:AppRouterInstance={back(){},forward(){},refresh(){},push(){},replace(){},prefetch(){},bfcacheId:"synthetic"};
const render=(node:React.ReactNode)=>renderToStaticMarkup(<AppRouterContext.Provider value={router}>{node}</AppRouterContext.Provider>);
const references:PurchaseWorkspace["references"]={requests:[],requestItems:[],vendors:[{id:"vendor-internal",label:"Vendor sintetis"}],employees:[],items:[],locations:[],parties:[],orders:[{id:"po-internal",label:"PO-SYN-01",version:3,makerId:"maker",pendingRevisionId:"revision-internal",activeRevisionId:null}],orderItems:[],approvalResults:[{id:"approval-internal",label:"Approval",subjectType:"PO_REVISION",subjectId:"revision-internal",version:3}],receiptItems:[],wov:[],wovItems:[],assignments:[],assignmentItems:[],cycleItems:[],responsibilities:[]};
const purchase:PurchaseWorkspace={rows:[],references,summary:{openRequests:0,openOrders:0,pendingReceipts:0,activeVendorWork:0},asOf:"2026-11-28T03:00:00Z"};
const inventory:InventoryWorkspace={rows:[],references:{items:[],positions:[{id:"balance-internal",label:"Bahan sintetis / Rak A",itemId:"item-internal",quantity:"10",availableQuantity:"10",version:"7"}],requestItems:[],loans:[],units:[],parties:[],locations:[],reservations:[],movements:[],counts:[],physicalItems:[]},summary:{},asOf:purchase.asOf};
test("Purchase shows only navigation for the current workflow and one clear creation action",()=>{
 const html=render(<PurchaseWorkspaceShell section="orders" workspace={purchase} permissions={["PURCHASE_ORDER"]} currentEmployeeId="maker"/>);
 expect(html).toContain('aria-label="Pengadaan"');expect(html).toContain("Buat PO");expect(html).not.toContain("Rilis PO disetujui");expect(html).not.toContain("Assignment &amp; Responsibility");expect(html).not.toContain("Mata uang</");
});
test("PO release obtains technical version and approval identity without editable fields",()=>{
 const action=purchaseActions.find(action=>action.type==="order.release")!;
 const html=render(<PurchaseCommandDialog action={action} workspace={purchase} onClose={()=>{}} onComplete={()=>{}}/>);
 expect(html).toContain('role="combobox"');expect(html).not.toContain('id="purchase-expectedVersion');expect(html).not.toContain('id="purchase-approvalResultId');expect(html).not.toContain("approval-internal");
});
test("Warehouse requester view does not expose console navigation or stock actions",()=>{
 const html=render(<InventoryWorkspaceShell section="requests" own workspace={inventory} permissions={["WAREHOUSE_REQUEST"]}/>);
 expect(html).toContain("Permintaan saya");expect(html).toContain("Buat permintaan");expect(html).not.toContain("Kontrol persediaan");expect(html).not.toContain("Serahkan barang");
});
test("Stock count reads the selected balance version without asking users to type it",()=>{
 const action=inventoryActions.find(action=>action.action==="COUNT")!;
 const html=render(<InventoryCommandDialog action={action} workspace={inventory} selected={{id:"balance-internal"}} onClose={()=>{}} onComplete={()=>{}}/>);
 expect(html).toContain("Bahan sintetis / Rak A");expect(html).not.toContain('id="inventory-expectedVersion');expect(html).toContain('id="inventory-quantity-header"');
});
test("Searchable choices have a labelled combobox and explicit listbox relationship",()=>{
 const html=renderToStaticMarkup(<SearchableSelect id="vendor-choice" ariaLabel="Vendor" value="" options={[{value:"canonical",label:"Vendor sintetis"}]} onChange={()=>{}}/>);
 expect(html).toContain('role="combobox"');expect(html).toContain('aria-label="Vendor"');expect(html).toContain('aria-controls="vendor-choice-options"');expect(html).toContain('aria-expanded="false"');
});

test("Compact routes remain accessible while unrelated desktop-only modules retain their existing guard",()=>{
 expect(isCompactWorkspaceRoute("/login")).toBe(true);
 for(const root of ["/purchase","/warehouse","/pr","/vendor","/wo","/requests"]){
  for(const path of [root,`${root}/`,`${root}/detail`,`${root}/detail/items`])expect(isCompactWorkspaceRoute(path)).toBe(true);
  for(const path of [`${root}s`,`${root}-other`])expect(isCompactWorkspaceRoute(path)).toBe(false);
 }
 expect(isCompactWorkspaceRoute("/profile")).toBe(true);
 for(const path of ["/","/units","/planning","/dashboard/users","/products","/vendors","/login/other"])expect(isCompactWorkspaceRoute(path)).toBe(false);
});
