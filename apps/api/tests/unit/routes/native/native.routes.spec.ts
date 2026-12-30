import { describe, it, expect } from "bun:test";
import { handleNativeCompatibilityRoute, type NativeCompatibilityServices } from "../../../../src/routes/native/native.routes";
import type { AuthService } from "../../../../src/services/auth/auth.service";
import type { WebSession } from "../../../../src/services/auth/session.service";

const session = { user: { employeeId: "EMP-1", permissions: ["WO_VIEW", "WO_CREATE", "WO_APPROVE", "PR_VIEW", "PR_CREATE", "VENDOR_VIEW", "WAREHOUSE_REQUEST"],
  divisionId: 2, scope: { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [2], managedDivisionIds: [], unitIds: [] } } } as unknown as WebSession;

function fixture(actor: WebSession | null = session) {
  const calls: { operation: string; input?: unknown; session?: WebSession }[] = [];
  const auth = { getCurrentSession: async () => actor } as unknown as AuthService;
  const services = {
    woService: { list: async (s: WebSession, q: unknown) => { calls.push({ operation: "wo.list", input: q, session: s }); return { data: [{ woId: "WO-1", status: "PENDING_KP_APPROVAL", toDivisionId: 2, customerName: "Customer" }] }; },
      create: async (s: WebSession, input: unknown) => { calls.push({ operation: "wo.create", session: s, input }); return { woId: "WO-1" }; },
      findDetail: async () => ({ ticket: { woId: "WO-1", status: "PENDING_TARGET_KD_APPROVAL" } }),
      approve: async (s: WebSession, id: string, input: unknown) => { calls.push({ operation: "wo.approve", session: s, input: { id, input } }); return { woId: id, status: "PENDING_KP_APPROVAL" }; } },
    prService: { list: async (_s: WebSession, q: unknown) => { calls.push({ operation: "pr.list", input: q }); return { data: [{ prId: "PR-1", unitName: "Unit",submittedBy:null }],meta:{hasNext:false} }; },
      findDetail: async () => ({ header: { prId: "PR-1", unitName: "Unit" }, items: [{ itemId: "ITEM-1", prId: "PR-1" }] }),
      create: async (s: WebSession, input: unknown) => { calls.push({ operation: "pr.create", input, session: s }); return { prId: "PR-2", accTracking: "PENDING_ADV", status: "OPEN" }; } },
    vendorService: { list: async () => ({ data: [{ wovId: "WOV-1", unitName: "Unit",submittedBy:null }],meta:{hasNext:false} }) },
    warehouseService: { listTransactions: async (s: WebSession, q: unknown) => { calls.push({ operation: "warehouse.list", session: s, input: q }); return { data: [{ transactionId: "WH-1",employeeId:"EMP-1",requesterName:"Requester",divisionName:"Warehouse",approvalStatus:"PENDING_KD" }],meta:{hasNext:false} }; } },
    approvalCoordinator: () => ({
      statusForSubject:async(ref:unknown)=>{calls.push({operation:"approval.status",input:ref});return{status:"PENDING",stageCode:"PENDING_KP",decision:null,approvalStages:["PENDING_KP","PENDING_MP"],canApprove:true};},
      start: async (ref: unknown, actor: unknown) => { calls.push({ operation: "approval.start", input: { ref, actor } }); return { subject: ref, runKey: "run-1", status: "PENDING", policy: { stages: [{ code: "PENDING_ADV" }] }, stageIndex: 0 }; },
      findForSubject: async (ref: unknown, actor: unknown) => { calls.push({ operation: "approval.find", input: { ref, actor } }); return { runKey: "run-1" }; },
      decide: async (runKey: string, actor: unknown, decision: string, input: unknown) => { calls.push({ operation: "approval.decide", input: { runKey, actor, decision, input } }); return { subject: { subjectId: "PR-1" }, runKey, status: "TERMINAL", finalDecision: decision, policy: { stages: [{ code: "PENDING_ADV" }] }, stageIndex: 0 }; },
    }),
  } as unknown as NativeCompatibilityServices;
  return { calls, services, run: (path: string, payload?: unknown) => handleNativeCompatibilityRoute(new Request(`http://api.test${path}`, payload === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }), auth, services) };
}

describe("native compatibility actor and canonical contracts", () => {
  it("WOV context references retain session, permission and input boundaries",async()=>{
    const f=fixture();
    let calls=0;
    f.services.vendorService.contextReferences=async()=>{calls++;return{panels:[{value:"11",label:"Panel A"}],countdowns:[{value:"job-a",label:"Job A",masterPanelId:11}]};};
    const response=await f.run("/sm/wov/references?carId=car&masterPanelId=11");
    expect(response!.status).toBe(200);expect((await response!.json()).data.countdowns[0].masterPanelId).toBe(11);expect(calls).toBe(1);
    expect((await f.run("/sm/wov/references?carId=car&masterPanelId=0"))!.status).toBe(400);expect(calls).toBe(1);
    expect((await fixture(null).run("/sm/wov/references?carId=car"))!.status).toBe(401);
    expect((await fixture({...session,user:{...session.user,permissions:[]}}).run("/sm/wov/references?carId=car"))!.status).toBe(403);
    f.services.vendorService.contextReferences=async()=>{throw new Error("REQUEST_SCOPE_FORBIDDEN");};
    expect((await f.run("/sm/wov/references?carId=foreign"))!.status).toBe(403);
  });
  it("WOV item parent mismatch returns a helpful conflict rather than an internal error",async()=>{
    const f=fixture({...session,user:{...session.user,permissions:[...session.user.permissions,"VENDOR_CREATE"]}});f.services.vendorService.create=async()=>{throw new Error("WOV_COUNTDOWN_PARENT_MISMATCH");};
    const response=await f.run("/sm/wov",{action:"create",carId:"car",items:[{itemName:"Repair",quantity:1,uom:"pcs"}]});
    expect(response!.status).toBe(409);expect((await response!.json()).message).toContain("Pilih kembali");
  });
  it("retains every canonical WOV detail and item context for native approvers",async()=>{
    const f=fixture();
    f.services.vendorService.findDetail=async()=>({ticket:{wovId:"WOV-1",unitName:"Unit",submittedBy:null},items:[{detailId:"line-a",masterItemId:null,itemName:"First",quantity:1,uom:"pcs",masterPanelId:11,countdownId:"job-a",panelName:"Panel A",countdownJobName:"Job A"},{detailId:"line-b",masterItemId:null,itemName:"Second",quantity:2,uom:"pcs",masterPanelId:12,countdownId:"job-b",panelName:"Panel B",countdownJobName:"Job B"}]}) as never;
    const response=await f.run("/sm/wov/WOV-1"),body=await response!.json();
    expect(response!.status).toBe(200);expect(body.data.reqId).toBe("WOV-1");
    expect(body.data.items.map((item:{id:string;masterPanelId:number;countdownId:string})=>({id:item.id,masterPanelId:item.masterPanelId,countdownId:item.countdownId}))).toEqual([{id:"line-a",masterPanelId:11,countdownId:"job-a"},{id:"line-b",masterPanelId:12,countdownId:"job-b"}]);
  });

  it("requires a session even when a valid employee ID is supplied", async () => {
    const f = fixture(null);
    expect((await f.run("/sm/wo?userId=EMP-1"))?.status).toBe(401);
    expect(f.calls).toEqual([]);
  });

  it("rejects both query and payload actor substitution before any service call", async () => {
    const f = fixture();
    expect((await f.run("/sm/wo?userId=EMP-2"))?.status).toBe(403);
    expect((await f.run("/sm/wo", { action: "approve", userId: "EMP-2", reqId: "WO-1" }))?.status).toBe(403);
    expect(f.calls).toEqual([]);
  });

  it("preserves WO native aliases and current stage while delegating the authenticated session", async () => {
    const f = fixture();
    const response = await f.run("/sm/wo?userId=EMP-1&view=ALL&status=PENDING_KP_APPROVAL");
    const body = await response!.json() as { data: Record<string, unknown>[] };
    expect(body.data[0]?.reqId).toBe("WO-1");
    expect(body.data[0]?.currentStage).toBe("PENDING_KP");
    expect(body.data[0]?.toDivId).toBe(2);
    expect(f.calls[0]?.session).toBe(session);
    expect(f.calls[0]?.input).toMatchObject({ viewMode: "all", filters: [{ field: "status", operator: "eq", value: "PENDING_KP_APPROVAL" }] });
  });

  it("maps old mobile WO creation into the shared request contract", async () => {
    const f = fixture();
    const response = await f.run("/sm/wo", { action: "create", userId: "EMP-1", carId: "UNIT-1", targetDivId: "2", targetDate: "2026-11-28", panelName: "Engine", jobDetail: "Repair", targetHours: 2.5 });
    expect(response?.status).toBe(201);
    expect(f.calls[0]?.input).toMatchObject({ toDivisionId: 2, requestDate: "2026-11-28", estimatedHours: 2.5 });
  });

  it("preserves the legacy single-item section snapshot and explicit panel-creation flag", async () => {
    const f = fixture();
    const response = await f.run("/sm/wo", { action: "create", carId: "UNIT-1", targetDivId: 2,
      targetDate: "2026-11-28", panelName: "Engine", sectionName: "Engine mounting", panelCategory: "BODY",
      addPanelToMaster: true, jobDetail: "Repair", targetHours: 2.5 });
    expect(response?.status).toBe(201);
    expect(f.calls[0]?.input).toMatchObject({ items: [{ panelName: "Engine", sectionName: "Engine mounting",
      panelCategory: "BODY", addPanelToMaster: true, jobDetail: "Repair", estimatedHours: 2.5 }] });
  });

  it("preserves every canonical batch WO identity after loading the first document", async () => {
    const f = fixture();
    f.services.woService.create = async () => ({ woId: "WO-1", woIds: ["WO-1", "WO-2"] });
    const response = await f.run("/sm/wo", { action: "create", carId: "UNIT-1", targetDivId: 2,
      targetDate: "2026-11-28", items: [{ jobDetail: "Repair first", panelName: "Engine" },
        { jobDetail: "Repair second", panelName: "Body" }] });
    expect((await response!.json()).data).toMatchObject({ reqId: "WO-1", woIds: ["WO-1", "WO-2"], createdCount: 2 });
  });

  it("routes WO upload tickets to the existing validated uploader rather than a WO ID lookup", async () => {
    const response = await fixture().run("/sm/wo/upload-ticket");
    expect(response!.status).toBe(400);
    expect((await response!.json()).errorCode).toBe("MISSING_FILENAME");
  });

  it("validates Warehouse requester photo tickets before storage calls", async () => {
    const f = fixture();
    const missing = await f.run("/sm/warehouse/upload-ticket?filename=photo.jpg&contentType=image/jpeg");
    expect(missing!.status).toBe(400);
    expect((await missing!.json()).errorCode).toBe("UPLOAD_SIZE_REQUIRED");
    const unsafe = await f.run("/sm/warehouse/upload-ticket?filename=photo.svg&contentType=image/svg%2Bxml&size=100");
    expect(unsafe!.status).toBe(400);
    expect((await unsafe!.json()).errorCode).toBe("INVALID_UPLOAD_CONTENT_TYPE");
    const denied = fixture({ ...session, user: { ...session.user, permissions: ["WAREHOUSE_VIEW"] } });
    expect((await denied.run("/sm/warehouse/upload-ticket?filename=photo.jpg&contentType=image/jpeg&size=100"))!.status).toBe(403);
  });

  it("delegates additive WO extension hours and approval to the canonical Countdown service", async () => {
    const f = fixture();
    f.services.woService.findDetail = async () => ({ ticket: { woId: "WO-1" },
      linkedCountdowns: [{ coreId: "COUNTDOWN-1" }] }) as never;
    f.services.countdownService = () => ({
      detail: async () => ({ requestedExtensionHours: 2.5, requestedDeadline: "2026-12-30", deadlineDate: "2026-12-30" }),
      requestRevision: async (actor: WebSession, id: string, input: unknown) => {
        f.calls.push({ operation: "countdown.request", input: { id, input }, session: actor }); return { status: "REQUESTED" };
      },
      decideRevision: async (actor: WebSession, id: string, input: unknown) => {
        f.calls.push({ operation: "countdown.decide", input: { id, input }, session: actor }); return { status: "APPROVED" };
      },
    }) as never;
    const requested = await f.run("/sm/wo/extensions", { action: "request-hours", reqId: "WO-1", requestedValue: "2.5", reason: "Additional repair" });
    expect(requested!.status).toBe(200);
    expect(f.calls[0]).toMatchObject({ operation: "countdown.request", input: { id: "COUNTDOWN-1",
      input: { requestedHours: 2.5, requestedDeadline: "2026-12-30", reason: "Additional repair" } } });
    const approved = await f.run("/sm/wo/extensions", { action: "approve-hours", reqId: "WO-1" });
    expect(approved!.status).toBe(200);
    expect(f.calls[1]).toMatchObject({ operation: "countdown.decide", input: { id: "COUNTDOWN-1",
      input: { isApproved: true, approvedHours: 2.5, approvedDeadline: "2026-12-30" } } });
  });

  it("rejects ambiguous or foreign WO Countdown links and preserves canonical denial", async () => {
    const f = fixture();
    f.services.woService.findDetail = async () => ({ ticket: { woId: "WO-1" },
      linkedCountdowns: [{ coreId: "COUNTDOWN-1" }, { coreId: "COUNTDOWN-2" }] }) as never;
    f.services.countdownService = () => ({ detail: async () => ({ deadlineDate: "2026-12-30" }), requestRevision: async () => { throw new Error("COUNTDOWN_REVISION_FORBIDDEN"); } }) as never;
    const input = { action: "request-hours", reqId: "WO-1", requestedValue: "2.5", reason: "Repair" };
    expect((await f.run("/sm/wo/extensions", input))!.status).toBe(409);
    expect((await f.run("/sm/wo/extensions", { ...input, coreId: "FOREIGN" }))!.status).toBe(404);
    expect((await f.run("/sm/wo/extensions", { ...input, coreId: "COUNTDOWN-2" }))!.status).toBe(403);
  });

  it("preserves deadline-only request semantics and rejects mixed revisions through the old hours action", async () => {
    const f = fixture();
    f.services.woService.findDetail = async () => ({ ticket: { woId: "WO-1" }, linkedCountdowns: [{ coreId: "COUNTDOWN-1" }] }) as never;
    f.services.countdownService = () => ({
      detail: async () => ({ requestedExtensionHours: 2, requestedDeadline: "2027-01-02", deadlineDate: "2026-12-30" }),
      requestRevision: async (actor: WebSession, id: string, input: unknown) => {
        f.calls.push({ operation: "countdown.request", input: { id, input }, session: actor }); return { status: "REQUESTED" };
      },
      decideRevision: async () => { throw new Error("Must not approve a mixed request from a single legacy action"); },
    }) as never;
    const response = await f.run("/sm/wo/extensions", { action: "request-dl", reqId: "WO-1", requestedValue: "2027-01-02", reason: "Need more time" });
    expect(response!.status).toBe(200);
    expect(f.calls[0]).toMatchObject({ input: { input: { requestedHours: 0, requestedDeadline: "2027-01-02", reason: "Need more time" } } });
    expect((await f.run("/sm/wo/extensions", { action: "approve-hours", reqId: "WO-1" }))!.status).toBe(409);
    expect((await f.run("/sm/wo/extensions", { action: "request-hours", reqId: "WO-1", requestedValue: true, reason: "Repair" }))!.status).toBe(400);
    expect((await f.run("/sm/wo/extensions"))!.status).toBe(405);
  });

  it("uses the canonical PR item identity and unit name in the mobile detail", async () => {
    const body = await (await fixture().run("/sm/pr/PR-1"))!.json() as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({ reqId: "PR-1", carName: "Unit",accTracking:"PENDING_KP",approvalStages:["PENDING_KP","PENDING_MP"],canApprove:true, items: [{ id: "ITEM-1", itemId: "ITEM-1", prId: "PR-1" }] });
  });

  it("preserves optional Warehouse demand identity in native PR recommendations",async()=>{
    const f=fixture();
    const response=await f.run("/sm/pr",{action:"create",carId:"UNIT-1",targetDivisionId:2,
      items:[{sourceTransactionItemId:"WH-DETAIL-1",itemName:"Bolt",qty:1,uom:"pcs"}]});
    expect(response!.status).toBe(201);
    expect(f.calls[0]).toMatchObject({operation:"pr.create",input:{items:[{sourceTransactionItemId:"WH-DETAIL-1"}]}});
  });

  it("rejects unsupported legacy finalization instead of calling a second writer", async () => {
    const f = fixture();
    const response = await f.run("/sm/pr", { action: "finalize", userId: "EMP-1", reqId: "PR-1" });
    expect(response?.status).toBe(409);
    expect((await response!.json() as { errorCode: string }).errorCode).toBe("NATIVE_ACTION_UNAVAILABLE");
    expect(f.calls).toEqual([]);
  });

  it("enforces action permission and mobile availability on the server", async () => {
    const f = fixture({ ...session, user: { ...session.user, permissions: [] } });
    expect((await f.run("/sm/wo"))?.status).toBe(403);
    const disabled = fixture({ ...session, user: { ...session.user, roleProfile: { mobileEnabled: false } } } as WebSession);
    expect((await disabled.run("/sm/wo"))?.status).toBe(403);
    expect(f.calls).toEqual([]);
  });

  it("delegates native approval and rejection to the frozen coordinator instead of legacy stage writers", async () => {
    const f = fixture({ ...session, user: { ...session.user, permissions: ["PR_APPROVE"] } });
    const response = await f.run("/sm/pr", { action: "reject", userId: "EMP-1", reqId: "PR-1", notes: "Wrong item" });
    expect(response?.status).toBe(200);
    expect(f.calls[0]?.operation).toBe("approval.find");
    expect(f.calls[1]?.input).toMatchObject({ decision: "REJECTED", actor: { employeeId: "EMP-1" }, input: { notes: "Wrong item" } });
    expect((await response!.json() as { data: unknown }).data).toMatchObject({ reqId: "PR-1", approvalStatus: "REJECTED", approvalRuntimeStatus: "TERMINAL" });
  });

  it("limits request-only native logs to the requester before passing the query to the repository", async () => {
    const actor = { ...session, user: { ...session.user, permissions: ["WAREHOUSE_REQUEST_VIEW_OWN"], scope: { ...session.user.scope, canViewAllUnits: true, divisionIds: [2], unitIds: ["UNIT-OTHER"] } } };
    const f = fixture(actor);
    const response = await f.run("/sm/warehouse/logs?userId=EMP-1");
    expect(response?.status).toBe(200);
    expect(f.calls[0]?.session?.user.scope).toEqual({ canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] });
    expect(actor.user.scope.canViewAllUnits).toBe(true);
    expect(f.calls[0]?.session?.user.employeeId).toBe("EMP-1");
  });
});


it("Warehouse native identity aliases and approval come from the canonical runtime",async()=>{
 const f=fixture({...session,user:{...session.user,permissions:["WAREHOUSE_VIEW"]}});
 const response=await f.run("/sm/warehouse/logs"),body=await response!.json();
 expect(body.data.logs[0]).toMatchObject({id:"WH-1",transactionId:"WH-1",requester:"Requester",division:"Warehouse",approvalStatus:"PENDING_KP",canApprove:true});
 expect(f.calls.some(call=>call.operation==="approval.status")).toBe(true);
});
it("Warehouse request-only access is enough to read own canonical logs",async()=>{
 const f=fixture({...session,user:{...session.user,permissions:["WAREHOUSE_REQUEST"]}});
 const response=await f.run("/sm/warehouse/my-items");expect(response!.status).toBe(200);
});


it("Staff pending queue filters the Redis verification stage after reading canonical requests",async()=>{
 const f=fixture({...session,user:{...session.user,permissions:["WAREHOUSE_ISSUE"]}});
 f.services.approvalCoordinator=()=>({statusForSubject:async()=>({status:"PENDING",stageCode:"PENDING_WAREHOUSE_VERIFICATION",decision:null,approvalStages:["PENDING_WAREHOUSE_VERIFICATION"],canApprove:true})}) as never;
 const response=await f.run("/sm/warehouse/pending-approval"),body=await response!.json();
 expect(response!.status).toBe(200);expect(body.data.items[0]).toMatchObject({id:"WH-1",approvalStatus:"PENDING_WAREHOUSE_VERIFICATION",canApprove:true});
 const query=f.calls.find(call=>call.operation==="warehouse.list")!.input as {filters:unknown[]};expect(query.filters).toEqual([]);
});
it("Missing Warehouse runtime cannot inherit legacy approval or enter a Staff decision queue",async()=>{
 const f=fixture({...session,user:{...session.user,permissions:["WAREHOUSE_ISSUE","WAREHOUSE_VIEW"]}});
 f.services.approvalCoordinator=()=>({statusForSubject:async()=>{throw new Error("APPROVAL_RUNTIME_MISSING");}}) as never;
 const list=await(await f.run("/sm/warehouse/logs"))!.json();expect(list.data.logs[0]).toMatchObject({approvalStatus:"UNAVAILABLE",canApprove:false});
 const queue=await(await f.run("/sm/warehouse/pending-approval"))!.json();expect(queue.data.items).toEqual([]);
});

for(const type of ["pr","wov"])it(`legacy ${type} without canonical details remains visible without approval actions`,async()=>{
 const f=fixture({...session,user:{...session.user,roleName:"KD",permissions:["PR_VIEW","PR_CREATE","VENDOR_VIEW","VENDOR_CREATE"]}});
 f.services.vendorService.findDetail=async()=>({ticket:{wovId:"WOV-1",unitName:"Unit",submittedBy:null}}) as never;
 f.services.approvalCoordinator=()=>({statusForSubject:async()=>{throw new Error("APPROVAL_DOCUMENT_HAS_NO_ITEMS");}}) as never;
 for(const path of [`/sm/${type}`,`/sm/${type}/${type.toUpperCase()}-1`]){
  const response=await f.run(path),body=await response!.json();expect(response!.status).toBe(200);
  const row=Array.isArray(body.data)?body.data[0]:body.data;
  expect(row).toMatchObject({reqId:`${type.toUpperCase()}-1`,approvalStatus:"UNAVAILABLE",approvalRuntimeStatus:"MISSING",canApprove:false,canSubmit:false});
 }
 f.services.approvalCoordinator=()=>({statusForSubject:async()=>{throw new Error("APPROVAL_READ_FORBIDDEN");}}) as never;
 expect((await f.run(`/sm/${type}`))!.status).toBe(403);
});
