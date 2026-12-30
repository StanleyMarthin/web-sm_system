import { randomUUID } from "node:crypto";
import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import type { Pool, RowDataPacket, ResultSetHeader } from "mysql2/promise";
import type { ApiEnv } from "@/config/env";
import { MySqlAuthContextRepository } from "@/repositories/auth-context/auth-context.repo";
import { MySqlWarehouseRepository } from "@/repositories/warehouse/warehouse.repo";
import { createWarehouseItemSchema } from "@smsystem/contracts/warehouse";
import { DefaultInventoryService } from "@/services/inventory/inventory.service";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createInventoryFixture, fixtureBalances } from "../../../../tools/acceptance/inventory-fixture";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
import { syntheticFixture } from "../../../../tools/local/synthetic";

const actual = process.env.SMS_LOCAL_ACCEPTANCE === "1" ? test : test.skip;
const env = { DB_NAME: "sms_db", CORE_DB_NAME: "sms_db", WAREHOUSE_DB_NAME: "sms_warehouse", PURCHASE_DB_NAME: "sms_purchase", CLIENT_DB_NAME: "sms_client", AUDIT_DB_NAME: "sms_log" } as ApiEnv;
async function rows(pool: Pool, sql: string, values: unknown[] = []) { return (await pool.query<RowDataPacket[]>(sql, values))[0]; }
async function rejectsMissingReference(pool: Pool, sql: string, values: unknown[]) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await rejects(connection.execute(sql, values), (error: unknown) => (error as { code?: string }).code === "ER_NO_REFERENCED_ROW_2");
  } finally { await connection.rollback(); connection.release(); }
}

actual("warehouse document references: a 50-character canonical stock-card creator survives concurrent retries without duplicate details, audit or outbox", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const employeeId = `QA-CARD-${randomUUID().replaceAll("-", "")}`.padEnd(50, "X");
    const [inserted] = await pool.execute<ResultSetHeader>("INSERT INTO sms_db.sm_employee(employee_id,full_name,password_hash,role_id,division_id,is_active) SELECT ?,'Synthetic stock-card creator width','SYNTHETIC-NO-LOGIN',role_id,division_id,1 FROM sms_db.sm_employee WHERE employee_id='SM-03.004'", [employeeId]);
    expect(inserted.affectedRows).toBe(1);
    const actor = await new MySqlAuthContextRepository(() => pool).findByEmployeeId(employeeId);
    if (!actor) throw new Error("SYNTHETIC_CANONICAL_ACTOR_REQUIRED");
    expect(actor.permissions.includes("WAREHOUSE_STOCK_CARD_MANAGE")).toBe(true);
    const inventory = await createInventoryFixture(pool), service = new DefaultInventoryService(pool, env);
    const command = { ...keys(), action: "STOCK_CARD", carId: syntheticFixture.virtualUnitId, label: `Synthetic creator width ${randomUUID()}`, items: [{ itemId: inventory.itemId }] };
    const results = await Promise.all(Array.from({ length: 3 }, () => service.execute(command, actor)));
    expect(results).toEqual(Array.from({ length: 3 }, () => results[0]));
    expect(await service.execute({ ...command, operationKey: keys().operationKey }, actor)).toEqual(results[0]);
    const card = (await rows(pool, "SELECT id,input_by,label FROM sms_warehouse.wh_stock_card WHERE id=?", [results[0].id]))[0];
    expect(card).toMatchObject({ id: results[0].id, input_by: employeeId, label: command.label });
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_stock_card WHERE label=?", [command.label]))[0].n)).toBe(1);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_warehouse.wh_stock_card_items WHERE stock_card_id=?", [card.id]))[0].n)).toBe(1);
    const operations = await rows(pool, "SELECT CAST(id AS CHAR) id,actor_employee_id FROM sms_db.sm_transaction_operations WHERE business_event_key=?", [command.businessEventKey]);
    expect(operations.length).toBe(1);
    expect(operations[0].actor_employee_id).toBe(employeeId);
    const audits = await rows(pool, "SELECT performed_by FROM sms_log.log_audit_trails WHERE table_name='business_operations' AND record_id=?", [operations[0].id]);
    expect(audits.length).toBe(1);
    expect(audits[0].performed_by).toBe(employeeId);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='inventory.stock_card' AND aggregate_reference=?", [card.id]))[0].n)).toBe(1);
    expect(Number((await rows(pool, "SELECT COUNT(*) n FROM sms_db.sm_transaction_outbox WHERE event_type='operation.committed' AND aggregate_reference=?", [command.businessEventKey]))[0].n)).toBe(1);
    await rejectsMissingReference(pool, "UPDATE sms_warehouse.wh_stock_card SET input_by=? WHERE id=?", [randomUUID(), card.id]);
    expect((await rows(pool, "SELECT input_by FROM sms_warehouse.wh_stock_card WHERE id=?", [card.id]))[0].input_by).toBe(employeeId);
  });
});

actual("warehouse document references: counted adjustment references reject absent balances and counts while preserving the atomic reciprocal document link", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const f = await createOperationalFixture(pool, ["WAREHOUSE_STOCK_OPNAME_CREATE"]), service = new DefaultInventoryService(pool, env);
    const balance = (await fixtureBalances(pool, f.inventory)).find(row => row.id === f.inventory.firstBalanceId)!;
    const command = { ...keys(), action: "COUNT", balanceId: balance.id, quantity: "8", presence: false, countedAt: new Date().toISOString(), expectedVersion: balance.row_version };
    const count = await service.execute(command, f.actors.OP);
    expect(await service.execute(command, f.actors.OP)).toEqual(count);
    const reference = (await rows(pool, "SELECT a.id,a.balance_id,a.count_id,c.adjustment_id,c.balance_id counted_balance_id FROM sms_warehouse.wh_stock_adjustments a JOIN sms_warehouse.wh_stock_opname_items c ON c.id=a.count_id WHERE c.id=?", [count.id]))[0];
    expect(reference).toMatchObject({ balance_id: balance.id, count_id: count.id, adjustment_id: reference.id, counted_balance_id: balance.id });
    for (const column of ["balance_id", "count_id"]) await rejectsMissingReference(pool, `UPDATE sms_warehouse.wh_stock_adjustments SET ${column}=? WHERE id=?`, [randomUUID(), reference.id]);
    expect((await rows(pool, "SELECT balance_id,count_id FROM sms_warehouse.wh_stock_adjustments WHERE id=?", [reference.id]))[0]).toEqual({ balance_id: balance.id, count_id: count.id });
    expect((await rows(pool, "SELECT adjustment_id,balance_id FROM sms_warehouse.wh_stock_opname_items WHERE id=?", [count.id]))[0]).toEqual({ adjustment_id: reference.id, balance_id: balance.id });
  });
});

actual("warehouse item code integrity: concurrent creates keep one canonical SKU and an update collision preserves both original items", async () => {
  await withVerifiedServices(async ({ pool }) => {
    const repo = new MySqlWarehouseRepository(pool, env), code = `QA-UNIQUE-${randomUUID()}`;
    const input = createWarehouseItemSchema.parse({ itemCode: code, itemName: "Synthetic unique item", itemCategory: "SPARE_PART", uom: "pcs" });
    const outcomes = await Promise.allSettled(Array.from({ length: 3 }, (_, index) => repo.createItem({ ...input, itemName: `${input.itemName} ${index}` })));
    expect(outcomes.filter(result => result.status === "fulfilled").length).toBe(1);
    expect(outcomes.filter(result => result.status === "rejected").length).toBe(2);
    for (const result of outcomes) if (result.status === "rejected") expect((result.reason as Error).message).toBe("WAREHOUSE_ITEM_CODE_EXISTS");
    const existing = await rows(pool, "SELECT id,item_code,item_name,document_version FROM sms_warehouse.wh_item_master WHERE item_code=?", [code]);
    expect(existing.length).toBe(1);
    await rejects(repo.createItem(input), /WAREHOUSE_ITEM_CODE_EXISTS/u);
    const targetInput = { ...input, itemCode: `QA-TARGET-${randomUUID()}`, itemName: "Synthetic collision target" };
    const target = await repo.createItem(targetInput);
    const before = (await rows(pool, "SELECT item_code,item_name,document_version,verification_status,verified_by,verified_at FROM sms_warehouse.wh_item_master WHERE id=?", [target.itemId]))[0];
    await rejects(repo.updateItem({ ...targetInput, itemId: target.itemId, expectedVersion: 1, itemCode: code, itemName: "This failed edit must not persist" }), /WAREHOUSE_ITEM_CODE_EXISTS/u);
    expect((await rows(pool, "SELECT item_code,item_name,document_version,verification_status,verified_by,verified_at FROM sms_warehouse.wh_item_master WHERE id=?", [target.itemId]))[0]).toEqual(before);
    expect(await rows(pool, "SELECT id,item_code,item_name,document_version FROM sms_warehouse.wh_item_master WHERE item_code=?", [code])).toEqual(existing);
  });
});

actual("warehouse alias integrity: normalized aliases are unique per canonical SKU and remain reusable for another SKU",async()=>{
 await withVerifiedServices(async({pool})=>{
  const first=await createInventoryFixture(pool),second=await createInventoryFixture(pool),alias=`Synthetic normalized ${randomUUID()}`;
  await pool.execute("INSERT INTO sms_warehouse.wh_item_aliases(item_id,alias,source) VALUES (?,?,'MANUAL')",[first.itemId,`  ${alias}  `]);
  const connection=await pool.getConnection();
  try{
   await connection.beginTransaction();
   await rejects(connection.execute("INSERT INTO sms_warehouse.wh_item_aliases(item_id,alias,source) VALUES (?,?,'MANUAL')",[first.itemId,alias.toUpperCase()]),error=>(error as {code?:string}).code==="ER_DUP_ENTRY");
  }finally{await connection.rollback();connection.release();}
  await pool.execute("INSERT INTO sms_warehouse.wh_item_aliases(item_id,alias,source) VALUES (?,?,'MANUAL')",[second.itemId,alias.toUpperCase()]);
  const aliases=await rows(pool,"SELECT item_id,normalized_alias FROM sms_warehouse.wh_item_aliases WHERE item_id IN (?,?) ORDER BY item_id",[first.itemId,second.itemId]);
  expect(aliases.length).toBe(2);expect(aliases.map(row=>row.normalized_alias)).toEqual([alias.toLowerCase(),alias.toLowerCase()]);
 });
});
