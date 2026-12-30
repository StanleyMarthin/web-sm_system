import { headers } from "next/headers";
import { authEnvelopeSchema,type AuthUser } from "@smsystem/contracts/auth";
import { ProfileShell } from "@/modules/profile/components/profile-shell";
import { mobileProfileHeaders,profileCookie,PROFILE_COOKIES } from "@/modules/profile/mobile-profile";
import { getApiBaseUrl } from "@/shared/api/config/config";

export default async function MobileProfilePage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const params=await searchParams;
 const section=params.section==="password"?"password":params.section==="edit"?"edit":"overview";
 const cookie=(await headers()).get("cookie")??"",auth=mobileProfileHeaders(cookie);
 let user:AuthUser|null=null;
 if(auth){
  try{
   const response=await fetch(`${getApiBaseUrl()}/api/auth/me`,{headers:auth,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
   if(response.ok){
    const payload=authEnvelopeSchema.parse(await response.json());
    if(payload.data.user.roleProfile?.mobileEnabled!==false)user=payload.data.user;
   }
  }catch{/* Reopening the native entry refreshes this short-lived profile session. */}
 }
 if(user)return <ProfileShell user={user} apiBase="/mobile/profile" csrfToken={profileCookie(cookie,PROFILE_COOKIES.csrf)} mobileView={section} />;
 return <main className="mx-auto max-w-md p-6 text-foreground"><h1 className="text-xl font-semibold">Profil belum tersedia</h1><p className="mt-3 text-muted-foreground">Kembali ke aplikasi dan buka Profil lagi. Jika sesi sudah berakhir, silakan login kembali.</p></main>;
}
