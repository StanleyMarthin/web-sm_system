import type { ApprovalCoordinator } from "@/services/approval/approval.service";
import { z } from "zod";
import { inventoryCommandSchema } from "@smsystem/contracts/inventory";
import { inventoryReportQuerySchema } from "@smsystem/contracts/inventory-reports";
import { parseJsonBody } from "@/http/request";
import { errorResponse, withCors } from "@/http/response";
import { requireSession } from "@/middleware/auth.middleware";
import type { AuthService } from "@/services/auth/auth.service";
import { InventoryError } from "@/services/inventory/inventory-engine";
import { DefaultInventoryService, type InventoryService } from "@/services/inventory/inventory.service";

export async function handleInventoryRoute(request: Request, authService: AuthService, service?: InventoryService, approvals?: () => ApprovalCoordinator): Promise<Response> {
  const session = await requireSession(request,authService);
  if("response" in session) return session.response;
  try {
    const inventory = service ?? new DefaultInventoryService();
    const section = new URL(request.url).pathname.replace(/^\/api\/inventory\/?/u, "");
    if(request.method === "GET") {
      const params=new URL(request.url).searchParams;
      if(section==="reports"&&!inventory.report)throw new InventoryError("INVENTORY_REPORT_UNAVAILABLE",503);
      const page=z.object({offset:z.coerce.number().int().min(0).default(0),limit:z.coerce.number().int().min(1).max(1000).default(300)}).parse({offset:params.get("offset")??undefined,limit:params.get("limit")??undefined});
      const filters=z.object({search:z.string().max(200).optional(),status:z.string().regex(/^[A-Z_]{1,40}$/u).optional(),sortBy:z.string().max(50).optional(),sortDirection:z.enum(["asc","desc"]).optional(),requestId:z.string().min(1).max(100).optional(),parentId:z.string().min(1).max(100).optional(),panelId:z.coerce.number().int().positive().optional()}).parse(Object.fromEntries(params));
      const catalog=params.has("catalog")?z.enum(["uoms","lots","conversions","groups","categories","conditions","panelMappings","alternatives","locationRules","parties"]).parse(params.get("catalog")):undefined;
      const data = section==="reports" ? await inventory.report!(inventoryReportQuerySchema.parse(Object.fromEntries(params)),session.session.user) : await inventory.read(section || "dashboard",session.session.user,params.get("scope")==="own",{...page,...filters,...(catalog?{catalog}:{}),...(params.has("reference")?{reference:params.get("reference") as NonNullable<Parameters<InventoryService["read"]>[3]>["reference"]}:{})});
      const response = withCors(request,Response.json({success:true,message:"Inventory",data}));
      response.headers.set("Cache-Control","private, no-store");
      return response;
    }
    if(request.method === "POST" && section === "commands") {
      const body = await parseJsonBody(request,inventoryCommandSchema);
      if("response" in body) return body.response;
      const data = await inventory.execute(body.data,session.session.user);
      if(body.data.action==="REQUEST"&&approvals){
        const approvalStartError=await approvals().startAfterCommit({subjectType:"WAREHOUSE_REQUEST",subjectId:data.id},session.session.user,data.version);
        if(approvalStartError)return withCors(request,Response.json({success:true,message:"Permintaan tersimpan; alur persetujuan perlu ditindaklanjuti.",data:{...data,approvalStartError}}));
      }
      if(["RECORD_REPLACEMENT","REPLACEMENT_DISPOSITION"].includes(body.data.action)&&data.status==="SUBMITTED"&&approvals){
        const approvalStartError=await approvals().startAfterCommit({subjectType:"PART_REPLACEMENT",subjectId:data.id},session.session.user,data.version);
        if(approvalStartError)return withCors(request,Response.json({success:true,message:"Pengajuan scrap tersimpan; periksa alur persetujuan PM.",data:{...data,approvalStartError}}));
      }
      return withCors(request,Response.json({success:true,message:"Transaksi inventory tersimpan.",data}));
    }
    return errorResponse(request,"Endpoint inventory tidak ditemukan.",404,"INVENTORY_ENDPOINT_NOT_FOUND");
  } catch(error) {
    if(error instanceof InventoryError) return errorResponse(request,error.code,error.status,error.code);
    if(error instanceof z.ZodError) return errorResponse(request,"Input inventory tidak valid.",400,"INVENTORY_VALIDATION_FAILED");
    if(error instanceof Error && /^(?:FINAL_APPROVAL_|APPROVAL_|BUSINESS_OPERATION_)/u.test(error.message)) return errorResponse(request,error.message,409,error.message);
    console.error("Inventory operation failed",error);
    return errorResponse(request,"Transaksi inventory gagal diproses.",500,"INVENTORY_FAILED");
  }
}
