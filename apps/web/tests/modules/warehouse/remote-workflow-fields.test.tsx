import { expect,test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { InventoryWorkspace } from "@smsystem/contracts/inventory";
import { InventoryCommandDialog } from "@/modules/warehouse/components/inventory-command-dialog";
import { inventoryActions } from "@/modules/warehouse/inventory-command-form";

test("request keeps remote Master Panel and Countdown available when the initial capped list has no matching rows",()=>{
 const workspace:InventoryWorkspace={rows:[],summary:{},asOf:"2026-11-30T00:00:00Z",references:{items:[],units:[],positions:[],requestItems:[],loans:[],parties:[],locations:[],reservations:[],movements:[],counts:[],physicalItems:[],masterPanels:[],countdownJobs:[]},referenceMeta:{masterPanels:{limit:2000,returned:2000,truncated:true},countdownJobs:{limit:2000,returned:2000,truncated:true}}};
 const html=renderToStaticMarkup(<InventoryCommandDialog action={inventoryActions.find(action=>action.action==="REQUEST")!} workspace={workspace} onClose={()=>{}} onComplete={()=>{}}/>);
 expect(html).toContain('aria-describedby="inventory-quantity-0-unit"');
 expect(html).toContain("Pilih barang untuk melihat satuannya.");
 expect(html).toContain('aria-label="Master Panel"');
 expect(html).toContain('aria-label="Pekerjaan Countdown"');
 expect(html).toContain("Pilih unit terlebih dahulu");
 expect(html).toMatch(/<button(?=[^>]*aria-label="Master Panel")(?=[^>]*disabled="")[^>]*>/u);
});
