import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { RowDataPacket } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { createVendorRequestSchema } from "@smsystem/contracts/vendor";
import { MySqlVendorRepository } from "@/repositories/vendor/vendor.repo";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", PURCHASE_DB_NAME: "sms_purchase", WAREHOUSE_DB_NAME: "sms_warehouse", AUDIT_DB_NAME: "sms_log", CLIENT_DB_NAME: "sms_client" } as ApiEnv;
const keys = () => ({ operationKey: `wov-uom:${randomUUID()}`, businessEventKey: `wov-uom:${randomUUID()}` });

actual("service-only WOV requires active canonical units; create/edit rollback and committed replay preserve the same document", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createOperationalFixture(pool), actor = f.actors.OP, repo = new MySqlVendorRepository(() => pool, env);
    const context = { actorId: actor.employeeId, actorName: actor.fullName, divisionName: actor.divisionName!, scope: actor.scope };
    const code = `S${randomUUID().slice(0, 8).toUpperCase()}`;
    const command = createVendorRequestSchema.parse({ ...keys(), carId: f.carId, items: [{ itemName: `Synthetic service ${code}`, quantity: 1, uom: code }] });
    await rejects(repo.create(context, command), /INVENTORY_UOM_NOT_CONFIGURED/u);
    expect((await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?", [command.operationKey]))[0]).toEqual([]);
    await pool.execute("INSERT INTO sms_warehouse.wh_uom (id,code,name,dimension,decimal_allowed,is_active,created_by) VALUES (?,?,?,'COUNT',0,0,?)", [randomUUID(), code, "Synthetic service unit", actor.employeeId]);
    await rejects(repo.create(context, command), /INVENTORY_UOM_NOT_CONFIGURED/u);
    await pool.execute("UPDATE sms_warehouse.wh_uom SET is_active=1 WHERE code=?", [code]);
    const result = await repo.create(context, command);
    expect(await repo.create(context, command)).toEqual(result);
    const [detail] = await pool.query<RowDataPacket[]>("SELECT id,item_id,uom FROM sms_purchase.vnd_wo_vendor_items WHERE wov_id=?", [result.wovId]);
    expect(detail).toHaveLength(1); expect(detail[0]!.item_id).toBe(null); expect(detail[0]!.uom).toBe(code);
    const update = createVendorRequestSchema.parse({ ...command, ...keys(), expectedVersion: 1, items: [{ ...command.items[0]!, detailId: detail[0]!.id }] });
    await pool.execute("UPDATE sms_warehouse.wh_uom SET is_active=0 WHERE code=?", [code]);
    expect(await repo.create(context, command)).toEqual(result);
    await rejects(repo.update(result.wovId, update, context), /INVENTORY_UOM_NOT_CONFIGURED/u);
    const [header] = await pool.query<RowDataPacket[]>("SELECT document_version FROM sms_purchase.vnd_wo_vendor WHERE id=?", [result.wovId]);
    expect(Number(header[0]!.document_version)).toBe(1);
    expect((await pool.query<RowDataPacket[]>("SELECT id FROM sms_db.sm_transaction_operations WHERE operation_key=?", [update.operationKey]))[0]).toEqual([]);
    await pool.execute("UPDATE sms_warehouse.wh_uom SET is_active=1 WHERE code=?", [code]);
    const edited = await repo.update(result.wovId, update, context);
    expect(await repo.update(result.wovId, update, context)).toEqual(edited);
    expect(Number((await pool.query<RowDataPacket[]>("SELECT document_version FROM sms_purchase.vnd_wo_vendor WHERE id=?", [result.wovId]))[0][0]!.document_version)).toBe(2);
  });
});
