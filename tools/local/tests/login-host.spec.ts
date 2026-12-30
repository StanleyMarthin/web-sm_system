import {expect,test} from "bun:test";
import {resolve} from "node:path";
import {spawnSync} from "node:child_process";

test("synthetic login refuses public, wildcard and unowned private bindings before opening database services",async()=>{
 for(const hostname of ["0.0.0.0","203.0.113.1","example.com","192.168.255.254"]){
  const child=spawnSync(process.execPath,["--no-env-file",resolve(import.meta.dir,"../login-server.ts")],{env:{...process.env,SMS_LOCAL_LOGIN_HOST:hostname},encoding:"utf8"});
  expect(child.status).not.toBe(0);
  expect(child.stderr).toContain("LOCAL_LOGIN_PRIVATE_INTERFACE_REQUIRED");
 }
});
