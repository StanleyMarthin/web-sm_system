import { z } from "zod";

const id = z.string().trim().min(1).max(36);
const operation = { operationKey: z.string().trim().min(1).max(100), businessEventKey: z.string().trim().min(1).max(100) };
const quantity = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/u);
const factor = z.string().regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,10})?$/u).refine(value => /[1-9]/u.test(value), "Factor must be positive.");

export const catalogCommands = [
  z.object({ ...operation, action: z.literal("REGISTER_PARTY"), partyType: z.enum(["EMPLOYEE","CUSTOMER","DIVISION","VENDOR"]), referenceId: z.string().trim().min(1).max(50) }).strict(),
  z.object({ ...operation, action: z.literal("SAVE_ITEM_GROUP"), code: z.string().trim().min(1).max(50), name: z.string().trim().min(1).max(255), active: z.boolean().default(true) }).strict(),
  z.object({ ...operation, action: z.literal("SAVE_ITEM_CATEGORY"), code: z.enum(["TOOLS", "BAHAN", "SPARE_PART", "CONSUMABLE"]), name: z.string().trim().min(1).max(255), active: z.boolean().default(true) }).strict(),
  z.object({ ...operation, action: z.literal("SET_ITEM_CLASSIFICATION"), itemId: id, expectedVersion: z.number().int().positive(), groupId: id.nullable(), categoryId: id.nullable() }).strict(),
  z.object({ ...operation, action: z.literal("SAVE_ITEM_CONDITION"), code: z.string().trim().regex(/^[A-Z0-9_]{1,30}$/u), name: z.string().trim().min(1).max(100), active: z.boolean(), usable: z.boolean() }).strict(),
  z.object({ ...operation, action: z.literal("MAP_ITEM_PANEL"), itemId: id, masterPanelId: z.number().int().positive(), compatibilityType: z.enum(["COMPATIBLE", "CONDITIONAL", "INCOMPATIBLE"]), verified: z.boolean() }).strict(),
  z.object({ ...operation, action: z.literal("SET_ITEM_ALTERNATIVE"), itemId: id, alternativeItemId: id, active: z.boolean(), notes: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ ...operation, action: z.literal("SAVE_UOM"), code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,29}$/u).transform(value => value.toUpperCase()), name: z.string().trim().min(1).max(100), dimension: z.string().trim().min(1).max(30), decimalAllowed: z.boolean(), active: z.boolean().default(true) }).strict(),
  z.object({ ...operation, action: z.literal("SET_ITEM_UOM_CONVERSION"), itemId: id, alternativeUomId: id, factor }).strict(),
  z.object({ ...operation, action: z.literal("CREATE_LOT"), itemId: id, lotNumber: z.string().trim().min(1).max(100), manufacturedDate: z.iso.date().nullable().optional(), expiryDate: z.iso.date().nullable().optional() }).strict(),
  z.object({ ...operation, action: z.literal("CONFIGURE_LOCATION_CAPACITY"), locationId: z.number().int().positive(), expectedVersion: z.number().int().positive(), capacityMethod: z.enum(["NONE", "QUANTITY", "MANUAL"]), capacityItemId: id.nullable().optional(), capacityQuantity: quantity.nullable().optional(), manualOccupancy: z.enum(["AVAILABLE", "FULL", "UNKNOWN"]), parentLocationId: z.number().int().positive().nullable().optional(), notes: z.string().trim().min(1).max(2000) }).strict(),
] as const;

export type InventoryCatalogCommand = z.infer<typeof catalogCommands[number]>;
