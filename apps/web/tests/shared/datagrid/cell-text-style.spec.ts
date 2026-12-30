import { describe, expect, it } from "bun:test";
import { readableCellTextStyle } from "@/shared/datagrid/cell-text-style";

describe("readable grid text", () => {
  it("sizes the displayed formatted text, not its backing id", () => {
    const node = {};
    const column = {};
    let value: unknown = "SANDING";
    const api = { getCellValue: (params: unknown) => {
      expect(params).toEqual({ rowNode: node, colKey: column, useFormatter: true });
      return value;
    } };
    const params = { api, node, column, value: "CORE-ID" };
    expect(readableCellTextStyle(params as never)).toEqual({ fontSize: "13px" });
    value = "x".repeat(100);
    expect(readableCellTextStyle(params as never).fontSize).toBe("13px");
    value = "x".repeat(101);
    expect(readableCellTextStyle(params as never).fontSize).toBe("12px");
    value = "x".repeat(1500);
    expect(readableCellTextStyle(params as never).fontSize).toBe("12px");
    value = null;
    expect(readableCellTextStyle(params as never).fontSize).toBe("13px");
    value = 480;
    expect(readableCellTextStyle(params as never).fontSize).toBe("13px");
  });
});
