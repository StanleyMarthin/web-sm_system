import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { InventoryWorkspace } from "@smsystem/contracts/inventory";
import { InventoryCommandDialog } from "@/modules/warehouse/components/inventory-command-dialog";
import { buildInventoryCommand, inventoryActions, inventorySelectionValues } from "@/modules/warehouse/inventory-command-form";

const workspace: InventoryWorkspace = { rows: [], summary: {}, asOf: "2026-11-28T03:00:00Z", references: {
  items: [{ id: "item-a", name: "Bahan sintetis", category: "MATERIAL", unit: "liter", requestPolicyVersion: 3 }],
  positions: [{ id: "balance-a", label: "Saldo sintetis A", itemId: "item-a", quantity: "10", availableQuantity: "8", version: "19" }],
  requestItems: [{ id: "request-line-a", label: "Permintaan sintetis A", version: 7, quantity: "10", fulfilledQuantity: "2" }],
  loans: [], units: [], parties: [], locations: [], reservations: [], movements: [], counts: [], physicalItems: [],
  substitutions: [{ id: "offer-a", label: "Penawaran sintetis A", requestItemId: "request-line-a", version: 4,
    alternativeItemId: "item-b", quantity: "1.000001", decision: "PENDING" }],
  materialIssues: [{ id: "material-a", label: "Bahan diterima sintetis A", requestItemId: "request-line-a", balanceId: "field-balance-a",
    quantity: "4.000001", consumedQuantity: "1", returnedQuantity: "0", remainingQuantity: "3.000001" },
    { id: "material-b", label: "Bahan diterima sintetis B", requestItemId: "request-line-b", balanceId: "field-balance-b",
      quantity: "2", consumedQuantity: "0", returnedQuantity: "0", remainingQuantity: "2" }],
} };
const action = (name: string) => inventoryActions.find(item => item.action === name)!;
const keys = { operationKey: "synthetic-operation", businessEventKey: "synthetic-event" };
const dialog = (name: string, selected?: Record<string, unknown>) => renderToStaticMarkup(<InventoryCommandDialog
  action={action(name)} workspace={workspace} selected={selected} onClose={() => {}} onComplete={() => {}} />);

test("Substitution decisions use the selected offer version instead of the request version", () => {
  const request = inventorySelectionValues("PROPOSE_SUBSTITUTION", workspace.references, "requestItemId", "request-line-a");
  expect(request.expectedVersion).toBe("7");
  const values = { ...request, ...inventorySelectionValues("DECIDE_SUBSTITUTION", workspace.references, "substitutionApprovalId", "offer-a"), decision: "APPROVED" };
  const command = buildInventoryCommand(action("DECIDE_SUBSTITUTION"), values, [], keys);
  expect(command).toEqual({ ...keys, action: "DECIDE_SUBSTITUTION", substitutionApprovalId: "offer-a", expectedVersion: 4, decision: "APPROVED" });
});

test("A substitution without a server version cannot be submitted by inventing a default", () => {
  const values = { ...inventorySelectionValues("DECIDE_SUBSTITUTION", workspace.references, "substitutionApprovalId", "missing-offer"), decision: "APPROVED" };
  expect(values.expectedVersion).toBe(undefined);
  expect(() => buildInventoryCommand(action("DECIDE_SUBSTITUTION"), values, [], keys)).toThrow();
});

test("Search progress and incident follow-up bind their independent server versions",()=>{
 const refs={...workspace.references,requestItems:[{...workspace.references.requestItems[0]!,searchVersion:12,searchStatus:"FOUND"}],incidents:[{id:"incident-a",label:"Insiden sintetis",version:3,status:"OPEN"}]};
 const search={...inventorySelectionValues("UPDATE_REQUEST_SEARCH",refs,"requestItemId","request-line-a"),notes:"Barang tersedia di gudang sumber"};
 expect(buildInventoryCommand(action("UPDATE_REQUEST_SEARCH"),search,[],keys)).toMatchObject({expectedVersion:12,status:"FOUND"});
 const incident={...inventorySelectionValues("INVESTIGATE_INCIDENT",refs,"incidentId","incident-a"),status:"INVESTIGATING",notes:"Pemeriksaan fisik dimulai"};
 expect(buildInventoryCommand(action("INVESTIGATE_INCIDENT"),incident,[],keys)).toMatchObject({incidentId:"incident-a",expectedVersion:3});
});

test("Catalog forms preserve exact conversion factors and do not accept an invented item version",()=>{
 expect(buildInventoryCommand(action("SET_ITEM_UOM_CONVERSION"),{itemId:"item-a",alternativeUomId:"uom-a",factor:"2.5000000001"},[],keys)).toMatchObject({factor:"2.5000000001"});
 expect(()=>buildInventoryCommand(action("SET_ITEM_CLASSIFICATION"),{itemId:"item-a",expectedVersion:""},[],keys)).toThrow();
 const html=dialog("CREATE_LOT");expect(html).toContain('type="date"');expect(html).toContain('id="inventory-expiryDate-header"');
 const capacity=buildInventoryCommand(action("CONFIGURE_LOCATION_CAPACITY"),{locationId:"27",expectedVersion:"2",capacityMethod:"MANUAL",capacityItemId:"old-item",capacityQuantity:"15",manualOccupancy:"FULL",notes:"Lokasi diperiksa penuh"},[],keys);
 expect(capacity).toMatchObject({capacityMethod:"MANUAL",manualOccupancy:"FULL",expectedVersion:2});expect("capacityQuantity" in capacity).toBe(false);
});

test("Material selection binds the exact issued balance and updates it when the selected issue changes", () => {
  let values = { quantity: "0.000001", ...inventorySelectionValues("CONSUME_MATERIAL", workspace.references, "materialIssueId", "material-a") };
  expect(buildInventoryCommand(action("CONSUME_MATERIAL"), values, [], keys)).toEqual({ ...keys, action: "CONSUME_MATERIAL",
    materialIssueId: "material-a", sourceBalanceId: "field-balance-a", quantity: "0.000001", presenceMove: false });
  values = { ...values, ...inventorySelectionValues("CONSUME_MATERIAL", workspace.references, "materialIssueId", "material-b") };
  expect(buildInventoryCommand(action("CONSUME_MATERIAL"), values, [], keys)).toMatchObject({ materialIssueId: "material-b", sourceBalanceId: "field-balance-b" });
});

test("Material return retains the issued balance, chosen destination and exact partial quantity", () => {
  const values = { ...inventorySelectionValues("RETURN_MATERIAL", workspace.references, "materialIssueId", "material-a"),
    quantity: "1.123456", "destination.locationId": "27", "destination.ownerPartyId": "company-party",
    "destination.conditionCode": "GOOD", "destination.availabilityState": "AVAILABLE" };
  expect(buildInventoryCommand(action("RETURN_MATERIAL"), values, [], keys)).toEqual({ ...keys, action: "RETURN_MATERIAL",
    materialIssueId: "material-a", sourceBalanceId: "field-balance-a", quantity: "1.123456", presenceMove: false,
    destination: { locationId: 27, ownerPartyId: "company-party", conditionCode: "GOOD", availabilityState: "AVAILABLE" } });
});

test("Stock count preserves a BIGINT balance version instead of rounding it through Number", () => {
  const references = { ...workspace.references, positions: [{ ...workspace.references.positions[0]!, version: "9007199254740993" }] };
  const values = { ...inventorySelectionValues("COUNT", references, "balanceId", "balance-a"), quantity: "0.000001",
    presence: "true", countedAt: "2026-11-28T10:00" };
  expect(buildInventoryCommand(action("COUNT"), values, [], keys)).toMatchObject({ action: "COUNT", balanceId: "balance-a",
    expectedVersion: "9007199254740993", quantity: "0.000001", presence: true });
});

test("Material dialogs keep the derived balance hidden and expose labelled business inputs", () => {
  for (const name of ["CONSUME_MATERIAL", "RETURN_MATERIAL"]) {
    const html = dialog(name);
    expect(html).toContain('aria-label="Penyerahan bahan"');
    expect(html).toContain('id="inventory-quantity-header"');
    expect(html.includes('id="inventory-sourceBalanceId-header"')).toBe(false);
    expect(html.includes('id="inventory-expectedVersion-header"')).toBe(false);
    expect(html).toContain('aria-label="Tutup dialog"');
  }
});

test("Opening material usage from a selected row carries that issue into the form", () => {
  const html = dialog("CONSUME_MATERIAL", { id: "material-a", item: "Bahan sintetis", remainingQuantity: "3.000001" });
  expect(html).toContain("Bahan diterima sintetis A");
});

test("Substitution and request revision dialogs do not expose an editable document version", () => {
  for (const name of ["PROPOSE_SUBSTITUTION", "DECIDE_SUBSTITUTION", "REVISE_REQUEST"]) {
    const html = dialog(name, { id: "request-a", items: [{ id: "request-line-a" }] });
    expect(html.includes('id="inventory-expectedVersion-header"')).toBe(false);
    expect(html).toContain('aria-label="Tutup dialog"');
    expect(html).toContain("Simpan");
  }
});
