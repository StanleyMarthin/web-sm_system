import { afterEach, expect, test } from "bun:test";
import { openMobileProfile, proxyMobileProfile, PROFILE_COOKIES } from "../../../modules/profile/mobile-profile";

const origin="https://system.stanleymarthin.com";
const token="v1.c3ludGhldGlj.c2lnbmF0dXJl";
const calls: Array<{url:string;init?:RequestInit}>=[];
const fetcher:typeof fetch=async (input,init)=>{
 calls.push({url:String(input),init});
 return Response.json({success:true,data:{user:{employeeId:"SYN-PROFILE",roleProfile:{mobileEnabled:true}}}});
};
afterEach(()=>{calls.length=0;});
test("profile bootstrap requires native credentials and keeps tokens out of redirect URLs",async()=>{
 expect((await openMobileProfile(new Request(origin+"/mobile/profile/open"),origin,fetcher)).status).toBe(401);
 expect(calls).toHaveLength(0);
 const res=await openMobileProfile(new Request(origin+"/mobile/profile/open?section=password",{headers:{authorization:`Bearer ${token}`,"x-sm-device-id":"synthetic-device"}}),origin,fetcher);
 expect(res.status).toBe(303);
 expect(res.headers.get("location")).toBe("/mobile/profile?section=password");
 expect(res.headers.get("location")).not.toContain(token);
 const cookies=res.headers.getSetCookie();
 expect(cookies).toHaveLength(3);
 for(const cookie of cookies){expect(cookie).toContain("HttpOnly");expect(cookie).toContain("Secure");expect(cookie).toContain("SameSite=Strict");expect(cookie).toContain("Path=/mobile/profile");}
 expect(new Headers(calls[0].init?.headers).get("cookie")).toBeNull();
});
test("profile entry forwards only supported view and appearance values",async()=>{
 const headers={authorization:`Bearer ${token}`,"x-sm-device-id":"synthetic-device"};
 const good=await openMobileProfile(new Request(origin+"/mobile/profile/open?section=edit&appearance=system&theme=light",{headers}),origin,fetcher);
 expect(good.headers.get("location")).toBe("/mobile/profile?section=edit&appearance=system&theme=light");
 const bad=await openMobileProfile(new Request(origin+"/mobile/profile/open?section=https://evil.invalid&appearance=arbitrary&theme=arbitrary",{headers}),origin,fetcher);
 expect(bad.headers.get("location")).toBe("/mobile/profile");
});
test("rejected native credentials never create profile cookies",async()=>{
 const response=await openMobileProfile(new Request(origin+"/mobile/profile/open",{headers:{authorization:`Bearer ${token}`,"x-sm-device-id":"synthetic-device"}}),origin,async()=>new Response(null,{status:401}));
 expect(response.status).toBe(401);expect(response.headers.has("set-cookie")).toBe(false);
});
test("profile proxy restricts routes, methods and CSRF before any request",async()=>{
 const headers={cookie:`${PROFILE_COOKIES.token}=${token}; ${PROFILE_COOKIES.device}=synthetic-device; ${PROFILE_COOKIES.csrf}=synthetic-csrf`,"x-profile-csrf":"synthetic-csrf",origin};
 expect((await proxyMobileProfile(new Request(origin+"/mobile/profile/api/users",{method:"POST",headers}),["users"],origin,fetcher)).status).toBe(404);
 expect((await proxyMobileProfile(new Request(origin+"/mobile/profile/api/profile/password",{method:"POST",headers:{...headers,"x-profile-csrf":"bad"}}),["profile","password"],origin,fetcher)).status).toBe(403);
 expect((await proxyMobileProfile(new Request(origin+"/mobile/profile/api/profile/password",{method:"POST",headers:{...headers,origin:"https://other.invalid"}}),["profile","password"],origin,fetcher)).status).toBe(403);
 expect(calls).toHaveLength(0);
});
test("profile writes forward native credentials only to the fixed API and preserve errors",async()=>{
 const response=await proxyMobileProfile(new Request(origin+"/mobile/profile/api/profile/password",{method:"POST",headers:{cookie:`${PROFILE_COOKIES.token}=${token}; ${PROFILE_COOKIES.device}=synthetic-device; ${PROFILE_COOKIES.csrf}=synthetic-csrf`,"x-profile-csrf":"synthetic-csrf",origin,"content-type":"application/json"},body:'{"currentPassword":"synthetic-old","newPassword":"synthetic-new"}'}),["profile","password"],origin,async(input,init)=>{calls.push({url:String(input),init});return Response.json({success:false,errorCode:"WRONG_PASSWORD"},{status:401});});
 expect(response.status).toBe(401);expect(calls).toHaveLength(1);
 expect(calls[0].url).toBe(origin+"/api/profile/password");
 const headers=new Headers(calls[0].init?.headers);expect(headers.get("authorization")).toBe(`Bearer ${token}`);expect(headers.get("x-sm-device-id")).toBe("synthetic-device");expect(headers.has("cookie")).toBe(false);expect(headers.has("origin")).toBe(false);
 expect(response.headers.get("cache-control")).toBe("no-store");
});
