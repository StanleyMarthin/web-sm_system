import {expect,test} from "bun:test";
import {buildInventoryCommand,inventoryActions} from "../../../modules/warehouse/inventory-command-form";

test("party registration binds the selected canonical subject without posting editable master names or contact data",()=>{
 const action=inventoryActions.find(row=>row.action==="REGISTER_PARTY")!;
 expect(action.permissions).toEqual(["WAREHOUSE_STOCK_CARD_MANAGE"]);
 expect(buildInventoryCommand(action,{partySubject:"EMPLOYEE:SM-CANONICAL-EMPLOYEE"},[],{operationKey:"synthetic-party",businessEventKey:"synthetic-party"})).toEqual({action:"REGISTER_PARTY",partyType:"EMPLOYEE",referenceId:"SM-CANONICAL-EMPLOYEE",operationKey:"synthetic-party",businessEventKey:"synthetic-party"});
 expect(()=>buildInventoryCommand(action,{partySubject:"UNKNOWN:forged"},[],{operationKey:"synthetic-party",businessEventKey:"synthetic-party"})).toThrow();
});
