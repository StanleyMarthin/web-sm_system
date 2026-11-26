import type { UnitPanelRecord } from "@smsystem/contracts/unit-panel";

export function flattenPrMasterPanels(records: UnitPanelRecord[]): UnitPanelRecord[] {
  return records.flatMap((record) => [record, ...flattenPrMasterPanels(record.children)]);
}

export function resolvePrMasterSelection(carId: string, ids: Array<number | null>, records: UnitPanelRecord[]) {
  const selected = ids.map((id) => records.find((record) => record.id === id && record.carId === carId && record.isActive));
  if (!carId || selected.length === 0 || selected.some((record) => !record)) {
    throw new Error("Pilih nama sparepart dari master data unit untuk setiap item.");
  }
  const names = selected.map((record) => record!.name);
  const firstId = selected[0]!.id;
  return { names, panelId: selected.every((record) => record!.id === firstId) ? firstId : null };
}
