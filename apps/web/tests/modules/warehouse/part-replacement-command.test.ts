import {expect,test} from "bun:test";
import {inventoryCommandSchema,type InventoryWorkspace} from "@smsystem/contracts/inventory";
import {buildInventoryCommand,inventoryActions,inventorySelectionValues} from "@/modules/warehouse/inventory-command-form";
const keys={operationKey:"synthetic-replacement-request",businessEventKey:"synthetic-replacement-event"};
test("replacement form keeps exact quantities and stable identities, and rejects a payload actor",()=>{
 const action=inventoryActions.find(action=>action.action==="RECORD_REPLACEMENT")!;
 const values={oldReceiptItemId:"old-receipt",newInstallationItemId:"new-installation",masterPanelId:"41",oldQuantity:"1.000001",newQuantity:"2.999999",disposition:"STORE",reason:"Bukti penggantian",carId:"context-only-unit"};
 const command=buildInventoryCommand(action,values,[],keys);
 expect(command).toEqual({...keys,action:"RECORD_REPLACEMENT",oldReceiptItemId:"old-receipt",newInstallationItemId:"new-installation",masterPanelId:41,oldQuantity:"1.000001",newQuantity:"2.999999",disposition:"STORE",reason:"Bukti penggantian"});
 expect(()=>inventoryCommandSchema.parse({...command,userId:"forged-actor"})).toThrow();
 expect(()=>buildInventoryCommand(action,{...values,oldQuantity:"0"},[],keys)).toThrow();
 expect(buildInventoryCommand(action,values,[],keys)).toEqual(command);
});
test("replacement selection follows actual installation unit/panel and clears stale old receipt",()=>{
 const references={replacementInstallations:[{id:"installation",label:"Pemasangan tercatat",carId:"unit",masterPanelId:41}],replacements:[{id:"replacement",label:"Penggantian",version:3,status:"REJECTED"}]} as InventoryWorkspace["references"];
 expect(inventorySelectionValues("RECORD_REPLACEMENT",references,"newInstallationItemId","installation")).toEqual({newInstallationItemId:"installation",carId:"unit",masterPanelId:"41",oldReceiptItemId:""});
 expect(inventorySelectionValues("REPLACEMENT_DISPOSITION",references,"replacementId","replacement")).toEqual({replacementId:"replacement",expectedVersion:"3"});
 const action=inventoryActions.find(action=>action.action==="REPLACEMENT_DISPOSITION")!;
 expect(buildInventoryCommand(action,{replacementId:"replacement",expectedVersion:"3",disposition:"SCRAP",reason:"Menunggu persetujuan PM"},[],keys)).toMatchObject({replacementId:"replacement",expectedVersion:3,disposition:"SCRAP"});
});
