import {expect,test} from "bun:test";
import {doesNotThrow} from "node:assert/strict";
import {assertSocketIsolation} from "./environment";
test("Phase4 target rejects network, host ports, privilege and foreign mounts",()=>{
 const target={folder:"/private/phase4",mysqlVolume:"synthetic-volume",redisVolume:"synthetic-redis"};
 const safe={HostConfig:{NetworkMode:"none",PortBindings:{},Privileged:false},Mounts:[{Type:"bind",Source:"/private/phase4/socket",Destination:"/run/sms"},{Type:"volume",Name:"synthetic-volume",Destination:"/var/lib/mysql"}]};
 doesNotThrow(()=>assertSocketIsolation(safe,target,"mysql"));
 for(const HostConfig of [{NetworkMode:"bridge"},{NetworkMode:"none",PortBindings:{3306:{}}},{NetworkMode:"none",Privileged:true}])expect(()=>assertSocketIsolation({...safe,HostConfig},target,"mysql")).toThrow("PHASE4_TARGET_NOT_ISOLATED");
 expect(()=>assertSocketIsolation({...safe,Mounts:[]},target,"mysql")).toThrow("PHASE4_TARGET_NOT_ISOLATED");
});
