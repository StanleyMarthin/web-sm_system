import { expect,test } from "bun:test";
import { isCompactWorkspaceRoute } from "../../../components/min-screen-blocker";

test("compact profile and password views do not unlock other desktop modules",()=>{
 for(const path of ["/profile","/settings/password","/mobile/profile","/mobile/profile/open"]){expect(isCompactWorkspaceRoute(path)).toBe(true);}
 for(const path of ["/dashboard","/profile-admin","/mobile/profile-other","/settings/roles","/countdown"]){expect(isCompactWorkspaceRoute(path)).toBe(false);}
});
