import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { Pool, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import type { AuthUser } from "@smsystem/contracts/auth";
import { createVendorRequestSchema } from "@smsystem/contracts/vendor";
import { panelMediaCollectionEnvelopeSchema } from "@smsystem/contracts/panel-media";
import { MySqlVendorRepository } from "@/repositories/vendor/vendor.repo";
import { MySqlPanelMediaRepository } from "@/repositories/units/panel-media.repo";
import { DefaultPanelMediaService } from "@/services/units/panel-media.service";
import { handleVendorMediaRoute } from "@/routes/units/panel-media.routes";
import type { AuthService } from "@/services/auth/auth.service";
import type { WebSession } from "@/services/auth/session.service";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { commandIdentity } from "../../../../tools/acceptance/warehouse-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", AUDIT_DB_NAME: "sms_log", CLIENT_DB_NAME: "sms_client" } as ApiEnv;
const rows = async (pool: Pool, sql: string, params: unknown[] = []) => (await pool.query<RowDataPacket[]>(sql, params))[0];
const session = (user: AuthUser) => ({ user } as WebSession);
const auth = (user: AuthUser) => ({ getCurrentSession: async () => session(user) }) as AuthService;
const service = (pool: Pool) => new DefaultPanelMediaService(new MySqlPanelMediaRepository(env, () => pool), {
  createTicket: async () => { throw new Error("NO_EXTERNAL_STORAGE_IN_SYNTHETIC_TEST"); },
}, { log: async () => { throw new Error("VENDOR_AUDIT_MUST_SHARE_TRANSACTION"); } });

actual("WOV media: unit-level document, canonical parent and concurrent retry share one atomic attachment", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createOperationalFixture(pool), actor = f.actors.OP;
    const created = await new MySqlVendorRepository(() => pool, env).create({ actorId: actor.employeeId, actorName: actor.fullName, divisionName: actor.divisionName!, scope: actor.scope },
      createVendorRequestSchema.parse({ ...commandIdentity(), carId: f.carId, targetDivisionId: f.divisionId, items: [{ masterItemId: f.inventory.itemId, itemName: "Synthetic unit-level vendor work", quantity: 1, uom: "pcs" }] }));
    const [writerRole] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_role(role_name,description) VALUES (?,'Synthetic isolated media writer')", [`SYN-MEDIA-W-${randomUUID()}`]);
    for (const code of ["VENDOR_VIEW", "VENDOR_CREATE"]) await pool.execute("INSERT INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code=?", [writerRole.insertId, code]);
    await pool.execute("UPDATE sms_db.sm_employee SET role_id=? WHERE employee_id=?", [writerRole.insertId, actor.employeeId]);
    const media = service(pool), input = { source: "VENDOR" as const, sourceId: created.wovId, url: `https://drive.google.com/file/d/${randomUUID()}/view`, caption: "Synthetic vendor evidence", mediaType: "PHOTO" as const };
    const before = await media.getVendorCollection(session(actor), created.wovId);
    expect(before?.panelId).toBeNull();
    expect(before?.unitId).toBe(f.carId);
    expect(before?.destinations.length).toBe(1);
    const send = () => handleVendorMediaRoute(new Request(`http://test/api/vendor/${created.wovId}/media`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }), created.wovId, auth(actor), media);
    const responses = await Promise.all(Array.from({ length: 5 }, send));
    expect(responses.map(r => r.status)).toEqual([201, 201, 201, 201, 201]);
    const results = await Promise.all(responses.map(r => r.json()));
    expect(new Set(results.map(r => r.data.id)).size).toBe(1);
    const collection = await media.getVendorCollection(session(actor), created.wovId);
    expect(collection?.media.length).toBe(1);
    expect(collection?.media[0].sourceId).toBe(created.wovId);
    expect(panelMediaCollectionEnvelopeSchema.safeParse({ success: true, message: "ready", data: collection }).success).toBe(true);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor WHERE id=?", [created.wovId]))[0].n)).toBe(1);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE operation_type='vendor.media.create' AND actor_employee_id=?", [actor.employeeId]))[0].n)).toBe(1);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_log.log_audit_trails WHERE change_reason='vendor.media.create' AND performed_by=?", [actor.employeeId]))[0].n)).toBe(1);
    expect((await rows(pool, "SELECT created_by FROM sms_purchase.vnd_wo_vendor_media WHERE wov_id=?", [created.wovId]))[0].created_by).toBe(actor.employeeId);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='operation.committed' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.operationType'))='vendor.media.create' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.actorId'))=?", [actor.employeeId]))[0].n)).toBe(1);
    await rejects(media.createVendorDocument(session(actor), created.wovId, { ...input, sourceId: randomUUID() }), /PANEL_MEDIA_NOT_FOUND/u);
    await rejects(media.createVendorDocument(session(actor), created.wovId, { ...input, url: "http://drive.google.com/file/d/no/view" }), /INVALID_EXTERNAL_MEDIA_URL/u);

    const [role] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_role(role_name,description) VALUES (?,'Synthetic media-only authority')", [`SYN-MEDIA-${randomUUID()}`]);
    for (const code of ["VENDOR_VIEW", "VENDOR_CREATE"]) await pool.execute("INSERT INTO sms_db.sys_role_permissions(role_id,permission_id) SELECT ?,id FROM sms_db.sys_permissions WHERE permission_code=?", [role.insertId, code]);
    const outsiderId = `SYN-MEDIA-${randomUUID().slice(0, 14)}`;
    await pool.execute("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) VALUES (?,'Synthetic outside media','SYNTHETIC-NO-LOGIN',?,NULL,1)", [outsiderId, role.insertId]);
    const outsider = { ...actor, employeeId: outsiderId, roleId: role.insertId };
    expect(await media.getVendorCollection(session(outsider), created.wovId)).toBeNull();
    const response = await handleVendorMediaRoute(new Request(`http://test/api/vendor/${created.wovId}/media`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }), created.wovId, auth(outsider), media);
    expect(response.status).toBe(404);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_media WHERE wov_id=?", [created.wovId]))[0].n)).toBe(1);
    await pool.execute("DELETE rp FROM sms_db.sys_role_permissions rp JOIN sms_db.sys_permissions p ON p.id=rp.permission_id WHERE rp.role_id=? AND p.permission_code='VENDOR_CREATE'", [writerRole.insertId]);
    await rejects(media.createVendorDocument(session(actor), created.wovId, input), /FORBIDDEN/u);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_media WHERE wov_id=?", [created.wovId]))[0].n)).toBe(1);
  });
});

actual("WOV media: outbox failure rolls back attachment and identity, then the same content retries safely", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createOperationalFixture(pool), actor = f.actors.OP;
    const wov = await new MySqlVendorRepository(() => pool, env).create({ actorId: actor.employeeId, actorName: actor.fullName, divisionName: actor.divisionName!, scope: actor.scope },
      createVendorRequestSchema.parse({ ...commandIdentity(), carId: f.carId, targetDivisionId: f.divisionId, items: [{ masterItemId: f.inventory.itemId, itemName: "Synthetic rollback documentation", quantity: 1, uom: "pcs" }] }));
    const failing = new Proxy(pool, { get(target, key) {
      if (key === "getConnection") return async () => new Proxy(await target.getConnection(), { get(connection, method) {
        if (method === "execute") return async (sql: string, params: unknown[]) => {
          if (sql.includes("sm_transaction_outbox")) throw new Error("SYNTHETIC_MEDIA_OUTBOX_FAILURE");
          return connection.execute(sql, params);
        };
        const value = Reflect.get(connection, method);
        return typeof value === "function" ? value.bind(connection) : value;
      } });
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const input = { source: "VENDOR" as const, sourceId: wov.wovId, url: `https://drive.google.com/file/d/${randomUUID()}/view`, caption: null, mediaType: "VIDEO" as const };
    await rejects(service(failing).createVendorDocument(session(actor), wov.wovId, input), /SYNTHETIC_MEDIA_OUTBOX_FAILURE/u);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_media WHERE wov_id=?", [wov.wovId]))[0].n)).toBe(0);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_operations WHERE operation_type='vendor.media.create' AND actor_employee_id=?", [actor.employeeId]))[0].n)).toBe(0);
    const result = await service(pool).createVendorDocument(session(actor), wov.wovId, input);
    expect((await service(pool).createVendorDocument(session(actor), wov.wovId, input)).id).toBe(result.id);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_purchase.vnd_wo_vendor_media WHERE wov_id=?", [wov.wovId]))[0].n)).toBe(1);
  });
});
