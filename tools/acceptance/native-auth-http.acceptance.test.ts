import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import type { RowDataPacket } from "mysql2/promise";
import type { RedisClientType } from "redis";
import { createApiFetchHandler } from "../../apps/api/src/app";
import { getApiEnv, resetApiEnvForTests } from "../../apps/api/src/config/env";
import { MySqlAuditRepository } from "../../apps/api/src/repositories/audit/audit.repo";
import { MySqlAuthContextRepository } from "../../apps/api/src/repositories/auth-context/auth-context.repo";
import { MySqlWarehouseRepository } from "../../apps/api/src/repositories/warehouse/warehouse.repo";
import { DefaultAuditService } from "../../apps/api/src/services/audit/audit.service";
import { DefaultAuthService } from "../../apps/api/src/services/auth/auth.service";
import { RedisSessionStore } from "../../apps/api/src/services/auth/session.service";
import { HttpSmLoginAdapter } from "../../apps/api/src/services/auth/sm-login.adapter";
import { ApprovalCoordinator } from "../../apps/api/src/services/approval/approval.service";
import { DefaultInventoryService } from "../../apps/api/src/services/inventory/inventory.service";
import { DefaultWarehouseService } from "../../apps/api/src/services/warehouse/warehouse.service";
import { storeUploadTicket } from "../../apps/api/src/security/upload-ticket";
import { localRuntimeEnv } from "../local/config";
import { withVerifiedServices } from "./local-services";
import { createOperationalFixture } from "./operational-fixture";
import { createInventoryFixture } from "./inventory-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
type Envelope = { success?: boolean; errorCode?: string; data?: Record<string, unknown> };
type NativeTokens = { token: string; refreshToken: string; legacyToken: string; user: { employeeId: string } };

actual("native real HTTP: attested login, canonical multi-item retry, forced replacement, refresh race and logout preserve one actor", async () => {
  await withVerifiedServices(async ({ pool, redis, config }) => {
    expect(config.serverUuid).toBe("b96413a1-edd0-11f1-b28c-3a033cba0079");
    const scratch = await mkdtemp(join(tmpdir(), "sms-native-auth-"));
    const safeCwd = join(scratch, "isolated", "cwd");
    await mkdir(safeCwd, { recursive: true });
    const originalCwd = process.cwd();
    const localEnv = { ...localRuntimeEnv(config), SM_LOGIN_BASE_URL: "http://127.0.0.1:13807",
      R2_PUBLIC_URL: "https://synthetic-native-assets.invalid", LOGIN_RATE_LIMIT_MAX: "100" };
    const previousEnv = Object.fromEntries(Object.keys(localEnv).map(key => [key, process.env[key]]));
    const keyName = "eddsa:public_key";
    const previousPublicKey = await redis.get(keyName);
    let server: ReturnType<typeof Bun.serve> | undefined;
    let store: RedisSessionStore | undefined;
    let employeeId: string | undefined;
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    try {
      Object.assign(process.env, localEnv);
      resetApiEnvForTests();
      process.chdir(safeCwd);
      const env = getApiEnv();
      process.chdir(originalCwd);
      expect(env.DB_HOST).toBe("127.0.0.1");
      expect(env.DB_PORT).toBe(13306);
      expect(env.REDIS_PORT).toBe(16379);
      const fixture = await createOperationalFixture(pool);
      employeeId = fixture.actors.OP!.employeeId;
      const password = `Synthetic-only-${randomUUID()}`;
      await pool.execute("UPDATE sms_db.sm_employee SET password_hash=? WHERE employee_id=?",
        [await Bun.password.hash(password, { algorithm: "bcrypt", cost: 4 }), employeeId]);
      const secondSku = await createInventoryFixture(pool, "2.000000");
      await pool.execute("UPDATE sms_warehouse.wh_item_master SET request_approval_policy=? WHERE id IN (?,?)", [
        JSON.stringify({ version: 1, needType: "ROUTINE", category: "SPARE_PART",
          purposes: ["INSTALL", "STORE"], requesterRoles: ["MEMBER", "KD", "KP", "QA", "PM", "WAREHOUSE_HEAD"] }),
        fixture.inventory.itemId, secondSku.itemId,
      ]);
      await redis.set(keyName, publicPem);
      store = new RedisSessionStore(async () => redis as unknown as RedisClientType, env);
      const audit = new DefaultAuditService(new MySqlAuditRepository(() => pool, env));
      const adapter = new HttpSmLoginAdapter(() => env);
      const auth = new DefaultAuthService(adapter, new MySqlAuthContextRepository(() => pool), store, audit);
      const inventory = new DefaultInventoryService(pool, env);
      const approvals = new ApprovalCoordinator(inventory.approvalAdapters(), pool, async () => redis, env);
      const warehouse = new DefaultWarehouseService(new MySqlWarehouseRepository(pool, env), audit);
      server = Bun.serve({ hostname: "127.0.0.1", port: 0,
        fetch: createApiFetchHandler({ authService: auth, inventoryService: inventory, approvalCoordinator: approvals,
          warehouseService: warehouse }) });
      const origin = `http://127.0.0.1:${server.port}`;
      const syntheticIp = `fd00:${randomUUID().replaceAll("-", "").match(/.{4}/gu)!.slice(0, 7).join(":")}`;
      const firstDevice = `synthetic-native-${randomUUID()}`;
      const secondDevice = `synthetic-native-${randomUUID()}`;
      const attestation = (deviceId: string, expired = false) => {
        const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT" })).toString("base64url");
        const payload = Buffer.from(JSON.stringify({ sub: deviceId, scope: ["login"],
          exp: Math.floor(Date.now() / 1000) + (expired ? -60 : 300) })).toString("base64url");
        const input = `${header}.${payload}`;
        return `${input}.${sign(null, Buffer.from(input), privateKey).toString("base64url")}`;
      };
      const request = async (path: string, body?: unknown, token?: string, deviceId?: string, retry = 0): Promise<{ status: number; body: Envelope }> => {
        const response = await fetch(origin + path, { method: body === undefined ? "GET" : "POST", redirect: "error",
          headers: { "x-forwarded-for": syntheticIp, ...(body === undefined ? {} : { "content-type": "application/json" }),
            ...(token ? { authorization: `Bearer ${token}` } : {}), ...(deviceId ? { "x-sm-device-id": deviceId } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
        const payload = await response.json() as Envelope;
        if (path === "/auth/refresh" && response.status === 503 && payload.errorCode === "AUTH_SESSION_BUSY" && retry < 3) {
          await new Promise(resolve => setTimeout(resolve, 100));
          return request(path, body, token, deviceId, retry + 1);
        }
        return { status: response.status, body: payload };
      };
      const login = (deviceId: string, token = attestation(deviceId), force = false) =>
        request("/auth/login", { employeeId, password, deviceId, force }, token, deviceId);
      const deviceCount = async () => Number((await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) n FROM sms_db.sm_user_devices WHERE employee_id=?", [employeeId]))[0][0]!.n);

      expect(await deviceCount()).toBe(0);
      for (const [token, errorCode] of [["malformed-attestation", "INVALID_TOKEN"],
        [attestation(firstDevice, true), "TOKEN_EXPIRED"], [attestation(secondDevice), "DEVICE_MISMATCH"]]) {
        const invalid = await login(firstDevice, token);
        expect(invalid.status).toBe(401);
        expect(invalid.body.errorCode).toBe(errorCode);
        expect(await deviceCount()).toBe(0);
        expect(await redis.get(`session:${employeeId}`)).toBe(null);
      }

      const loggedIn = await login(firstDevice);
      expect(loggedIn.status).toBe(200);
      const first = loggedIn.body.data as unknown as NativeTokens;
      expect(typeof first?.token === "string" && /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(first.token)).toBe(true);
      expect(first.legacyToken === `session:${employeeId}`).toBe(true);
      expect(first.user.employeeId).toBe(employeeId);
      expect(typeof first.refreshToken === "string" && first.refreshToken.length >= 32).toBe(true);
      expect(await deviceCount()).toBe(1);
      const me = await request("/api/auth/me", undefined, first.token, firstDevice);
      expect(me.status).toBe(200);
      expect((me.body.data?.user as { employeeId?: string }).employeeId).toBe(employeeId);
      expect((await request("/api/auth/me", undefined, first.legacyToken, firstDevice)).status).toBe(401);
      expect((await request("/api/auth/me", undefined, first.token, secondDevice)).status).toBe(401);

      const lock = await pool.getConnection();
      try {
        await lock.query("SELECT GET_LOCK(SHA2(CONCAT('smsystem-auth:', ?),256),0)", [employeeId.toUpperCase()]);
        const blocked = await Promise.all(Array.from({ length: 25 }, () => login(secondDevice)));
        expect(blocked.every(result => result.status === 503 && result.body.errorCode === "AUTH_SESSION_BUSY")).toBe(true);
        expect(await deviceCount()).toBe(1);
        expect(Boolean(await redis.get(`refresh:${first.refreshToken}`))).toBe(true);
      } finally {
        await lock.query("SELECT RELEASE_LOCK(SHA2(CONCAT('smsystem-auth:', ?),256))", [employeeId.toUpperCase()]);
        lock.release();
      }

      const operationKey = `native-http:${randomUUID()}`, businessEventKey = `native-http:${randomUUID()}`;
      const command = { action: "REQUEST", operationKey, businessEventKey, carId: fixture.carId,
        items: [{ itemId: fixture.inventory.itemId, quantity: "1.000001", purpose: "INSTALL" },
          { itemId: secondSku.itemId, quantity: "2.000000", purpose: "STORE" }] };
      const create = await request("/sm/warehouse", { action: "canonical-command", command }, first.token, firstDevice);
      expect(create.status).toBe(200);
      expect(create.body.success).toBe(true);
      expect(create.body.data?.approvalStartError).toBe(undefined);
      const requestId = String(create.body.data?.id);
      expect(requestId.length).toBe(36);
      const retry = await request("/sm/warehouse", { action: "canonical-command", command }, first.token, firstDevice);
      expect(retry.status).toBe(200);
      expect(retry.body.data?.id).toBe(requestId);
      const [headers] = await pool.query<RowDataPacket[]>(
        "SELECT requester_id,employee_id FROM sms_warehouse.wh_transactions WHERE id=?", [requestId]);
      expect(headers.length).toBe(1);
      expect(headers[0]!.requester_id).toBe(employeeId);
      expect(headers[0]!.employee_id).toBe(employeeId);
      const [details] = await pool.query<RowDataPacket[]>(
        "SELECT item_id,purpose,CAST(original_qty AS CHAR) qty FROM sms_warehouse.wh_transaction_items WHERE transaction_id=? ORDER BY purpose", [requestId]);
      expect(details.map(row => ({ itemId: row.item_id, purpose: row.purpose, quantity: row.qty }))).toEqual([
        { itemId: fixture.inventory.itemId, purpose: "INSTALL", quantity: "1.000001" },
        { itemId: secondSku.itemId, purpose: "STORE", quantity: "2.000000" },
      ]);
      const [operations] = await pool.query<RowDataPacket[]>(
        "SELECT actor_employee_id FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [businessEventKey]);
      expect(operations.length).toBe(1);
      expect(operations[0]!.actor_employee_id).toBe(employeeId);

      const nonce = randomUUID(), objectKey = `WAREHOUSE_REQUEST/${nonce}/synthetic.jpg`;
      const photoUrl = `${env.R2_PUBLIC_URL}/${objectKey}`;
      await storeUploadTicket({ nonce, objectKey, employeeId });
      const storageBody = { action: "create", operationKey: `native-storage:${randomUUID()}`,
        businessEventKey: `native-storage:${randomUUID()}`, carId: fixture.carId,
        transactionType: "PENYIMPANAN", itemCategory: "SPARE_PART", itemMasterId: fixture.inventory.itemId,
        itemName: "Synthetic storage request", qty: 1, uom: "pcs", photoUrls: [photoUrl], itemCondition: "GOOD" };
      const storage = await request("/sm/warehouse", storageBody, first.token, firstDevice);
      expect(storage.body.errorCode).toBe(undefined);
      expect(storage.status).toBe(201);
      const storageId = String(storage.body.data?.transactionId);
      const [storedHeaders] = await pool.query<RowDataPacket[]>(
        "SELECT t.transaction_type,t.item_condition,t.photo_urls,d.purpose FROM sms_warehouse.wh_transactions t JOIN sms_warehouse.wh_transaction_items d ON d.transaction_id=t.id WHERE t.id=?", [storageId]);
      expect(storedHeaders.length).toBe(1);
      expect(storedHeaders[0]!.transaction_type).toBe("PENYIMPANAN");
      expect(storedHeaders[0]!.purpose).toBe("STORE");
      expect(storedHeaders[0]!.item_condition).toBe("GOOD");
      const photos = typeof storedHeaders[0]!.photo_urls === "string"
        ? JSON.parse(storedHeaders[0]!.photo_urls) : storedHeaders[0]!.photo_urls;
      expect(photos).toEqual([photoUrl]);
      const storageRetry = await request("/sm/warehouse", storageBody, first.token, firstDevice);
      expect(storageRetry.status).toBe(201);
      expect(storageRetry.body.data?.transactionId).toBe(storageId);

      const conflict = await login(secondDevice);
      expect(conflict.status).toBe(409);
      expect(conflict.body.errorCode).toBe("ACTIVE_SESSION_EXISTS");
      expect(Boolean(await redis.get(`refresh:${first.refreshToken}`))).toBe(true);
      expect((await request("/api/auth/me", undefined, first.token, firstDevice)).status).toBe(200);

      const replaced = await login(secondDevice, attestation(secondDevice), true);
      expect(replaced.status).toBe(200);
      const second = replaced.body.data as unknown as NativeTokens;
      expect(second.user.employeeId).toBe(employeeId);
      expect(await redis.get(`refresh:${first.refreshToken}`)).toBe(null);
      expect((await request("/api/auth/me", undefined, first.token, firstDevice)).status).toBe(401);
      expect((await request("/auth/refresh", { refreshToken: first.refreshToken, deviceId: firstDevice })).status).toBe(401);
      expect((await request("/auth/logout", {}, first.token, firstDevice)).status).toBe(401);
      expect(Boolean(await redis.get(`refresh:${second.refreshToken}`))).toBe(true);
      expect((await request("/api/auth/me", undefined, second.token, secondDevice)).status).toBe(200);

      const refreshes = await Promise.all(Array.from({ length: 2 }, () => request("/auth/refresh", {
        refreshToken: second.refreshToken, deviceId: secondDevice,
      }, second.token, secondDevice)));
      expect(refreshes.filter(response => response.status === 200).length).toBe(1);
      const loser = refreshes.find(response => response.status !== 200)!;
      expect(loser.status === 401 || loser.status === 503 && loser.body.errorCode === "AUTH_SESSION_BUSY").toBe(true);
      const refreshed = refreshes.find(response => response.status === 200)!.body.data as unknown as NativeTokens;
      expect(refreshed.user.employeeId).toBe(employeeId);
      expect(await redis.get(`refresh:${second.refreshToken}`)).toBe(null);
      expect((await request("/auth/refresh", { refreshToken: second.refreshToken, deviceId: secondDevice })).status).toBe(401);
      expect(Boolean(await redis.get(`refresh:${refreshed.refreshToken}`))).toBe(true);
      expect((await request("/api/auth/me", undefined, refreshed.token, secondDevice)).status).toBe(200);
      const logout = await request("/auth/logout", {}, refreshed.token, secondDevice);
      expect(logout.status).toBe(200);
      expect(logout.body.success).toBe(true);
      expect(await redis.get(`refresh:${refreshed.refreshToken}`)).toBe(null);
      expect(await redis.get(`session:${employeeId}`)).toBe(null);
      expect((await request("/api/auth/me", undefined, refreshed.token, secondDevice)).status).toBe(401);

      const webLogin = await fetch(origin + "/api/auth/login", { method: "POST", headers: {
        "content-type": "application/json", origin: "http://127.0.0.1:13000", "x-forwarded-for": syntheticIp,
        cookie: `sm_device_id=web-${randomUUID()}`,
      }, body: JSON.stringify({ employeeId, password, force: true }) });
      expect(webLogin.status).toBe(200);
      const webCookies = webLogin.headers.getSetCookie().map(value => value.split(";")[0]!);
      const csrf = decodeURIComponent(webCookies.find(value => value.startsWith("sm_csrf="))!.slice("sm_csrf=".length));
      const webRefresh = decodeURIComponent(webCookies.find(value => value.startsWith("sm_refresh="))!.slice("sm_refresh=".length));
      expect(Boolean(await redis.get(`refresh:${webRefresh}`))).toBe(true);
      const webLogout = await fetch(origin + "/api/auth/logout", { method: "POST", headers: {
        origin: "http://127.0.0.1:13000", cookie: webCookies.join("; "), "x-csrf-token": csrf,
      } });
      expect(webLogout.status).toBe(204);
      expect(await redis.get(`refresh:${webRefresh}`)).toBe(null);
      expect(Boolean(await redis.get(`session:${employeeId}`))).toBe(false);
    } finally {
      if (process.cwd() !== originalCwd) process.chdir(originalCwd);
      if (server) await server.stop(true);
      if (employeeId) {
        await store?.deleteActiveSessionByEmployeeId(employeeId);
        const refreshes = await (redis as unknown as RedisClientType).sMembers(`refresh:employee:${employeeId.toUpperCase()}`);
        for (const token of refreshes) await redis.del(`refresh:${token}`);
        await redis.del(`refresh:employee:${employeeId.toUpperCase()}`);
        await redis.del(`session:${employeeId}`);
      }
      if (await redis.get(keyName) === publicPem) {
        if (previousPublicKey === null) await redis.del(keyName);
        else await redis.set(keyName, previousPublicKey);
      }
      resetApiEnvForTests();
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await rm(scratch, { recursive: true });
    }
  });
});
