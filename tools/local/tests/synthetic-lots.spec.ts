import { expect, test } from "bun:test";
import type { RowDataPacket } from "mysql2/promise";
import { syntheticLotsFromRows } from "../register-synthetic-lots";

const row = { lot_id: "11111111-2222-3333-4444-555555555555", item_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", item_code: "QA-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", item_name: "Synthetic inventory acceptance item", business_event_key: "read-metadata:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", movement_type: "OPENING_BALANCE", actor_id: "SM-03.004", source_balance_id: null, destination_balance_id: "balance", balance_id: "balance" } as unknown as RowDataPacket;

test("synthetic lot registration accepts only the existing read-metadata fixture identity and never operational or ambiguous references", () => {
  expect(syntheticLotsFromRows([row])).toEqual([{ lotId: row.lot_id, itemId: row.item_id, actorId: "SM-03.004", balanceIds: ["balance"] }]);
  for (const change of [{ item_name: "Actual customer item" }, { item_code: "SKU-001" }, { business_event_key: "acceptance:unknown" }, { movement_type: "TRANSFER" }, { source_balance_id: "other" }, { actor_id: null }]) expect(() => syntheticLotsFromRows([{ ...row, ...change } as RowDataPacket])).toThrow("NON_SYNTHETIC_LOT_REFERENCE_FORBIDDEN");
  expect(() => syntheticLotsFromRows([row, { ...row, balance_id: "another", destination_balance_id: "another" } as RowDataPacket])).toThrow("SYNTHETIC_LOT_IDENTITY_AMBIGUOUS");
  expect(() => syntheticLotsFromRows([])).toThrow();
});
