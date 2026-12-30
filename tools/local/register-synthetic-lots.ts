import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { loadVerifiedLocalPool } from "../schema/runner";

const root = resolve(import.meta.dir, "../.."), migration = "20261127_021_inventory_catalog.sql";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
interface SyntheticLot { lotId: string; itemId: string; actorId: string; balanceIds: string[] }
interface Manifest { purpose: "register-existing-synthetic-test-lot-identities"; sourceServerUuid: string; migrationChecksum: string; rowsHash: string; lots: SyntheticLot[] }
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;

export function syntheticLotsFromRows(rows: RowDataPacket[]): SyntheticLot[] {
  if (!rows.length || rows.length > 100) throw new Error("SYNTHETIC_LOT_MANIFEST_SIZE_INVALID");
  const lots = new Map<string, SyntheticLot>();
  for (const row of rows) {
    if (!uuid.test(String(row.lot_id)) || !uuid.test(String(row.item_id)) || row.item_code !== `QA-${row.item_id}` || row.item_name !== "Synthetic inventory acceptance item" ||
      !/^read-metadata:[a-f0-9-]{36}$/u.test(String(row.business_event_key)) || row.movement_type !== "OPENING_BALANCE" || row.source_balance_id !== null || row.destination_balance_id !== row.balance_id || !row.actor_id) throw new Error("NON_SYNTHETIC_LOT_REFERENCE_FORBIDDEN");
    const existing = lots.get(String(row.lot_id));
    if (existing && (existing.itemId !== row.item_id || existing.actorId !== row.actor_id)) throw new Error("SYNTHETIC_LOT_IDENTITY_AMBIGUOUS");
    const lot = existing ?? { lotId: String(row.lot_id), itemId: String(row.item_id), actorId: String(row.actor_id), balanceIds: [] };
    lot.balanceIds.push(String(row.balance_id)); lots.set(lot.lotId, lot);
  }
  for (const lot of lots.values()) { lot.balanceIds = [...new Set(lot.balanceIds)].sort(); if (lot.balanceIds.length !== 1) throw new Error("SYNTHETIC_LOT_IDENTITY_AMBIGUOUS"); }
  return [...lots.values()].sort((a, b) => a.lotId.localeCompare(b.lotId));
}

async function references(connection: PoolConnection) {
  const [journal] = await connection.query<RowDataPacket[]>("SELECT checksum,status,next_statement FROM sms_local_setup.schema_migrations WHERE version=?", [migration]);
  if (!journal[0] || !["FAILED", "PENDING"].includes(journal[0].status) || Number(journal[0].next_statement) !== 3) throw new Error("SYNTHETIC_LOT_MIGRATION_RECOVERY_CONTEXT_REQUIRED");
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT b.id balance_id,b.lot_id,b.item_id,item.item_code,item.item_name,m.business_event_key,m.movement_type,m.actor_id,i.source_balance_id,i.destination_balance_id
    FROM sms_warehouse.wh_inventory_balances b JOIN sms_warehouse.wh_item_master item ON item.id=b.item_id
    LEFT JOIN sms_warehouse.wh_inventory_lots lot ON lot.id=b.lot_id
    LEFT JOIN sms_warehouse.wh_inventory_movement_items i ON i.destination_balance_id=b.id OR i.source_balance_id=b.id
    LEFT JOIN sms_warehouse.wh_inventory_movements m ON m.id=i.movement_id WHERE b.lot_id IS NOT NULL AND lot.id IS NULL
    ORDER BY b.lot_id,b.id,i.id`);
  return { checksum: String(journal[0].checksum), rows, lots: syntheticLotsFromRows(rows) };
}

export async function registerSyntheticLotReferences(args: string[]) {
  if (process.env.SMS_LOCAL_ACCEPTANCE !== "1") throw new Error("LOCAL_ACCEPTANCE_OPT_IN_REQUIRED");
  const prepare = args.length === 1 && args[0] === "--prepare";
  const apply = args.length === 4 && args[0] === "--apply-manifest" && args[2] === "--sha256" && /^[a-f0-9]{64}$/u.test(args[3]!);
  if (!prepare && !apply) throw new Error("Use --prepare or --apply-manifest PATH --sha256 HASH.");
  const { pool, identity } = await loadVerifiedLocalPool(); const connection = await pool.getConnection();
  try {
    const current = await references(connection);
    if (prepare) {
      const manifest: Manifest = { purpose: "register-existing-synthetic-test-lot-identities", sourceServerUuid: identity.serverUuid, migrationChecksum: current.checksum, rowsHash: digest(current.rows), lots: current.lots };
      const text = JSON.stringify(manifest, null, 2) + "\n", path = resolve(root, ".dev/local", `synthetic-lots-${Date.now()}.json`);
      await writeFile(path, text, { mode: 0o600, flag: "wx" });
      console.log(JSON.stringify({ manifest: path, sha256: createHash("sha256").update(text).digest("hex"), lots: current.lots.length, sourceServerUuid: identity.serverUuid })); return;
    }
    const path = resolve(args[1]!); if (!path.startsWith(resolve(root, ".dev/local") + "/synthetic-lots-")) throw new Error("SYNTHETIC_LOT_MANIFEST_PATH_INVALID");
    const text = await readFile(path, "utf8"); if (createHash("sha256").update(text).digest("hex") !== args[3]) throw new Error("SYNTHETIC_LOT_MANIFEST_HASH_MISMATCH");
    const manifest = JSON.parse(text) as Manifest;
    if (manifest.purpose !== "register-existing-synthetic-test-lot-identities" || manifest.sourceServerUuid !== identity.serverUuid || manifest.migrationChecksum !== current.checksum || manifest.rowsHash !== digest(current.rows) || digest(manifest.lots) !== digest(current.lots)) throw new Error("SYNTHETIC_LOT_MANIFEST_DRIFT");
    await connection.beginTransaction();
    const locked = await references(connection);
    if (locked.checksum !== manifest.migrationChecksum || digest(locked.rows) !== manifest.rowsHash) throw new Error("SYNTHETIC_LOT_MANIFEST_DRIFT");
    for (const lot of manifest.lots) await connection.execute("INSERT INTO sms_warehouse.wh_inventory_lots(id,item_id,lot_number,created_by) VALUES (?,?,?,?)", [lot.lotId, lot.itemId, `Synthetic read metadata ${lot.lotId}`, lot.actorId]);
    await connection.commit();
    const evidence = { purpose: manifest.purpose, sourceServerUuid: identity.serverUuid, manifestSha256: args[3], migrationChecksum: manifest.migrationChecksum, registered: manifest.lots, changedTables: ["sms_warehouse.wh_inventory_lots"], unchanged: ["inventory balances", "position keys", "movement ledger", "approval", "operational data"], completedAt: new Date().toISOString() };
    const output = resolve(root, `tools/acceptance/evidence/synthetic-lots-${Date.now()}.json`); await writeFile(output, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" }); console.log(JSON.stringify({ evidence: output, registered: manifest.lots.length }));
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); await pool.end(); }
}

if ((import.meta as ImportMeta & { main?: boolean }).main) await registerSyntheticLotReferences(process.argv.slice(2));
