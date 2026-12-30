import { openMobileProfile } from "@/modules/profile/mobile-profile";
import { getApiBaseUrl } from "@/shared/api/config/config";

export async function GET(request:Request){return openMobileProfile(request,getApiBaseUrl());}
