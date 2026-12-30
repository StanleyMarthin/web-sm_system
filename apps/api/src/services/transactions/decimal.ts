export function parseDecimal(value: string, scale = 6): bigint {
  if (!Number.isInteger(scale) || scale < 0 || scale > 10 || typeof value !== "string") throw new Error("INVALID_DECIMAL");
  const match = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(value);
  if (!match || (match[3]?.length ?? 0) > scale) throw new Error("INVALID_DECIMAL");
  return (match[1] ? -1n : 1n) * BigInt(match[2] + (match[3] ?? "").padEnd(scale, "0"));
}

export function formatDecimal(value: bigint, scale = 6): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > 10) throw new Error("INVALID_DECIMAL");
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, "0");
  return `${value < 0n ? "-" : ""}${scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits}`;
}

export function parseQuantity(value: string): bigint {
  const quantity = parseDecimal(value);
  if (quantity > 999999999999999999n || quantity < -999999999999999999n) throw new Error("QUANTITY_OVERFLOW");
  return quantity;
}

export const formatQuantity = (value: bigint): string => {
  const result = formatDecimal(value);
  parseQuantity(result);
  return result;
};
export const addQuantity = (left: string, right: string): string => formatQuantity(parseQuantity(left) + parseQuantity(right));
export const compareQuantity = (left: string, right: string): number => {
  const a = parseQuantity(left), b = parseQuantity(right);
  return a < b ? -1 : a > b ? 1 : 0;
};
