import { expect, test } from "bun:test";
import { inventoryCommandSchema } from "@smsystem/contracts/inventory";
import { assemblyPhysicalIds } from "@/services/inventory/inventory-engine";

test("assembly traversal returns one deterministic complete physical tree", () => {
  const ids = assemblyPhysicalIds("root", [
    { parent_inventory_item_id: "root", component_inventory_item_id: "b" },
    { parent_inventory_item_id: "b", component_inventory_item_id: "c" },
    { parent_inventory_item_id: "root", component_inventory_item_id: "a" },
    { parent_inventory_item_id: "unrelated", component_inventory_item_id: "other" },
  ]);
  expect(ids).toEqual(["a", "b", "c", "root"]);
});

test("assembly traversal rejects a component selected as root, duplicate paths and oversized postings", () => {
  expect(() => assemblyPhysicalIds("root", [{ parent_inventory_item_id: "parent", component_inventory_item_id: "root" }])).toThrow("INVENTORY_ASSEMBLY_ROOT_REQUIRED");
  expect(() => assemblyPhysicalIds("root", [
    { parent_inventory_item_id: "root", component_inventory_item_id: "a" },
    { parent_inventory_item_id: "root", component_inventory_item_id: "a" },
  ])).toThrow("INVENTORY_ASSEMBLY_CYCLE");
  expect(() => assemblyPhysicalIds("root", Array.from({ length: 100 }, (_, index) => ({ parent_inventory_item_id: "root", component_inventory_item_id: String(index) })))).toThrow("INVENTORY_ASSEMBLY_SIZE_EXCEEDED");
});

test("assembly API accepts physical root commands and rejects client supplied posting bypasses", () => {
  const command = { operationKey: "assembly:test", businessEventKey: "assembly:test", action: "MOVE_ASSEMBLY", parentInventoryItemId: "root", destinationLocationId: 1, reason: "Move complete set" };
  expect(inventoryCommandSchema.parse(command).action).toBe("MOVE_ASSEMBLY");
  expect(() => inventoryCommandSchema.parse({ ...command, assemblyRootId: "root" })).toThrow();
  expect(() => inventoryCommandSchema.parse({ ...command, items: [] })).toThrow();
  expect(() => inventoryCommandSchema.parse({ ...command, action: "FULFILL_ASSEMBLY" })).toThrow();
  expect(() => inventoryCommandSchema.parse({ operationKey: "assembly:test", businessEventKey: "assembly:test", action: "SET_ASSEMBLY_COMPONENT", parentItemId: "set", componentItemId: "socket", quantity: "0" })).toThrow();
});
