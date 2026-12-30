import { describe, expect, test } from "bun:test";
import { addQuantity, formatDecimal, parseDecimal, parseQuantity } from "../../src/services/transactions/decimal";
import { documentHash } from "../../src/services/transactions/business-transaction";

describe("exact business quantities", () => {
  test("adds fractional quantities without floating point", () => {
    expect(addQuantity("0.1", "0.2")).toBe("0.300000");
    expect(addQuantity("999999999999.999998", "0.000001")).toBe("999999999999.999999");
    expect(formatDecimal(parseDecimal("-2.50", 2), 2)).toBe("-2.50");
  });
  test("rejects precision loss, exponent and overflow", () => {
    for (const value of ["1e6", "0.0000001", "1000000000000", "NaN", "", "1.", "+1"]) expect(() => parseQuantity(value)).toThrow();
    expect(() => addQuantity("999999999999.999999", "0.000001")).toThrow("QUANTITY_OVERFLOW");
  });
  test("document hash is key ordered and changes with business content", () => {
    expect(documentHash({ b: 2, a: { y: "1", x: true } })).toBe(documentHash({ a: { x: true, y: "1" }, b: 2 }));
    expect(documentHash({ qty: "1" })).not.toBe(documentHash({ qty: "2" }));
    expect(() => documentHash({ qty: undefined })).toThrow("INVALID_OPERATION_PAYLOAD");
  });
});
