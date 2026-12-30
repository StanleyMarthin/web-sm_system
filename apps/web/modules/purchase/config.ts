import type { PurchaseSection } from "@smsystem/contracts/purchase";
export const purchaseSectionLabels:Record<PurchaseSection,string>={overview:"Ringkasan",requests:"Permintaan pembelian",assignments:"Penugasan",sourcing:"Penawaran harga",orders:"Purchase Order",shipments:"Pengiriman",receiving:"Penerimaan & QC",handovers:"Serah terima",returns:"Retur pembelian",wov:"Pekerjaan vendor",vendors:"Daftar vendor",reports:"Laporan"};
export const purchaseNavigation:Array<{label:string;sections:PurchaseSection[]}>=[
 {label:"Ringkasan",sections:["overview"]},
 {label:"Pengadaan",sections:["requests","assignments","sourcing","orders"]},
 {label:"Penerimaan",sections:["shipments","receiving","handovers","returns"]},
 {label:"Pekerjaan vendor",sections:["wov"]},
 {label:"Vendor",sections:["vendors"]},
 {label:"Laporan",sections:["reports"]},
];
export const purchaseSectionHelp:Record<PurchaseSection,string>={overview:"Pantau permintaan dan pembelian yang perlu ditindaklanjuti.",requests:"Terima pengajuan yang sudah disetujui, lalu tentukan siapa yang menanganinya.",assignments:"Bagikan pekerjaan pencarian barang dan administrasi kepada tim.",sourcing:"Catat penawaran vendor untuk membandingkan harga sebelum membuat PO.",orders:"Siapkan pesanan dan pantau persetujuan sebelum melakukan pembelian.",shipments:"Catat pengiriman dan pantau perkiraan kedatangan barang.",receiving:"Cocokkan barang yang tiba dengan PO, lalu catat hasil pemeriksaan QC.",handovers:"Serahkan barang yang lolos QC kepada penerima.",returns:"Catat barang yang dikembalikan dan tindak lanjutnya dengan vendor.",wov:"Kelola penugasan vendor, hasil pekerjaan, dan perbaikan yang masih diperlukan.",vendors:"Kelola vendor yang digunakan untuk pembelian dan pekerjaan jasa.",reports:"Tinjau pesanan dan nilai pembelian berdasarkan transaksi yang tercatat."};
