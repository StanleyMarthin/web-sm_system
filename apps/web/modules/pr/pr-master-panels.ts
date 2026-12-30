import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";

export interface PrWarehouseSource {
  id:string;label:string;carId:string;divisionId:number;itemId:string;itemName:string;uom:string;
  masterPanelId:number|null;countdownId:string|null;
}

export function resolvePrWarehouseSource(entry:Record<string,unknown>,carId:string,divisionId:number):PrWarehouseSource|null {
  const quantity=(value:unknown)=>{
    const parts=/^(\d+)(?:\.(\d{1,6}))?$/u.exec(String(value??""));
    return parts?BigInt(parts[1])*1_000_000n+BigInt((parts[2]??"").padEnd(6,"0")):null;
  };
  const required=quantity(entry.quantity),fulfilled=quantity(entry.fulfilledQuantity);
  if(entry.carId!==carId||Number(entry.divisionId)!==divisionId||!entry.id||!entry.itemId||!entry.itemName||!entry.uom||
    required===null||fulfilled===null||required<=fulfilled||entry.purpose==="STORE"||["CANCELLED","REJECTED","CLOSED"].includes(String(entry.requestStatus)))return null;
  return{id:String(entry.id),label:String(entry.label??entry.itemName),carId,divisionId,itemId:String(entry.itemId),itemName:String(entry.itemName),uom:String(entry.uom),
    masterPanelId:entry.masterPanelId==null?null:Number(entry.masterPanelId),countdownId:entry.countdownId==null?null:String(entry.countdownId)};
}

export function flattenPrMasterPanels(records: UnitPanelRecord[]): UnitPanelRecord[] {
  return records.flatMap((record) => [record, ...flattenPrMasterPanels(record.children)]);
}

export function resolvePrMasterSelection(carId: string, ids: Array<number | null>, records: UnitPanelRecord[], sources:Array<PrWarehouseSource|undefined>=[]) {
  const selected = ids.map((id,index) => sources[index]?.carId===carId
    ? {id:sources[index]!.masterPanelId,name:sources[index]!.itemName}
    : records.find((record) => record.id === id && record.carId === carId && record.isActive));
  if (!carId || selected.length === 0 || selected.some((record) => !record)) {
    throw new Error("Pilih nama sparepart dari master data unit untuk setiap item.");
  }
  const names = selected.map((record) => record!.name);
  const firstId = selected[0]!.id;
  return { names, panelId: selected.every((record) => record!.id === firstId) ? firstId : null };
}
