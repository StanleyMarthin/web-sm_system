import {expect,test} from "bun:test";
import {inventoryCommandSchema} from "@smsystem/contracts/inventory";
import {buildInventoryCommand,inventoryActions} from "../modules/warehouse/inventory-command-form";
const keys={operationKey:"synthetic-incident-date",businessEventKey:"synthetic-incident-date"};
const fields={balanceId:"1",incidentType:"DAMAGE",quantity:"1",notes:"Synthetic incident chronology"};
test("incident form preserves optional occurrence time independently from report creation",()=>{
 const action=inventoryActions.find(a=>a.action==="INCIDENT")!;
 const command=buildInventoryCommand(action,{...fields,occurredAt:"2026-12-01T09:45"},[],keys);
 expect(command).toMatchObject({occurredAt:new Date("2026-12-01T09:45").toISOString()});
});
test("legacy incident command stays valid without occurrence and rejects malformed dates",()=>{
 const input={...keys,action:"INCIDENT",...fields};expect(inventoryCommandSchema.safeParse(input).success).toBe(true);
 expect(inventoryCommandSchema.safeParse({...input,occurredAt:"not-a-date"}).success).toBe(false);
 expect(inventoryCommandSchema.safeParse({...input,occurredAt:"2026-12-01T02:45:00.000Z"}).success).toBe(true);
});
