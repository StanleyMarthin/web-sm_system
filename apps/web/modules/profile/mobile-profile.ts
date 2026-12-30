import { randomBytes } from "node:crypto";

export const PROFILE_COOKIES={token:"sm_profile_session",device:"sm_profile_device",csrf:"sm_profile_csrf"} as const;
const PROFILE_PATH="/mobile/profile";

export function profileCookie(header:string,name:string):string {
 const value=header.split(";").map(x=>x.trim()).find(x=>x.startsWith(`${name}=`))?.slice(name.length+1)??"";
 try{return decodeURIComponent(value);}catch{return "";}
}

export function mobileProfileHeaders(cookie:string):Headers|null {
 const token=profileCookie(cookie,PROFILE_COOKIES.token),device=profileCookie(cookie,PROFILE_COOKIES.device);
 if(!/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(token)||!device||device.length>200||!/^[A-Za-z0-9._:-]+$/u.test(device))return null;
 return new Headers({authorization:`Bearer ${token}`,"x-sm-device-id":device});
}

function failure(status:number,message:string){return Response.json({success:false,message},{status,headers:{"cache-control":"no-store"}});}

export async function openMobileProfile(request:Request,apiBase:string,fetcher:typeof fetch=fetch):Promise<Response>{
 const authorization=request.headers.get("authorization")??"",device=request.headers.get("x-sm-device-id")??"";
 const token=/^Bearer (v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/u.exec(authorization)?.[1];
 if(!token||!device||device.length>200||!/^[A-Za-z0-9._:-]+$/u.test(device))return failure(401,"Sesi tidak valid. Buka kembali profil dari aplikasi.");
 try{
  const response=await fetcher(`${apiBase}/api/auth/me`,{headers:{authorization,"x-sm-device-id":device},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!response.ok)return failure(response.status,"Sesi berakhir. Buka kembali profil dari aplikasi.");
  const payload=await response.json();
  if(!payload.success||!payload.data?.user?.employeeId||payload.data.user.roleProfile?.mobileEnabled===false)return failure(403,"Akses profil tidak tersedia.");
  const input=new URL(request.url).searchParams,params=new URLSearchParams();
  for(const [key,allowed] of [["section",["edit","password"]],["appearance",["system","light","dark"]],["theme",["light","dark"]]] as const){
   const value=input.get(key);if(value&&(allowed as readonly string[]).includes(value))params.set(key,value);
  }
  const headers=new Headers({location:PROFILE_PATH+(params.size?`?${params}`:""),"cache-control":"no-store","referrer-policy":"no-referrer"});
  const secure=new URL(request.url).protocol==="https:"||process.env.NODE_ENV==="production";
  for(const [name,value] of [[PROFILE_COOKIES.token,token],[PROFILE_COOKIES.device,device],[PROFILE_COOKIES.csrf,randomBytes(32).toString("base64url")]]){
   headers.append("set-cookie",`${name}=${encodeURIComponent(value)}; Path=${PROFILE_PATH}; Max-Age=600; HttpOnly; SameSite=Strict${secure?"; Secure":""}`);
  }
  return new Response(null,{status:303,headers});
 }catch{return failure(503,"Profil belum dapat dimuat. Coba lagi.");}
}

export async function proxyMobileProfile(request:Request,path:string[],apiBase:string,fetcher:typeof fetch=fetch):Promise<Response>{
 const resource=path.join("/");
 const routes:Record<string,string>={"profile/me":"PUT","profile/password":"POST","profile/avatar/upload":"POST"};
 if(routes[resource]!==request.method)return failure(404,"Halaman tidak ditemukan.");
 const cookie=request.headers.get("cookie")??"",headers=mobileProfileHeaders(cookie);
 if(!headers)return failure(401,"Sesi profil berakhir. Buka kembali dari aplikasi.");
 const csrf=profileCookie(cookie,PROFILE_COOKIES.csrf);
 const publicBase=process.env.NEXT_PUBLIC_API_BASE_URL||process.env.NEXT_PUBLIC_API_URL||request.url;
 if(!csrf||csrf!==request.headers.get("x-profile-csrf")||request.headers.get("origin")!==new URL(publicBase).origin)return failure(403,"Permintaan profil tidak valid. Buka kembali dari aplikasi.");
 if(Number(request.headers.get("content-length")??0)>10*1024*1024)return failure(413,"Ukuran file terlalu besar.");
 try{
  const body=await request.arrayBuffer();
  if(body.byteLength>10*1024*1024)return failure(413,"Ukuran file terlalu besar.");
  const contentType=request.headers.get("content-type");if(contentType)headers.set("content-type",contentType);
  const response=await fetcher(`${apiBase}/api/${resource}`,{method:request.method,headers,body,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(25000)});
  return new Response(response.body,{status:response.status,headers:{"content-type":response.headers.get("content-type")??"application/json","cache-control":"no-store"}});
 }catch{return failure(503,"Perubahan belum dapat disimpan. Coba lagi.");}
}
