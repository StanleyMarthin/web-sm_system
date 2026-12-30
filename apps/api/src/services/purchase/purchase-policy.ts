import type { PurchaseCommand } from "@smsystem/contracts/purchase";
import { permissionCodes } from "@smsystem/permissions";
import { parseQuantity, formatQuantity } from "@/services/transactions/decimal";

export class PurchaseError extends Error {
  constructor(public readonly code: string, public readonly status = 409) { super(code); }
}
export const purchaseCommandPermission: Record<PurchaseCommand["type"], string> = {
  "request.accept": permissionCodes.purchaseAccept,
  "request.complete-price-check":permissionCodes.purchaseSource,
  "request.complete-information":permissionCodes.purchaseSource,
  "request.cancel-remainder":"PR_ORDER",
  "quotation.record":permissionCodes.purchaseSource,
  "carrier.save":permissionCodes.purchaseOrder,
  "responsibility.set": permissionCodes.purchaseAssign, "assignment.set": permissionCodes.purchaseAssign,
  "sourcing.record": permissionCodes.purchaseSource, "vendor.save": permissionCodes.purchaseVendorManage,
  "order.create": permissionCodes.purchaseOrder, "order.revise": permissionCodes.purchaseOrder,
  "order.release": permissionCodes.purchaseOrder, "order.purchase": permissionCodes.purchaseOrder,
  "order.number": permissionCodes.purchaseOrder, "shipment.create": permissionCodes.purchaseOrder,"shipment.track":permissionCodes.purchaseOrder,
  "receipt.create": permissionCodes.purchaseReceive, "receipt.inspect": permissionCodes.qcSubmit,
  "receipt.correct-inspection": permissionCodes.qcValidate,"wov.correct-inspection": permissionCodes.qcValidate,
  "handover.create": permissionCodes.purchaseHandover, "return.create": permissionCodes.purchaseReturn,
  "wov.assign": permissionCodes.purchaseWovManage, "wov.release": permissionCodes.purchaseWovManage,
  "wov.cycle": permissionCodes.purchaseWovManage, "wov.inspect": permissionCodes.qcSubmit,
  "wov.dispatch":permissionCodes.purchaseWovManage,"wov.return":permissionCodes.purchaseWovManage,
};
export function assertPurchasePermission(permissions: readonly string[], permission: string): void {
  if (!permissions.includes(permission)) throw new PurchaseError("FORBIDDEN", 403);
}
export function sumQuantities(values: readonly string[]): string {
  return formatQuantity(values.reduce((sum, value) => sum + parseQuantity(value), 0n));
}
export function assertQuantityWithin(quantity: string, maximum: string, code: string): void {
  const requested = parseQuantity(quantity);
  if (requested <= 0n || requested > parseQuantity(maximum)) throw new PurchaseError(code);
}
export function inspectionQuantities(accepted: string, rejected: string, pending: string): string {
  const total = parseQuantity(accepted) + parseQuantity(rejected);
  if (parseQuantity(accepted) < 0n || parseQuantity(rejected) < 0n || total <= 0n || total > parseQuantity(pending)) throw new PurchaseError("QC_QUANTITY_EXCEEDED");
  return formatQuantity(total);
}
export function assertUnique(values: readonly string[]): void {
  if (new Set(values).size !== values.length) throw new PurchaseError("DUPLICATE_DOCUMENT_LINE", 400);
}
