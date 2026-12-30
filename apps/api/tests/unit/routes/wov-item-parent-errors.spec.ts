import {expect,test} from "bun:test";
import {handleVendorCreateRoute} from "@/routes/vendor/vendor.routes";
import type {AuthService} from "@/services/auth/auth.service";
import type {VendorService} from "@/services/vendor/vendor.service";
const auth={getCurrentSession:async()=>({user:{employeeId:"synthetic",permissions:["VENDOR_CREATE"]}})} as unknown as AuthService;
for(const [code,status] of [["WOV_COUNTDOWN_PARENT_MISMATCH",409],["UNIT_PANEL_NOT_FOUND",404],["REQUEST_SCOPE_FORBIDDEN",403],["INVENTORY_UOM_NOT_CONFIGURED",400]] as const){
 test(`WOV parent error ${code} keeps domain status and helpful feedback`,async()=>{
  const service={create:async()=>{throw new Error(code);}} as unknown as VendorService;
  const response=await handleVendorCreateRoute(new Request("http://localhost/api/vendor",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({carId:"car",items:[{itemName:"Repair",quantity:1,uom:"pcs"}]})}),auth,service);
  const result=await response.json();expect(response.status).toBe(status);expect(result.errorCode).toBe(code);expect(result.message===code).toBe(false);
 });
}
