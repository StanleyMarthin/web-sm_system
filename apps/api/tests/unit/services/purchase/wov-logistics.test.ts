import {expect,test} from "bun:test";
import {purchaseCommandSchema} from "@smsystem/contracts/purchase";
import {wovCommercialTerms} from "@/services/purchase/wov-document";

const keys={operationKey:"synthetic-wov",businessEventKey:"synthetic-wov"};
test("WOV commercial terms require exact agreed amount and matching currency without changing legacy default hashes",()=>{
 const base={...keys,type:"wov.assign",wovId:"wov",vendorId:"vendor",items:[{wovItemId:"item",qty:"1"}]};
 expect(purchaseCommandSchema.parse(base).type).toBe("wov.assign");
 expect(wovCommercialTerms({executionLocation:"ON_SITE"})).toEqual({});
 expect(wovCommercialTerms({executionLocation:"OFF_SITE",agreedAmount:"100.1234",currencyCode:"IDR"})).toMatchObject({executionLocation:"OFF_SITE",agreedAmount:"100.1234",currencyCode:"IDR"});
 for(const value of [{agreedAmount:"1"},{currencyCode:"IDR"},{agreedAmount:"1.12345",currencyCode:"IDR"},{agreedAmount:"-1",currencyCode:"IDR"}])expect(()=>purchaseCommandSchema.parse({...base,...value})).toThrow();
});
test("WOV logistics reject actor spoofing and invalid quantity; execution times cannot invert",()=>{
 const command={...keys,type:"wov.dispatch",assignmentItemId:"assignment-item",sourceBalanceId:"balance",locationId:1,vendorCustodianPartyId:"vendor-party",qty:"0.123456"};
 expect(purchaseCommandSchema.parse(command)).toEqual(command);
 expect(()=>purchaseCommandSchema.parse({...command,userId:"forged"})).toThrow();
 expect(()=>purchaseCommandSchema.parse({...command,qty:"0"})).toThrow();
 expect(()=>purchaseCommandSchema.parse({...keys,type:"wov.cycle",assignmentId:"a",cycleType:"INITIAL",startedAt:"2026-11-29T10:00:00.000Z",completedAt:"2026-11-29T09:00:00.000Z",items:[{assignmentItemId:"i",qty:"1"}]})).toThrow();
});
