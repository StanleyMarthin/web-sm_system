import type { Pool } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import { purchaseReferenceQuerySchema, type PurchaseReferencePage } from "@smsystem/contracts/purchase-references";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { getMySqlPool } from "@/db/mysql";
import { PurchaseReferenceRepository } from "@/repositories/purchase/purchase-reference.repo";
import { assertPurchasePermission } from "./purchase-policy";

export class DefaultPurchaseReferenceService {
  constructor(private readonly pool: Pick<Pool, "getConnection"> = getMySqlPool(), private readonly env: ApiEnv = getApiEnv()) {}

  async read(input: unknown, actor: AuthUser): Promise<PurchaseReferencePage> {
    assertPurchasePermission(actor.permissions, "PURCHASE_VIEW");
    const query = purchaseReferenceQuerySchema.parse(input);
    const connection = await this.pool.getConnection();
    try { return await new PurchaseReferenceRepository(connection, this.env).read(query); }
    finally { connection.release(); }
  }
}
