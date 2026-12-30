import { expect, test } from "bun:test";
import { permissionCodes as p } from "@smsystem/permissions";
import { handleCountdownListRoute, handleCountdownCreateRoute, handleCountdownUpdateRoute, handleCountdownDeleteRoute, handleCountdownImportRoute, handleCountdownDownloadRoute, handleCountdownTargetReductionRoute } from "@/routes/countdown/countdown.routes";
import { handleUnitCatalogRoute, handleUnitCatalogPanelItemsBatchRoute, handleUnitCatalogPanelImageUploadRoute } from "@/routes/units/unit-catalog.routes";

function auth(permissions: string[]) {
  return {getCurrentSession: async () => ({user:{employeeId:"CREATOR",roleName:"custom",permissions:[p.viewCountdown,...permissions],scope:{canViewAllUnits:true,divisionIds:[],unitIds:[]}}})} as never;
}
const body = {carId:"CAR",divisionId:12,sectionName:"Repair",targetHoursInitial:2,deadlineDate:"2026-12-20",taskCategory:"MAIN"};
const request = (data: unknown = body, method="POST") => new Request("http://localhost/api/countdown", {method,headers:{"content-type":"application/json"},body:JSON.stringify(data)});

test("Catalog and Countdown creation are independent grants", async () => {
  let writes=0;
  const countdown={create:async()=>{writes++;return {countdownId:"CD"}}} as never;
  expect((await handleCountdownCreateRoute(request(),auth([p.unitCatalogCreate]),countdown)).status).toBe(403);
  expect((await handleCountdownCreateRoute(request(),auth([p.countdownCreate]),countdown)).status).toBe(201);
  const catalog={openPanel:async()=>{writes++;return {}}} as never;
  const catalogRequest=()=>request({componentCode:"INTERIOR",panelName:"Panel baru"});
  expect((await handleUnitCatalogRoute(catalogRequest(),"CAR",auth([p.countdownCreate]),catalog)).status).toBe(403);
  expect((await handleUnitCatalogRoute(catalogRequest(),"CAR",auth([p.unitCatalogCreate]),catalog)).status).toBe(201);
  expect(writes).toBe(2);
});

test("creating or approving Countdown does not authorize update, delete, import, export or reduction", async () => {
  const access=auth([p.countdownCreate,p.countdownSubmitApproval]);
  const service={update:async()=>{throw Error("unexpected")},remove:async()=>{throw Error("unexpected")},reduceTarget:async()=>{throw Error("unexpected")}} as never;
  expect((await handleCountdownUpdateRoute(request({},"PUT"),"CD",access,service)).status).toBe(403);
  expect((await handleCountdownDeleteRoute(request({},"DELETE"),"CD",access,service)).status).toBe(403);
  expect((await handleCountdownImportRoute(request(),access,service)).status).toBe(403);
  expect((await handleCountdownDownloadRoute(new Request("http://localhost/api/countdown/download?unitId=CAR"),access,service)).status).toBe(403);
  expect((await handleCountdownTargetReductionRoute(request(),"CD",access,service)).status).toBe(403);
});

test("target reduction uses its own grant without needing revision approval", async () => {
  let called=false;
  const response=await handleCountdownTargetReductionRoute(request({commandId:"reduce-1",remainingMinutes:60,expectedTargetMinutes:180,expectedActualMinutes:60,reason:"Penyesuaian QA"}),"CD",auth([p.countdownReduceTarget]),{reduceTarget:async()=>{called=true;return {countdownId:"CD"}}} as never);
  expect(response.status).toBe(200);
  expect(called).toBe(true);
});

test("Catalog create-only cannot modify or delete existing items", async () => {
  let writes=0;
  const service={savePanelWorkspace:async()=>{writes++;return {}}} as never;
  for (const payload of [{items:[{id:1,itemName:"Existing"}]},{items:[],deletedItemIds:[1]}]) {
    const response=await handleUnitCatalogPanelItemsBatchRoute(request(payload,"PUT"),"CAR",1,auth([p.unitCatalogCreate]),service);
    expect(response.status).toBe(403);
  }
  const response=await handleUnitCatalogPanelItemsBatchRoute(request({items:[{itemName:"New part"}]},"PUT"),"CAR",1,auth([p.unitCatalogCreate]),service);
  expect(response.status).toBe(200);
  expect(writes).toBe(1);
});

test("catalog create-only can upload a new photo without catalog edit permission", async () => {
  const missingFile = () => new Request("http://localhost/api/units/CAR/catalog/panel-images/upload", { method: "POST", body: new FormData() });
  expect((await handleUnitCatalogPanelImageUploadRoute(missingFile(), "CAR", auth([p.unitCatalogCreate]))).status).toBe(400);
  expect((await handleUnitCatalogPanelImageUploadRoute(missingFile(), "CAR", auth([p.countdownCreate]))).status).toBe(403);
});

test("board serializes each Countdown action independently of legacy canManage", async () => {
  const service={list:async()=>({data:[],references:{},canManage:false,meta:{},query:{}})} as never;
  for (const grants of [[p.countdownCreate], [p.countdownUpdate,p.countdownDelete,p.countdownImport,p.countdownExport]]) {
    const response=await handleCountdownListRoute(new Request("http://localhost/api/countdown"),auth(grants),service);
    expect(response.status).toBe(200);
    const result=await response.json();
    for (const [field,permission] of [["canCreate",p.countdownCreate],["canUpdate",p.countdownUpdate],["canDelete",p.countdownDelete],["canImport",p.countdownImport],["canExport",p.countdownExport]]) expect(result[field]).toBe(grants.includes(permission));
  }
});
