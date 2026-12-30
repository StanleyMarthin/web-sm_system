import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "bun:test";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { RedisClientType } from "redis";
import type { AuthUser } from "../../packages/contracts/src/auth/auth";
import { permissionCodes as permissions } from "../../packages/permissions/src";
import { createApiFetchHandler } from "../../apps/api/src/app";
import { getApiEnv, resetApiEnvForTests, type ApiEnv } from "../../apps/api/src/config/env";
import { MySqlAuthContextRepository } from "../../apps/api/src/repositories/auth-context/auth-context.repo";
import { MySqlAuditRepository } from "../../apps/api/src/repositories/audit/audit.repo";
import { MySqlPrRepository } from "../../apps/api/src/repositories/pr/pr.repo";
import { DefaultAuditService } from "../../apps/api/src/services/audit/audit.service";
import { DefaultAuthService } from "../../apps/api/src/services/auth/auth.service";
import { RedisSessionStore, type WebSession } from "../../apps/api/src/services/auth/session.service";
import { HttpSmLoginAdapter } from "../../apps/api/src/services/auth/sm-login.adapter";
import { ApprovalCoordinator } from "../../apps/api/src/services/approval/approval.service";
import { DefaultInventoryService } from "../../apps/api/src/services/inventory/inventory.service";
import { DefaultPrService } from "../../apps/api/src/services/pr/pr.service";
import { createPurchaseApprovalAdapters } from "../../apps/api/src/services/purchase/purchase-approval";
import { PurchaseService } from "../../apps/api/src/services/purchase/purchase.service";
import { localRuntimeEnv } from "../local/config";
import { withVerifiedServices } from "./local-services";
import { createOperationalFixture } from "./operational-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const keys = () => ({ operationKey: `http-auth:${randomUUID()}`, businessEventKey: `http-auth:${randomUUID()}` });
type Credential = { user: AuthUser; session: WebSession; browser: Record<string, string>; native: Record<string, string> };
type Envelope = { success: boolean; errorCode?: string; data: any };

async function createRestrictedActor(pool: Pool, label: string, codes: string[], divisionId: number,
  options: { web?: boolean; mobile?: boolean } = {}): Promise<AuthUser> {
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const id = `QA-HTTP-${label}-${suffix}`;
  const [role] = await pool.execute<ResultSetHeader>(
    "INSERT INTO sms_db.sm_role(role_name,description) VALUES (?,'Isolated HTTP acceptance fixture')", [`SYN_HTTP_${label}_${suffix}`]);
  await pool.execute(`INSERT INTO sms_db.sys_role_profiles(role_id,scope_basis,web_enabled,mobile_enabled)
    VALUES (?,'OWN_DIVISION',?,?)`, [role.insertId, options.web === false ? 0 : 1, options.mobile === false ? 0 : 1]);
  for (const code of codes) {
    const [granted] = await pool.execute<ResultSetHeader>(`INSERT INTO sms_db.sys_role_permissions(role_id,permission_id)
      SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code=?`, [role.insertId, code]);
    if (granted.affectedRows !== 1) throw new Error("SYNTHETIC_CANONICAL_PERMISSION_MISSING");
  }
  await pool.execute(`INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active)
    VALUES (?,?,'SYNTHETIC-NO-LOGIN',?,?,1)`, [id, `Synthetic ${label}`, role.insertId, divisionId]);
  const actor = await new MySqlAuthContextRepository(() => pool).findByEmployeeId(id);
  if (!actor) throw new Error("SYNTHETIC_HTTP_ACTOR_MISSING");
  expect(actor.permissions.sort()).toEqual([...codes].sort());
  return actor;
}

async function withHttpFixture(action: (fixture: {
  f: Awaited<ReturnType<typeof createOperationalFixture>>; pool: Pool; env: ApiEnv; baseUrl: string;
  inventory: DefaultInventoryService; purchase: PurchaseService; approvals: ApprovalCoordinator;
  credential(user: AuthUser): Promise<Credential>;
  request(path: string, headers?: Record<string, string>, body?: unknown): Promise<{ status: number; body: Envelope }>;
}) => Promise<void>) {
  await withVerifiedServices(async ({ pool, redis, config }) => {
    const scratch = await mkdtemp(join(tmpdir(), "sms-http-auth-"));
    const safeCwd = join(scratch, "isolated", "cwd");
    await mkdir(safeCwd, { recursive: true });
    const previousCwd = process.cwd();
    const localEnv = localRuntimeEnv(config);
    const previousEnv = Object.fromEntries(Object.keys(localEnv).map(key => [key, process.env[key]]));
    let server: ReturnType<typeof Bun.serve> | undefined;
    let store: RedisSessionStore | undefined;
    const sessions: WebSession[] = [];
    try {
      Object.assign(process.env, localEnv);
      resetApiEnvForTests();
      process.chdir(safeCwd);
      const env = getApiEnv();
      process.chdir(previousCwd);
      expect(env.DB_HOST).toBe("127.0.0.1");
      expect(env.DB_PORT).toBe(13306);
      expect(env.REDIS_HOST).toBe("127.0.0.1");
      expect(env.REDIS_PORT).toBe(16379);
      const f = await createOperationalFixture(pool);
      store = new RedisSessionStore(async () => redis as unknown as RedisClientType, env);
      const audit = new DefaultAuditService(new MySqlAuditRepository(() => pool, env));
      const auth = new DefaultAuthService(new HttpSmLoginAdapter(), new MySqlAuthContextRepository(() => pool), store, audit);
      const inventory = new DefaultInventoryService(pool, env);
      const purchase = new PurchaseService(pool, env);
      const approvals = new ApprovalCoordinator({ ...createPurchaseApprovalAdapters(env), ...inventory.approvalAdapters() }, pool, async () => redis, env);
      const handler = createApiFetchHandler({ authService: auth, inventoryService: inventory, purchaseService: purchase,
        approvalCoordinator: approvals, prService: new DefaultPrService(new MySqlPrRepository(() => pool, env), audit) });
      server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const sessionStore = store;
      await action({ f, pool, env, baseUrl, inventory, purchase, approvals,
        async credential(user) {
          const deviceId = `synthetic-http-${randomUUID()}`;
          const session = await sessionStore.createSession({ user, deviceId, refreshToken: randomUUID(),
            mobileSessionKey: `synthetic:${randomUUID()}`, userAgent: "SMSYSTEM isolated HTTP acceptance", ipAddress: "127.0.0.1" });
          sessions.push(session);
          const cookiePairs = sessionStore.buildLoginCookies(session).map(value => value.split(";")[0]!);
          const token = cookiePairs.find(value => value.startsWith("sm_session="))!.slice("sm_session=".length);
          return { user, session,
            browser: { cookie: cookiePairs.join("; "), origin: baseUrl, "x-csrf-token": session.csrfToken! },
            native: { authorization: `Bearer ${token}`, "x-sm-device-id": deviceId } };
        },
        async request(path, headers = {}, body) {
          const response = await fetch(`${baseUrl}${path}`, { method: body === undefined ? "GET" : "POST", redirect: "error",
            headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
            body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
          return { status: response.status, body: await response.json() as Envelope };
        },
      });
    } finally {
      if (process.cwd() !== previousCwd) process.chdir(previousCwd);
      if (server) await server.stop(true);
      try { for (const session of sessions) await store?.deleteSessionByKey(session.sessionKey); }
      finally {
        resetApiEnvForTests();
        for (const [key, value] of Object.entries(previousEnv)) {
          if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        await rm(scratch, { recursive: true });
      }
    }
  });
}

actual("TC29 HTTP: actual signed browser and device-bound native sessions reject forgery and device substitution", async () => {
  await withHttpFixture(async ({ f, credential, request }) => {
    const actor = await credential(f.actors.OP!);
    for (const path of ["/api/purchase", "/api/purchase/detail?section=vendors&id=missing", "/api/inventory/requests", "/api/approval/status?subjectType=PR&subjectId=missing", "/sm/pr"]) {
      expect((await request(path)).status).toBe(401);
    }
    const invalidCredentials: Record<string, string>[] = [
      { cookie: `sm_session=${actor.session.sessionKey}; sm_device_id=${actor.session.deviceId}` },
      { authorization: `Bearer ${actor.session.sessionKey}`, "x-sm-device-id": actor.session.deviceId },
      { ...actor.native, authorization: `${actor.native.authorization}tampered` },
      { ...actor.native, "x-sm-device-id": "different-device" },
      { ...actor.browser, cookie: actor.browser.cookie!.replace(actor.session.deviceId, "different-device") },
      { ...actor.browser, ...actor.native },
      { ...actor.browser, "x-sm-device-id":actor.session.deviceId,authorization:"" },
      { authorization:"", "x-sm-device-id":actor.session.deviceId },
    ];
    for (const headers of invalidCredentials) expect((await request("/api/auth/me", headers)).status).toBe(401);
    for (const headers of [actor.browser, actor.native]) {
      const response = await request("/api/auth/me", headers);
      expect(response.status).toBe(200);
      expect(response.body.data.user.employeeId).toBe(actor.user.employeeId);
    }
  });
});

actual("TC29 HTTP: canonical server permissions deny console, mutation and native access without business side effects", async () => {
  await withHttpFixture(async ({ f, pool, credential, request }) => {
    const user = await createRestrictedActor(pool, "NO_ACCESS", [], f.divisionId);
    const actor = await credential(user);
    for (const path of ["/api/purchase", "/api/purchase/detail?section=vendors&id=missing", "/api/inventory/balances", "/api/inventory/requests?scope=own", "/sm/pr"]) {
      const response = await request(path, actor.native);
      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
    }
    const id = randomUUID();
    const orderLine = { itemId: f.inventory.itemId, qty: "1", unitPrice: "1000", uom: "pcs", allocations: [] };
    const purchaseInputs = [
      {type:"wov.dispatch",assignmentItemId:id,sourceBalanceId:f.inventory.firstBalanceId,locationId:f.inventory.first.locationId,vendorCustodianPartyId:id,qty:"1"},
      {type:"wov.return",dispatchId:id,cycleItemId:id,locationId:f.inventory.first.locationId,qty:"1"},
      {type:"quotation.record",vendorId:id,quotationNumber:"SYNTHETIC-FORBIDDEN",quotedDate:"2026-11-30",currency:"IDR"},
      {type:"request.complete-price-check",prItemId:id,expectedVersion:1,notes:"Synthetic forbidden completion"},
      { type: "request.accept", subjectType: "PR", subjectId: id, expectedVersion: 1 },
      { type: "responsibility.set", employeeId: user.employeeId, scopeCodes: ["TOOLS"] },
      { type: "assignment.set", prItemId: id, employeeId: user.employeeId, role: "HUNTER" },
      { type: "sourcing.record", prItemId: id, vendorId: id, qty: "1", unitPrice: "1000", currency: "IDR" },
      { type: "vendor.save", code: `HTTP-${id}`, name: "Forbidden synthetic vendor", active: true },
      { type: "order.create", vendorId: id, currency: "IDR", method: "NORMAL", items: [orderLine] },
      { type: "order.revise", poId: id, expectedVersion: 1, reason: "Synthetic authorization check", items: [orderLine] },
      { type: "order.release", poId: id, expectedVersion: 1, approvalResultId: id },
      { type: "order.purchase", poId: id, expectedVersion: 1, purchasedAt: new Date().toISOString() },
      { type: "order.number", poId: id, poNumber: `HTTP-${id}` },
      { type: "shipment.track", shipmentId:"synthetic-shipment", expectedVersion:1,status:"ARRIVED",occurredAt:new Date().toISOString(),notes:"Synthetic tracking" },
    { type: "shipment.create", carrierName: "Synthetic carrier", trackingNumber: id, items: [{ poItemId: id, qty: "1" }] },
      { type: "receipt.create", poId: id, items: [{ poItemId: id, qty: "1", locationId: f.inventory.first.locationId,
        ownerPartyId: f.inventory.ownerPartyId, conditionCode: "GOOD" }] },
      { type: "receipt.inspect", grItemId: id, acceptedQty: "1", rejectedQty: "0" },
      { type: "handover.create", recipientEmployeeId: user.employeeId, items: [{ grItemId: id, qty: "1",
        locationId: f.inventory.first.locationId, custodianPartyId: f.inventory.ownerPartyId }] },
      { type: "return.create", reason: "Synthetic authorization check", items: [{ grItemId: id, qty: "1",
        sourceBalanceId: f.inventory.firstBalanceId, disposition: "ACCEPTED", resolution: "CREDIT" }] },
      { type: "wov.assign", wovId: id, vendorId: id, items: [{ wovItemId: id, qty: "1" }] },
      { type: "wov.release", assignmentId: id, expectedVersion: 1, approvalResultId: id },
      { type: "wov.cycle", assignmentId: id, cycleType: "INITIAL", items: [{ assignmentItemId: id, qty: "1" }] },
      { type: "wov.inspect", cycleItemId: id, acceptedQty: "1", rejectedQty: "0" },
    ];
    const inventoryInputs = [
      {action:"SAVE_ITEM_GROUP",code:"SYN",name:"Synthetic forbidden group",active:true},
      {action:"SAVE_ITEM_CATEGORY",code:"TOOLS",name:"Synthetic forbidden category",active:true},
      {action:"SET_ITEM_CLASSIFICATION",itemId:id,expectedVersion:1,groupId:null,categoryId:null},
      {action:"SAVE_ITEM_CONDITION",code:"SYN",name:"Synthetic forbidden condition",active:true,usable:false},
      {action:"MAP_ITEM_PANEL",itemId:id,masterPanelId:1,compatibilityType:"COMPATIBLE",verified:true},
      {action:"SET_ITEM_ALTERNATIVE",itemId:id,alternativeItemId:randomUUID(),active:true,notes:"Synthetic forbidden alternative"},
      {action:"SAVE_UOM",code:"SYN",name:"Synthetic forbidden UOM",dimension:"COUNT",decimalAllowed:true,active:true},
      {action:"SET_ITEM_UOM_CONVERSION",itemId:id,alternativeUomId:id,factor:"2.5"},
      {action:"CREATE_LOT",itemId:id,lotNumber:"Synthetic forbidden lot"},
      {action:"CONFIGURE_LOCATION_CAPACITY",locationId:f.inventory.first.locationId,expectedVersion:1,capacityMethod:"MANUAL",manualOccupancy:"FULL",notes:"Synthetic forbidden capacity change"},
      {action:"UPDATE_REQUEST_SEARCH",requestItemId:id,expectedVersion:1,status:"FOUND",notes:"Synthetic forbidden search update"},
      {action:"REALLOCATE_RESERVATION",reservationId:id,targetRequestItemId:id,quantity:"1",notes:"Synthetic forbidden reallocation"},
      {action:"INVESTIGATE_INCIDENT",incidentId:id,expectedVersion:1,status:"INVESTIGATING",notes:"Synthetic forbidden investigation"},
      {action:"SETTLE_REPLACEMENT",transferId:id,originalMovementItemId:id,replacementMovementItemId:id,quantity:"1",notes:"Synthetic forbidden settlement"},
      { action: "CONSUME_MATERIAL", materialIssueId: id, sourceBalanceId: f.inventory.firstBalanceId, quantity: "1" },
      { action: "RETURN_MATERIAL", materialIssueId: id, sourceBalanceId: f.inventory.firstBalanceId, quantity: "1", destination: f.inventory.second },
      { action: "PROPOSE_SUBSTITUTION", requestItemId: id, expectedVersion: 1, alternativeItemId: f.inventory.itemId,
        quantity: "1", notes: "Synthetic authorization check" },
      { action: "DECIDE_SUBSTITUTION", substitutionApprovalId: id, expectedVersion: 1, decision: "APPROVED" },
      { action: "REQUEST_POLICY", itemId: f.inventory.itemId, policy: { version: 1, needType: "STANDARD",
        category: "SPARE_PART", purposes: ["MATERIAL"], requesterRoles: ["MEMBER"] } },
      { action: "REQUEST", carId: f.carId, items: [{ itemId: f.inventory.itemId, quantity: "1", purpose: "MATERIAL" }] },
      { action: "REVISE_REQUEST", requestItemId: id, expectedVersion: 1, quantity: "1", reason: "Synthetic authorization check" },
      { action: "RESERVE", balanceId: f.inventory.firstBalanceId, requestItemId: id, quantity: "1" },
      { action: "RELEASE_RESERVATION", reservationId: id },
      { action: "FULFILL", requestItemId: id, expectedVersion: 1, sourceBalanceId: f.inventory.firstBalanceId,
        destination: f.inventory.second, quantity: "1" },
      { action: "RETURN_LOAN", loanId: id, sourceBalanceId: f.inventory.firstBalanceId, destination: f.inventory.second, quantity: "1" },
      { action: "TRANSFER_LOAN_CUSTODY", loanId: id, sourceBalanceId: f.inventory.firstBalanceId,
        destination: f.inventory.second, quantity: "1", newBorrowerId: user.employeeId },
      { action: "POST", movementType: "TRANSFER", items: [{ itemId: f.inventory.itemId, quantity: "1",
        sourceBalanceId: f.inventory.firstBalanceId, destination: f.inventory.second }], reason: "Synthetic authorization check" },
      { action: "REVERSE", movementId: id, reason: "Synthetic authorization check" },
      { action: "STOCK_CARD", carId: f.carId, label: "Synthetic card", items: [{ itemId: f.inventory.itemId }] },
      { action: "COUNT", balanceId: f.inventory.firstBalanceId, quantity: "1", presence: true,
        countedAt: new Date().toISOString(), expectedVersion: "1" },
      { action: "ADJUST_COUNT", countId: id, reason: "Synthetic authorization check" },
      { action: "INCIDENT", balanceId: f.inventory.firstBalanceId, incidentType: "DAMAGE", quantity: "1", notes: "Synthetic check" },
      { action: "REPLENISHMENT_POLICY", itemId: f.inventory.itemId, locationId: f.inventory.first.locationId,
        minimumQuantity: "1", targetQuantity: "2" },
      { action: "ASSEMBLE", parentInventoryItemId: id, componentInventoryItemId: randomUUID() },
      { action: "SET_ASSEMBLY_COMPONENT", parentItemId: f.inventory.itemId, componentItemId: id, quantity: "2" },
      { action: "MOVE_ASSEMBLY", parentInventoryItemId: id, destinationLocationId: f.inventory.second.locationId,
        reason: "Synthetic authorization check" },
      { action: "FULFILL_ASSEMBLY", parentInventoryItemId: id, requestItemId: randomUUID(), expectedVersion: 1,
        destinationLocationId: f.inventory.second.locationId, custodianPartyId: f.inventory.ownerPartyId },
      { action: "RETURN_ASSEMBLY", parentInventoryItemId: id, destinationLocationId: f.inventory.first.locationId },
    ];
    const commands = [
      ...purchaseInputs.map(command => ({ path: "/api/purchase/commands", command: { ...keys(), ...command } })),
      ...inventoryInputs.map(command => ({ path: "/api/inventory/commands", command: { ...keys(), ...command } })),
    ];
    for (const { path, command } of commands) {
      const response = await request(path, actor.native, command);
      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
      const [operations] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?", [command.operationKey]);
      expect(operations.length).toBe(0);
    }
  });
});

actual("TC29 HTTP: browser CSRF guard denies missing tokens while authorized native and browser commands remain usable", async () => {
  await withHttpFixture(async ({ f, pool, credential, request }) => {
    const user = await createRestrictedActor(pool, "VENDOR_EDITOR", [permissions.purchaseVendorManage], f.divisionId);
    const actor = await credential(user);
    const command = { ...keys(), type: "vendor.save", code: `HTTP-${randomUUID()}`, name: "Synthetic HTTP vendor", active: true };
    const { "x-csrf-token": _csrf, ...missingCsrf } = actor.browser;
    const denied = await request("/api/purchase/commands", missingCsrf, command);
    expect(denied.status).toBe(403);
    expect(denied.body.errorCode).toBe("INVALID_CSRF_TOKEN");
    const saved = await request("/api/purchase/commands", actor.browser, command);
    expect(saved.status).toBe(200);
    expect(saved.body.data.status).toBe("ACTIVE");
    const retry = await request("/api/purchase/commands", actor.native, command);
    expect(retry.status).toBe(200);
    expect(retry.body.data.id).toBe(saved.body.data.id);
    const [rows] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_vendors WHERE vendor_code=?", [command.code]);
    expect(rows.length).toBe(1);
  });
});

actual("Purchase detail HTTP route exposes canonical vendor profile only after signed-session authorization",async()=>{
 await withHttpFixture(async({f,pool,credential,request})=>{
  const user=await createRestrictedActor(pool,"DETAIL_READER",["PURCHASE_VIEW","PURCHASE_VENDOR_MANAGE"],f.divisionId),actor=await credential(user);
  const saved=await request("/api/purchase/commands",actor.native,{...keys(),type:"vendor.save",code:`DETAIL-${randomUUID()}`,name:"Synthetic HTTP detail vendor",active:true,contactPhone:"Synthetic phone"});expect(saved.status).toBe(200);
  const detail=await request(`/api/purchase/detail?section=vendors&id=${saved.body.data.id}`,actor.native);expect(detail.status).toBe(200);expect(detail.body.data.header).toMatchObject({vendor:"Synthetic HTTP detail vendor",contactPhone:"Synthetic phone"});
 });
});

actual("TC29 HTTP: native actor comes from the signed session, never query or payload userId", async () => {
  await withHttpFixture(async ({ f, credential, request }) => {
    const actor = await credential(f.actors.OP!);
    const pr = await f.create();
    for (const domain of ["pr", "wov", "warehouse"]) {
      const query = await request(`/sm/${domain}?userId=${encodeURIComponent(f.actors.KD!.employeeId)}`, actor.native);
      expect(query.status).toBe(403);
      expect(query.body.errorCode).toBe("ACTOR_MISMATCH");
      const payload = await request(`/sm/${domain}`, actor.native,
        { action: "submit", reqId: pr.prId, userId: f.actors.KD!.employeeId });
      expect(payload.status).toBe(403);
      expect(payload.body.errorCode).toBe("ACTOR_MISMATCH");
    }
    const own = await request(`/sm/pr/${pr.prId}?userId=${encodeURIComponent(actor.user.employeeId)}`, actor.native);
    expect(own.status).toBe(200);
    expect(own.body.success).toBe(true);
    const official = await request("/api/approval/runs/start", actor.native, { subjectType: "PR", subjectId: pr.prId });
    expect(official.status).toBe(403);
    expect(official.body.errorCode).toBe("APPROVAL_SUBMIT_FORBIDDEN");
  });
});

actual("TC30 HTTP: Hunter assignment does not grant unrelated unit access or commercial/assignment authority", async () => {
  await withHttpFixture(async ({ f, pool, credential, request }) => {
    const [division] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('Synthetic restricted Hunter',?)", [`H${randomUUID().slice(0, 8)}`]);
    const hunter = await createRestrictedActor(pool, "HUNTER", [permissions.prView, permissions.purchaseSource, permissions.warehouseRequest], division.insertId);
    const actor = await credential(hunter);
    const pr = await f.create();
    const [lines] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?", [pr.prId]);
    await pool.execute(`INSERT INTO sms_purchase.pur_pr_assignments(id,pr_item_id,employee_id,assignment_role,assigned_by,started_at)
      VALUES (?,?,?,'HUNTER',?,UTC_TIMESTAMP(3))`, [randomUUID(), lines[0]!.id, hunter.employeeId, f.actors.KD_PURCHASE!.employeeId]);
    const status = await request(`/api/approval/status?subjectType=PR&subjectId=${pr.prId}`, actor.native);
    expect(status.status).toBe(403);
    expect(status.body.errorCode).toBe("APPROVAL_SCOPE_FORBIDDEN");
    const warehouse = await request("/api/inventory/commands", actor.native,
      { ...keys(), action: "REQUEST", carId: f.carId, items: [{ itemId: f.inventory.itemId, quantity: "1", purpose: "MATERIAL" }] });
    expect(warehouse.status).toBe(403);
    expect(warehouse.body.errorCode).toBe("INVENTORY_UNIT_SCOPE_DENIED");
    for (const command of [
      { ...keys(), type: "assignment.set", prItemId: lines[0]!.id, employeeId: hunter.employeeId, role: "ADMIN" },
      { ...keys(), type: "order.create", vendorId: randomUUID(), currency: "IDR", method: "NORMAL", items: [{ itemId: f.inventory.itemId, qty: "1", unitPrice: "1000", uom: "pcs", allocations: [] }] },
    ]) {
      const denied = await request("/api/purchase/commands", actor.native, command);
      expect(denied.status).toBe(403);
      expect(denied.body.errorCode).toBe("FORBIDDEN");
    }
  });
});

actual("TC30 HTTP: requester can monitor own canonical request without Warehouse console or another requester's data", async () => {
  await withHttpFixture(async ({ f, pool, inventory, credential, request }) => {
    const own = await inventory.execute({ ...keys(), action: "REQUEST", carId: f.carId,
      items: [{ itemId: f.inventory.itemId, quantity: "1", purpose: "MATERIAL" }] }, f.actors.OP!);
    const other = await inventory.execute({ ...keys(), action: "REQUEST", carId: f.carId,
      items: [{ itemId: f.inventory.itemId, quantity: "1", purpose: "MATERIAL" }] }, f.actors.KD!);
    const user = await createRestrictedActor(pool, "REQUESTER", [permissions.warehouseRequest], f.divisionId);
    await pool.execute("UPDATE sms_warehouse.wh_transactions SET requester_id=?,employee_id=? WHERE id=?", [user.employeeId, user.employeeId, own.id]);
    const actor = await credential(user);
    const response = await request("/api/inventory/requests?scope=own", actor.native);
    expect(response.status).toBe(200);
    expect(response.body.data.rows.map((row: { id: string }) => row.id)).toContain(own.id);
    expect(response.body.data.rows.some((row: { id: string }) => row.id === other.id)).toBe(false);
    expect(response.body.data.references.positions.length).toBe(0);
    expect(response.body.data.references.parties.length).toBe(0);
    expect((await request("/api/inventory/balances", actor.native)).status).toBe(403);
  });
});

actual("TC30 HTTP: sourcing denies an unrelated Hunter but permits an authorized colleague across responsibility scopes", async () => {
  await withHttpFixture(async ({ f, pool, approvals, purchase, credential, request }) => {
    const pr = await f.create();
    const reference = { subjectType: "PR" as const, subjectId: pr.prId };
    const run = await approvals.start(reference, f.actors.KD!);
    await approvals.decide(run.runKey, f.actors.KP!, "APPROVED");
    await approvals.decide(run.runKey, f.actors.PM!, "APPROVED");
    await purchase.execute(f.actors.KD_PURCHASE!, { ...keys(), type: "request.accept", ...reference, expectedVersion: 1 });
    const [lines] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_purchase.pur_pr_items WHERE pr_id=?", [pr.prId]);
    const vendorId = randomUUID();
    await pool.execute(`INSERT INTO sms_purchase.pur_vendors(id,vendor_code,vendor_name,vendor_type,is_active)
      VALUES (?,?,'Synthetic scope vendor','SUPPLIER',1)`, [vendorId, `HTTP-${vendorId}`]);
    const [division] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_divisi(name,code) VALUES ('Synthetic sourcing scope',?)", [`S${randomUUID().slice(0, 8)}`]);
    const restricted = await createRestrictedActor(pool, "RESTRICTED_HUNTER", [permissions.prView, permissions.purchaseSource], division.insertId);
    const allowed = await createRestrictedActor(pool, "PURCHASE_HELPER", [permissions.purchaseView, permissions.purchaseSource], division.insertId);
    await pool.execute(`INSERT INTO sms_purchase.pur_employee_responsibilities(id,employee_id,scope_code,assigned_by,started_at)
      VALUES (?,?,'TOOLS',?,UTC_TIMESTAMP(3))`, [randomUUID(), allowed.employeeId, f.actors.KD_PURCHASE!.employeeId]);
    const input = { type: "sourcing.record", prItemId: String(lines[0]!.id), vendorId,
      itemId: f.inventory.itemId, qty: "1", unitPrice: "1000", currency: "IDR", notes: null };
    const deniedCommand = { ...keys(), ...input };
    const denied = await request("/api/purchase/commands", (await credential(restricted)).native, deniedCommand);
    expect(denied.status).toBe(403);
    expect(denied.body.errorCode).toBe("APPROVAL_SCOPE_FORBIDDEN");
    const [deniedOperations] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?", [deniedCommand.operationKey]);
    expect(deniedOperations.length).toBe(0);
    const saved = await request("/api/purchase/commands", (await credential(allowed)).native, { ...keys(), ...input });
    expect(saved.status).toBe(200);
    expect(saved.body.data.status).toBe("RECORDED");
    const [sources] = await pool.query<RowDataPacket[]>("SELECT sourced_by FROM sms_purchase.pur_pr_sourcing WHERE pr_item_id=?", [lines[0]!.id]);
    expect(sources.map(row => row.sourced_by)).toEqual([allowed.employeeId]);
  });
});

actual("TC29 HTTP: platform flags deny Web for mobile-only roles and deny native tokens for Web-only roles", async () => {
  await withHttpFixture(async ({ f, pool, credential, request }) => {
    const mobileOnly = await credential(await createRestrictedActor(pool, "MOBILE_ONLY", [permissions.warehouseRequest], f.divisionId, { web: false }));
    expect((await request("/api/inventory/requests?scope=own", mobileOnly.browser)).status).toBe(403);
    expect((await request("/api/inventory/requests?scope=own", mobileOnly.native)).status).toBe(200);
    const webOnly = await credential(await createRestrictedActor(pool, "WEB_ONLY", [permissions.warehouseRequest], f.divisionId, { mobile: false }));
    expect((await request("/api/inventory/requests?scope=own", webOnly.native)).status).toBe(401);
    expect((await request("/api/inventory/requests?scope=own", webOnly.browser)).status).toBe(200);
  });
});

actual("APP-12 Python bridge: actual Bun/MySQL request preserves authenticated actor and stable retry identity", async () => {
  await withHttpFixture(async ({ f, pool, baseUrl, credential }) => {
    const actor = await credential(f.actors.OP!);
    const command = { ...keys(), action: "REQUEST", carId: f.carId,
      items: [{ itemId: f.inventory.itemId, quantity: "1", purpose: "MATERIAL" }] };
    const script = `import asyncio, json, runpy, sys
sys.dont_write_bytecode = True
config = json.load(sys.stdin)
helper = runpy.run_path(config["helper"])
app = helper["adapter"]["create_app"](config["origin"])
async def main():
    results = []
    forged = {**config["body"], "userId": config["forgedActor"]}
    for headers, body in [({}, config["body"]), (config["headers"], forged), (config["headers"], config["body"]), (config["headers"], config["body"])]:
        status, content = await helper["asgi_request"](app, "POST", "/sm/warehouse", headers, json.dumps(body).encode())
        results.append({"status": status, "body": json.loads(content)})
    status, content = await helper["asgi_request"](app, "GET", "/sm/warehouse/canonical-workspace?scope=own&limit=100", config["headers"])
    results.append({"status": status, "body": json.loads(content)})
    print(json.dumps(results))
asyncio.run(main())`;
    const result = await new Promise<{ stdout: string; stderr: string; exitCode: number | null }>((fulfill, reject) => {
      const child = spawn(process.env.SMS_ACCEPTANCE_PYTHON ?? resolve(import.meta.dir, "../../../be_sms/sm_login/.venv/bin/python"), ["-c", script], {
        stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", SMS_ISOLATED_DEV: "true" },
      });
      let stdout = "", stderr = "";
      child.stdout.on("data", (data: Buffer) => { stdout += data.toString(); });
      child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
      child.once("error", reject);
      child.once("close", exitCode => fulfill({ stdout, stderr, exitCode }));
      child.stdin.end(JSON.stringify({ helper: resolve(import.meta.dir, "python_adapter_runtime_test.py"), origin: baseUrl,
        headers: { ...actor.native, "content-type": "application/json", "idempotency-key": command.operationKey },
        body: { action: "canonical-command", command }, forgedActor: f.actors.KD!.employeeId }));
    });
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const results = JSON.parse(result.stdout) as Array<{ status: number; body: Envelope }>;
    expect(results.map(result => result.status)).toEqual([401, 403, 200, 200, 200]);
    const id = results[2]!.body.data.id;
    expect(results[3]!.body.data.id).toBe(id);
    expect(results[4]!.body.data.rows.some((row: { id: string }) => row.id === id)).toBe(true);
    const [requests] = await pool.query<RowDataPacket[]>("SELECT requester_id,employee_id FROM sms_warehouse.wh_transactions WHERE id=?", [id]);
    expect(requests.length).toBe(1);
    expect(requests[0]!.requester_id).toBe(actor.user.employeeId);
    expect(requests[0]!.employee_id).toBe(actor.user.employeeId);
    const [details] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_warehouse.wh_transaction_items WHERE transaction_id=?", [id]);
    expect(details.length).toBe(1);
    const [operations] = await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?", [command.operationKey]);
    expect(operations.length).toBe(1);
  });
});
