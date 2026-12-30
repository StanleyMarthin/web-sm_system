import { proxyMobileProfile } from "@/modules/profile/mobile-profile";
import { getApiBaseUrl } from "@/shared/api/config/config";

async function handle(request:Request,context:{params:Promise<{path:string[]}>}){
 return proxyMobileProfile(request,(await context.params).path,getApiBaseUrl());
}
export const POST=handle;
export const PUT=handle;
