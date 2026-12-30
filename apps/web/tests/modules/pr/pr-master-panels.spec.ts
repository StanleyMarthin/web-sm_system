import { describe, expect, test } from "bun:test";
import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";
import { flattenPrMasterPanels, resolvePrMasterSelection, resolvePrWarehouseSource } from "../../../modules/pr/pr-master-panels";

const record = (id: number, patch: Partial<UnitPanelRecord> = {}): UnitPanelRecord => ({
  id, carId: "UNIT-1", name: `Part ${id}`, isActive: true, children: [], ...patch,
} as UnitPanelRecord);

describe("PR master choices", () => {
  test("includes nested child parts and preserves exact ids for duplicate names", () => {
    const records = flattenPrMasterPanels([record(1, { children: [record(2, {name: "Bracket"})] }), record(3, { name: "Bracket" })]);
    expect(records.map((part) => part.id)).toEqual([1, 2, 3]);
    expect(resolvePrMasterSelection("UNIT-1", [2], records)).toEqual({ names: ["Bracket"], panelId: 2 });
    expect(resolvePrMasterSelection("UNIT-1", [2, 3], records)).toEqual({ names: ["Bracket", "Bracket"], panelId: null });
  });
  test("rejects missing, foreign-unit and inactive parts", () => {
    const records = [record(1), record(2, { carId: "UNIT-2" }), record(3, { isActive: false })];
    for (const ids of [[], [null], [2], [3], [1, null]]) {
      expect(() => resolvePrMasterSelection("UNIT-1", ids, records)).toThrow();
    }
  });

  test("reuses the canonical Warehouse SKU without requiring an invented Master Panel",()=>{
    const source=resolvePrWarehouseSource({id:"WH-LINE-1",label:"WR-1 · Bolt",carId:"UNIT-1",divisionId:2,itemId:"SKU-1",itemName:"Bolt",uom:"pcs",
      quantity:"0.000002",fulfilledQuantity:"0.000001",requestStatus:"SUBMITTED",purpose:"INSTALL",masterPanelId:null,countdownId:null},"UNIT-1",2);
    expect(source?.itemId).toBe("SKU-1");
    expect(resolvePrMasterSelection("UNIT-1",[null],[],[source!])).toEqual({names:["Bolt"],panelId:null});
    expect(()=>resolvePrMasterSelection("UNIT-2",[null],[],[source!])).toThrow();
  });

  test("does not offer foreign, closed, fulfilled or missing-identity Warehouse demand",()=>{
    const source={id:"WH-LINE-1",carId:"UNIT-1",divisionId:2,itemId:"SKU-1",itemName:"Bolt",uom:"pcs",quantity:"2.000000",fulfilledQuantity:"1.000000",purpose:"INSTALL",requestStatus:"SUBMITTED"};
    for(const patch of [{carId:"UNIT-2"},{divisionId:3},{requestStatus:"CANCELLED"},{fulfilledQuantity:"2.000000"},
      {quantity:"invalid"},{itemId:""},{purpose:"STORE"}]){
      expect(resolvePrWarehouseSource({...source,...patch},"UNIT-1",2)).toBe(null);
    }
  });
});
