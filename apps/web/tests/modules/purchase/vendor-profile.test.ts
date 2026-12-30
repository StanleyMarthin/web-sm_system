import {expect,test} from "bun:test";
import {buildPurchaseCommand,purchaseActions} from "../../../modules/purchase/command-form";
import {purchaseInitialValues} from "../../../modules/purchase/presentation";
import {purchaseCommandSchema,type PurchaseWorkspace} from "@smsystem/contracts/purchase";

const action=purchaseActions.find(row=>row.type==="vendor.save")!;
const keys={operationKey:"synthetic-vendor-profile",businessEventKey:"synthetic-vendor-profile"};
test("vendor editor preserves independent goods/service flags and contact fields",()=>{
 const selected={id:"synthetic-vendor",number:"SYN-VENDOR",title:"Synthetic vendor",status:"ACTIVE",vendorType:"SUPPLIER",contactName:"Kontak sintetis",email:"vendor@example.invalid",suppliesGoods:false,providesServices:true,contactPhone:"+62 000",address:"Alamat sintetis",notes:null};
 const values=purchaseInitialValues(action,{} as PurchaseWorkspace["references"],selected as never);
 const result=buildPurchaseCommand(action,values,[],keys);
 expect(result).toMatchObject({type:"vendor.save",id:selected.id,contactName:selected.contactName,email:selected.email,suppliesGoods:false,providesServices:true});
 const cleared=buildPurchaseCommand(action,{...values,contactName:"",email:""},[],keys);
 expect(cleared).toMatchObject({contactName:null,email:null,suppliesGoods:false,providesServices:true});
});
test("vendor compatibility permits omitted profile fields and rejects malformed email or boolean payloads",()=>{
 const legacy={...keys,type:"vendor.save",code:"SYN",name:"Synthetic legacy vendor",active:true};
 expect(purchaseCommandSchema.parse(legacy)).toEqual(legacy);
 expect(()=>purchaseCommandSchema.parse({...legacy,email:"not-an-email"})).toThrow();
 expect(()=>purchaseCommandSchema.parse({...legacy,suppliesGoods:"true"})).toThrow();
});
