import { purchaseCommandSchema,purchaseWorkspaceQuerySchema } from "@smsystem/contracts/purchase";
import { z,ZodError } from "zod";
import { parseJsonBody } from "@/http/request";
import { errorResponse,withCors } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import { PurchaseService } from "@/services/purchase/purchase.service";
import { PurchaseError } from "@/services/purchase/purchase-policy";
import { InventoryError } from "@/services/inventory/inventory-engine";

export async function handlePurchaseRoute(request:Request,authService:AuthService,service?:PurchaseService):Promise<Response>{
  const session=await requireSession(request,authService);if("response" in session)return session.response;
  try{
    const url=new URL(request.url);const purchase=service??new PurchaseService();
    if(request.method==="GET"&&url.pathname==="/api/purchase/detail"){const response=withCors(request,Response.json({success:true,data:await purchase.detail(Object.fromEntries(url.searchParams),session.session.user)}));response.headers.set("Cache-Control","private, no-store");return response;}
    if(request.method==="GET"&&url.pathname==="/api/purchase/reports")return withCors(request,Response.json({success:true,data:await purchase.report(Object.fromEntries(url.searchParams),session.session.user)}));
    if(request.method==="GET"&&url.pathname==="/api/purchase/references")return withCors(request,Response.json({success:true,data:await purchase.references(Object.fromEntries(url.searchParams),session.session.user)}));
    if(request.method==="GET"&&url.pathname==="/api/purchase"){
      const query=purchaseWorkspaceQuerySchema.parse(Object.fromEntries(url.searchParams));
      return withCors(request,Response.json({success:true,data:await purchase.workspace(session.session.user,query.section,query,query.queue)}));
    }
    if(request.method==="POST"&&url.pathname==="/api/purchase/commands"){
      const body=await parseJsonBody(request,purchaseCommandSchema);if(!body.success)return withCors(request,body.response);
      return withCors(request,Response.json({success:true,data:await purchase.execute(session.session.user,body.data)}));
    }
    return errorResponse(request,"Rute Purchase tidak ditemukan.",404,"NOT_FOUND");
  }catch(error){
    if(error instanceof ZodError)return errorResponse(request,"Data Purchase tidak valid.",400,"INVALID_PURCHASE_REQUEST");
    if(error instanceof PurchaseError||error instanceof InventoryError)return errorResponse(request,error.code,error.status,error.code);
    const code=error instanceof Error?error.message:"PURCHASE_FAILED";
    if(/^(FINAL_APPROVAL_REQUIRED|APPROVAL_|OPERATION_|DOCUMENT_VERSION_)/u.test(code))return errorResponse(request,code,409,code);
    if((error as {code?:string}).code==="ER_DUP_ENTRY")return errorResponse(request,"Identitas transaksi sudah digunakan.",409,"DUPLICATE_BUSINESS_IDENTITY");
    return errorResponse(request,"Layanan Purchase belum dapat menyelesaikan permintaan.",503,"PURCHASE_UNAVAILABLE");
  }
}
