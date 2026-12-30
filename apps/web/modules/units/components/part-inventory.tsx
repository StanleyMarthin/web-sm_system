import type { UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import { formatDecimalQuantity } from "@/shared/format/quantity";
import { fmtDateTime, humanizeCodeLabel } from "@/shared/format/humanize";
import { inventoryOptionLabels } from "@/modules/warehouse/inventory-navigation";

const movementLabels: Record<string, string> = {
  ...inventoryOptionLabels, OPENING_BALANCE: "Saldo awal", PURCHASE_RECEIPT: "Penerimaan pembelian",
  LOAN_ISSUE: "Pengambilan / peminjaman", LOAN_RETURN: "Pengembalian ke gudang",
  REVERSAL: "Koreksi pergerakan", HANDOVER: "Serah terima", ADJUSTMENT: "Penyesuaian stok",
};

export function PartInventory({ detail }: { detail: UnitPanelDetail }) {
  const { panel, inventory } = detail;
  return <section className="min-w-0 space-y-5 text-sm" aria-label="Detail dan riwayat part">
    <dl className="grid gap-x-6 sm:grid-cols-2">
      {[["Nama part", panel.name], ["Nomor part", panel.partNumber], ["Komponen", panel.category], ["Bagian", panel.section], ["Jenis", humanizeCodeLabel(panel.nodeType)], ["Jumlah pendataan", String(panel.qty)], ["Kondisi awal", panel.initialCondition], ["Status pendataan", panel.currentStatus], ["Lokasi pendataan", panel.location]].map(([label, value]) => <div key={label} className="min-w-0 border-b border-border py-2"><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 break-words font-medium">{value || "Belum dicatat"}</dd></div>)}
    </dl>
    <section className="space-y-2" aria-label="Posisi part saat ini"><h3 className="font-semibold">Posisi dan penanggung jawab saat ini</h3>
      {!inventory ? <p className="text-muted-foreground">Data gudang belum tersedia atau belum dapat diakses dengan izin Anda.</p> : !inventory.positions.length ? <p className="text-muted-foreground">Belum ada posisi aktif yang tercatat untuk part ini.</p> : <div className="overflow-x-auto border border-border"><table className="w-full text-left"><thead className="bg-muted"><tr>{["Lokasi", "Dipegang / ditanggung oleh", "Jumlah", "Kondisi"].map(label => <th key={label} scope="col" className="p-3 font-medium">{label}</th>)}</tr></thead><tbody>{inventory.positions.map(position => <tr key={position.id} className="border-t border-border"><td className="p-3">{position.location || "Belum dicatat"}</td><td className="p-3">{position.custodian || "Belum dicatat"}</td><td className="p-3 tabular-nums">{formatDecimalQuantity(position.quantity)} {position.uom}</td><td className="p-3">{position.condition ? humanizeCodeLabel(position.condition) : "Belum dicatat"}</td></tr>)}</tbody></table></div>}
    </section>
    <section className="space-y-2" aria-label="Riwayat pergerakan part"><h3 className="font-semibold">Riwayat keluar-masuk dan perpindahan part</h3>
      {!inventory ? <p className="text-muted-foreground">Riwayat gudang belum tersedia atau belum dapat diakses dengan izin Anda.</p> : inventory.historyAvailable === false ? <p className="text-muted-foreground">Riwayat gudang belum dapat dimuat.</p> : !inventory.history.length ? <p className="text-muted-foreground">Belum ada pergerakan gudang yang tercatat untuk part ini.</p> : <div className="overflow-x-auto border border-border"><table className="w-full text-left"><thead className="bg-muted"><tr>{["Waktu kejadian", "Pergerakan", "Dari", "Ke", "Jumlah", "Dicatat oleh"].map(label => <th key={label} scope="col" className="whitespace-nowrap p-3 font-medium">{label}</th>)}</tr></thead><tbody>{inventory.history.map(entry => <tr key={entry.id} className="border-t border-border align-top"><td className="whitespace-nowrap p-3 tabular-nums"><time dateTime={entry.occurredAt}>{fmtDateTime(entry.occurredAt)}</time></td><td className="p-3">{movementLabels[entry.type] ?? humanizeCodeLabel(entry.type)}{entry.reversalOf ? <p className="mt-1 text-xs text-muted-foreground">Koreksi pergerakan sebelumnya</p> : null}</td><td className="p-3"><p>{entry.fromLocation || "-"}</p>{entry.fromCustodian ? <p className="mt-1 text-muted-foreground">{entry.fromCustodian}</p> : null}</td><td className="p-3"><p>{entry.toLocation || "-"}</p>{entry.toCustodian ? <p className="mt-1 text-muted-foreground">{entry.toCustodian}</p> : null}</td><td className="whitespace-nowrap p-3 tabular-nums">{formatDecimalQuantity(entry.quantity)} {entry.uom}</td><td className="p-3">{entry.actor || "Belum dicatat"}</td></tr>)}</tbody></table></div>}
    </section>
    {detail.warnings?.map(warning => <p key={warning} role="status" className="text-muted-foreground">{warning}</p>)}
  </section>;
}
