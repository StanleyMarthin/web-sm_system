import { createConnection } from "mysql2/promise";
import { writeFile } from "node:fs/promises";
import { permissionCatalog } from "../../packages/permissions/src/index";
import { originalUuid } from "./existing-vps";

const descriptions: Record<string, string> = {
  WAREHOUSE_POLICY_MANAGE: "Mengatur kebijakan permintaan gudang",
  WAREHOUSE_REQUEST_VIEW_OWN: "Melihat permintaan gudang sendiri",
  INVENTORY_VIEW: "Melihat persediaan gudang", INVENTORY_POST: "Memproses transaksi persediaan", INVENTORY_ADJUST: "Mengelola koreksi persediaan",
  PURCHASE_VIEW: "Melihat workspace Purchase", PURCHASE_ACCEPT: "Menerima pengajuan untuk diproses Purchasing",
  PURCHASE_MANAGE: "Mengelola pekerjaan Purchasing", PURCHASE_ASSIGN: "Membagi pekerjaan Purchasing",
  PURCHASE_SOURCE: "Mencatat pencarian barang dan harga", PURCHASE_ORDER: "Mengelola draft pesanan pembelian",
  PURCHASE_APPROVE: "Mengajukan keputusan sesuai kebijakan komersial yang dikonfigurasi",
  PURCHASE_RECEIVE: "Mencatat penerimaan pembelian", PURCHASE_HANDOVER: "Memproses serah terima pembelian",
  PURCHASE_RETURN: "Memproses pengembalian pembelian", PURCHASE_VENDOR_MANAGE: "Mengelola data vendor",
  PURCHASE_WOV_MANAGE: "Mengelola pelaksanaan pekerjaan vendor",
};

if ((import.meta as ImportMeta & { main?: boolean }).main) {
  const [action, evidencePath] = process.argv.slice(2);
  if (action !== "--apply-original-development-configuration" || !evidencePath || process.env.DB_HOST !== "172.31.11.74") throw Error("EXPLICIT_ORIGINAL_CONFIGURATION_ACTION_REQUIRED");
  const connection = await createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASS, database: "sms_db" });
  const result: any = { createdAt: new Date().toISOString(), status: "RUNNING", permissionDefinitionsInserted: [], responsibilityDefinitionsInserted: [], warehouseDefinitionsInserted: [], roleGrantsChanged: false, operationalDataSeeded: false };
  try {
    const [identity]: any = await connection.query("SELECT @@server_uuid serverUuid");
    if (identity[0].serverUuid !== originalUuid) throw Error("ORIGINAL_CONFIGURATION_TARGET_MISMATCH");
    await connection.beginTransaction();
    const [grants]: any = await connection.query("SELECT role_id,permission_id FROM sys_role_permissions ORDER BY role_id,permission_id");
    const [permissions]: any = await connection.query("SELECT permission_code FROM sys_permissions");
    const existing = new Set(permissions.map((p: any) => String(p.permission_code)));
    for (const code of permissionCatalog) {
      if (existing.has(code)) continue;
      if (!descriptions[code]) throw Error("UNREVIEWED_NEW_PERMISSION_DEFINITION");
      await connection.execute("INSERT INTO sys_permissions(permission_code,description,module_name) VALUES(?,?,?)", [code, descriptions[code], code.startsWith("PURCHASE_") ? "Purchase" : "Warehouse"]);
      result.permissionDefinitionsInserted.push(code);
    }
    for (const [code, name] of [["SPAREPART", "Sparepart"], ["WOV", "Pekerjaan vendor"], ["BAHAN", "Bahan"], ["TOOLS", "Tools"], ["IMPORT", "Import"], ["ADMINISTRATION", "Administrasi"]]) {
      const [rows]: any = await connection.execute("SELECT code FROM sms_purchase.pur_responsibility_scopes WHERE code=? FOR UPDATE", [code]);
      if (rows.length) continue;
      await connection.execute("INSERT INTO sms_purchase.pur_responsibility_scopes(code,name) VALUES(?,?)", [code, name]);
      result.responsibilityDefinitionsInserted.push(code);
    }
    for (const [code, name] of [["RESTORE", "Gudang Restore"], ["STOCK", "Gudang Stock"], ["BAHAN", "Gudang Bahan"], ["TOOLS", "Gudang Tools"]]) {
      const [rows]: any = await connection.execute("SELECT code FROM sms_warehouse.wh_warehouses WHERE code=? FOR UPDATE", [code]);
      if (rows.length) continue;
      await connection.execute("INSERT INTO sms_warehouse.wh_warehouses(code,name,type) VALUES(?,?,?)", [code, name, code]);
      result.warehouseDefinitionsInserted.push(code);
    }
    const [after]: any = await connection.query("SELECT role_id,permission_id FROM sys_role_permissions ORDER BY role_id,permission_id");
    if (JSON.stringify(grants) !== JSON.stringify(after)) throw Error("EXISTING_ROLE_GRANTS_CHANGED");
    result.originalRoleGrants = grants.length;
    await connection.commit(); result.status = "PASS";
  } catch (error) { await connection.rollback(); result.status = "FAIL"; result.error = (error as { code?: string }).code || (error instanceof Error ? error.message : "UNKNOWN"); throw error; }
  finally { await connection.end(); await writeFile(evidencePath, JSON.stringify(result, null, 2) + "\n", { mode: 0o600 }); console.log(JSON.stringify(result)); }
}
