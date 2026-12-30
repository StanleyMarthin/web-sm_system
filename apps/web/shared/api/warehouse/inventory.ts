import type { InventoryCommand, InventoryCommandResult, InventoryWorkspace } from "@smsystem/contracts/inventory";
import { getApiBaseUrl } from "@/shared/api/config/config";
import type {ServerListQuery} from "@/shared/ui/server-list-query";

export async function fetchInventoryWorkspace(cookie: string, section: string, own = false, offset=0,filters:ServerListQuery={}) {
  try {
    const params=new URLSearchParams({offset:String(offset),limit:"25",...(own?{scope:"own"}:{}),...Object.fromEntries(Object.entries(filters).filter(([,value])=>value))});
    const response = await fetch(`${getApiBaseUrl()}/api/inventory/${encodeURIComponent(section)}?${params}`, { headers: { cookie }, cache: "no-store" });
    const body = await response.json();
    return { status: response.status, data: response.ok && body.success ? body.data as InventoryWorkspace : null, message: typeof body.message === "string" ? body.message : "Data inventory tidak dapat dimuat." };
  } catch { return { status: 503, data: null, message: "Layanan inventory belum dapat dihubungi. Muat ulang untuk mencoba kembali." }; }
}

export class InventoryRequestError extends Error{
  constructor(message:string,public readonly status:number,public readonly code:string){super(message);}
  get resultUncertain(){return this.status>=500||this.status===408||this.code==="INVENTORY_RESPONSE_UNCERTAIN";}
}
const inventoryErrors:Record<string,string>={
 INVENTORY_FUTURE_POSTING:"Waktu kejadian belum terjadi. Periksa tanggal dan jam yang diisi.",
 INVENTORY_UOM_NOT_CONFIGURED:"Satuan dasar barang belum terdaftar atau tidak aktif. Minta petugas gudang melengkapi satuan sebelum memproses barang.",
 INVENTORY_UOM_FRACTION_FORBIDDEN:"Satuan barang ini hanya mengizinkan jumlah bulat. Periksa jumlah dan satuan yang dipilih.",
 INVENTORY_HANDOVER_REQUIRED:"Barang belum diserahterimakan. Proses serah terima di menu Purchase terlebih dahulu.",
 INVENTORY_PURCHASE_COMMAND_REQUIRED:"Status barang ini diperbarui melalui proses penerimaan dan serah terima di menu Purchase.",
 INVENTORY_HANDOVER_DESTINATION_INVALID:"Serah terima belum dapat diproses. Muat ulang data lalu coba lagi.",
 INVENTORY_UOM_DEFINITION_IMMUTABLE:"Kode satuan sudah terdaftar. Dimensi dan izin jumlah pecahan harus sama dengan data awal. Periksa kedua isian tersebut, atau gunakan kode baru.",
 INVENTORY_PARTY_REFERENCE_INVALID:"Pilihan pemilik atau penanggung jawab belum sesuai. Pilih data yang tersedia pada daftar.",
 INVENTORY_PARTY_REFERENCE_NOT_FOUND:"Data sudah tidak aktif atau tidak ditemukan. Muat ulang dan pilih karyawan, pelanggan, divisi, atau vendor yang aktif.",
 INVENTORY_REPLENISHMENT_WAREHOUSE_REQUIRED:"Lokasi belum terhubung ke gudang. Lengkapi gudang pada lokasi, lalu coba kembali.",
 INVENTORY_REPLENISHMENT_WAREHOUSE_CHANGED:"Gudang pada lokasi sudah berubah atau tidak aktif. Muat ulang dan pilih lokasi gudang yang aktif.",
 INVENTORY_REPLENISHMENT_POLICY_REVIEW_REQUIRED:"Ada beberapa aturan stok untuk barang dalam gudang ini. Minta admin gudang memeriksa aturan sebelum menyimpan.",
 INVENTORY_REPLACEMENT_NOT_FOUND:"Catatan penggantian tidak ditemukan. Muat ulang lalu pilih catatan yang sesuai.",
 INVENTORY_REPLACEMENT_CLOSED:"Part lama sudah diproses atau sedang menunggu persetujuan. Muat ulang dan periksa statusnya.",
 INVENTORY_REPLACEMENT_MOVEMENT_NOT_FOUND:"Bukti penerimaan atau pemasangan tidak ditemukan. Muat ulang dan pilih bukti yang tercatat.",
 INVENTORY_REPLACEMENT_REVERSED_MOVEMENT:"Bukti pergerakan sudah dikoreksi. Pilih bukti penerimaan dan pemasangan yang masih berlaku.",
 INVENTORY_PART_ALLOCATION_SELECTION_REQUIRED:"Stok ini sudah dialokasikan ke panel. Pilih alokasi yang akan dipindahkan atau diserahkan.",
 INVENTORY_PART_ALLOCATION_EXCEEDS_STOCK:"Jumlah alokasi melebihi stok yang belum dialokasikan. Periksa alokasi aktif dan kurangi jumlahnya.",
 INVENTORY_PART_ALLOCATION_EXCEEDED:"Jumlah melebihi alokasi yang dipilih. Periksa jumlah atau pilih alokasi yang sesuai.",
 INVENTORY_PART_ALLOCATION_ALREADY_ACTIVE:"Stok ini sudah memiliki alokasi aktif untuk panel tersebut. Buka alokasi yang ada sebelum membuat perubahan.",
 INVENTORY_PART_ALLOCATION_NOT_FOUND:"Alokasi tidak ditemukan atau sudah berubah. Muat ulang dan pilih alokasi aktif.",
 INVENTORY_PART_ALLOCATION_CLOSED:"Alokasi sudah ditutup. Muat ulang untuk melihat riwayat terbaru.",
 INVENTORY_PART_ALLOCATION_UNIT_MISMATCH:"Alokasi dan barang harus sesuai dengan unit tujuan. Periksa unit dan Master Panel yang dipilih.",
 INVENTORY_PART_ALLOCATION_DESTINATION_PANEL_REQUIRED:"Pilih Master Panel tujuan untuk alokasi yang dipindahkan antarunit.",
 INVENTORY_PART_ALLOCATION_REQUEST_MISMATCH:"Alokasi harus sesuai dengan unit dan panel pada permintaan. Pilih alokasi untuk permintaan ini.",
 INVENTORY_PART_ALLOCATION_DISPOSITION_REQUIRES_RELEASE:"Barang masih dialokasikan untuk panel. Lepaskan atau rekonsiliasi alokasinya sebelum mencatat pemakaian atau kehilangan.",
 INVENTORY_PART_ALLOCATION_DESTINATION_ALREADY_ACTIVE:"Posisi tujuan sudah memiliki alokasi untuk panel ini. Rekonsiliasi alokasi tujuan sebelum memindahkan barang.",
 INVENTORY_PART_ALLOCATION_REVERSAL_COORDINATION_REQUIRED:"Riwayat alokasi sudah berubah setelah perpindahan. Rekonsiliasi alokasi terkait sebelum membalik transaksi.",
 INVENTORY_READY_RESERVATION_REQUIRED:"Reservasikan barang terlebih dahulu sebelum menandainya siap diserahkan.",
 INVENTORY_REALLOCATION_CHECKER_REQUIRED:"Perpindahan reservasi harus diperiksa petugas lain yang berwenang. Minta bantuan pemeriksa gudang.",
 INVENTORY_REPLACEMENT_CONTEXT_MISMATCH:"Bukti barang dan unit belum cocok. Periksa penerimaan part lama, pemasangan pengganti, atau transfer yang dipilih.",
 INVENTORY_REPLACEMENT_IDENTITY_MISMATCH:"Barang pengganti harus sesuai dengan jenis barang dan pemilik pada transfer awal.",
 INVENTORY_REPLACEMENT_QUANTITY_EXCEEDED:"Jumlah melebihi bukti penerimaan atau pemasangan yang belum ditautkan. Periksa jumlah dan riwayat penggantian atau transfer.",
 INVENTORY_REPLACEMENT_REVERSAL_COORDINATION_REQUIRED:"Pergerakan sudah terkait penggantian part. Rekonsiliasi catatan penggantian sebelum mengoreksi pergerakan.",
 INVENTORY_INCIDENT_INVESTIGATION_REQUIRED:"Catat investigasi terlebih dahulu sebelum menyelesaikan insiden. Muat ulang jika insiden sudah selesai.",
 INVENTORY_POSITIVE_QUANTITY_REQUIRED:"Isi jumlah lebih dari nol. Jumlah nol hanya berlaku untuk wadah kosong yang identitas dan keberadaannya masih tercatat.",
 INVENTORY_REQUEST_CLOSED:"Permintaan sudah selesai atau ditutup. Pilih permintaan yang masih terbuka.",
 INVENTORY_INSUFFICIENT_STOCK:"Stok tersedia belum mencukupi. Periksa saldo dan jumlah yang akan diserahkan.",
 INVENTORY_VERSION_CONFLICT:"Data telah berubah. Tutup formulir, muat ulang, lalu periksa data terbaru.",
 INVENTORY_DOCUMENT_CHANGED:"Permintaan telah berubah. Tutup formulir, muat ulang, lalu periksa jumlah dan persetujuan terbaru.",
 DOCUMENT_VERSION_CONFLICT:"Permintaan telah berubah. Muat ulang untuk memproses versi terbaru.",
 INVENTORY_FORBIDDEN:"Anda belum memiliki akses untuk tindakan ini. Hubungi admin jika akses diperlukan.",
 FINAL_APPROVAL_REQUIRED:"Permintaan belum mendapat persetujuan akhir. Selesaikan approval terlebih dahulu.",
 INVENTORY_CUSTOMER_UNIT_MISMATCH:"Barang milik pelanggan tidak dapat digunakan untuk unit lain. Pilih barang milik unit yang sesuai.",
 INVENTORY_CUSTOMER_OWNER_MISMATCH:"Barang milik pelanggan tidak dapat digunakan untuk unit lain. Pilih barang milik pelanggan dan unit yang sesuai.",
 INVENTORY_REQUEST_UNIT_MISMATCH:"Barang atau Stock Card tujuan tidak sesuai dengan unit permintaan. Periksa unit dan asal barang yang dipilih.",
 INVENTORY_LOAN_RETURN_EXCEEDED:"Jumlah pengembalian melebihi sisa pinjaman. Periksa riwayat pengembalian.",
 INVENTORY_RETURN_EXCEEDED:"Jumlah pengembalian melebihi sisa pinjaman. Periksa riwayat pengembalian dan kurangi jumlahnya.",
 INVENTORY_LOAN_DEADLINE_REQUIRED:"Isi deadline pengembalian setelah waktu sekarang untuk setiap barang yang dipinjam.",
 INVENTORY_LOAN_CUSTODIAN_MISMATCH:"Penanggung jawab barang harus sesuai dengan peminjam pada permintaan. Periksa pilihan penerima.",
 INVENTORY_LOAN_CUSTODY_MISMATCH:"Barang tidak berada pada penanggung jawab pinjaman yang dipilih. Periksa posisi barang dan riwayat perpindahan tanggung jawab.",
 INVENTORY_CUSTODY_RECIPIENT_MISMATCH:"Penanggung jawab tujuan harus sesuai dengan karyawan penerima. Periksa kedua pilihan tersebut.",
 INVENTORY_MATERIAL_CUSTODIAN_MISMATCH:"Penanggung jawab bahan harus sesuai dengan pemohon. Periksa penerima bahan yang dipilih.",
 INVENTORY_MATERIAL_QUANTITY_EXCEEDED:"Jumlah melebihi sisa bahan yang belum dipakai atau dikembalikan. Periksa riwayat dan kurangi jumlahnya.",
 INVENTORY_MATERIAL_POSITION_MISMATCH:"Posisi bahan tidak sesuai dengan penyerahan yang dipilih. Muat ulang dan pilih penyerahan bahan yang benar.",
 INVENTORY_FULFILLMENT_EXCEEDED:"Jumlah penyerahan melebihi sisa permintaan. Periksa penyerahan sebelumnya atau revisi permintaan terlebih dahulu.",
 INVENTORY_RESERVATION_EXCEEDED:"Jumlah reservasi melebihi stok bebas atau sisa permintaan. Periksa reservasi aktif dan kurangi jumlahnya.",
 INVENTORY_REVISION_BELOW_FULFILLED:"Jumlah revisi tidak boleh lebih kecil dari barang yang sudah diserahkan. Periksa riwayat penyerahan.",
 INVENTORY_IDENTITY_CANNOT_SPLIT:"Keberadaan barang fisik harus dipindahkan utuh. Periksa jumlah isi dan identitas barang atau wadahnya.",
 INVENTORY_INDIVIDUAL_QUANTITY:"Barang dengan identitas individual harus diproses satu utuh. Isi jumlah 1 dan pilih identitas barang yang benar.",
 INVENTORY_PHYSICAL_IDENTITY_MISMATCH:"Identitas fisik barang tidak sesuai dengan posisi asal. Muat ulang lalu pilih barang yang sama.",
 INVENTORY_ASSEMBLY_INCOMPLETE:"Komponen set belum lengkap sesuai standar. Periksa isi standar dan posisi setiap komponen sebelum memindahkan set.",
 INVENTORY_ASSEMBLY_GROUP_COMMAND_REQUIRED:"Barang masih terpasang dalam satu set. Gunakan tindakan untuk satu set, atau lepaskan komponen yang akan diproses.",
 INVENTORY_LATE_POSTING_REQUIRES_RECONCILIATION:"Waktu transaksi mendahului opname yang sudah disesuaikan. Minta petugas melakukan rekonsiliasi sebelum mencatat transaksi ini.",
};
export async function executeInventoryCommand(command:InventoryCommand):Promise<InventoryCommandResult>{
 let response:Response;
 try{response=await fetch(`${getApiBaseUrl()}/api/inventory/commands`,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)});}
 catch{throw new InventoryRequestError("Koneksi terputus. Isian tetap tersedia. Kirim kembali dengan data yang sama untuk memeriksa hasil transaksi.",503,"INVENTORY_NETWORK_UNAVAILABLE");}
 const body=await response.json().catch(()=>null);
 if(response.ok&&(!body?.success||!body.data?.id))throw new InventoryRequestError("Hasil transaksi belum dapat dibaca. Periksa kembali dengan data yang sama agar transaksi tidak tercatat dua kali.",response.status,"INVENTORY_RESPONSE_UNCERTAIN");
 if(!response.ok||!body?.success){
  const code=typeof body?.errorCode==="string"?body.errorCode:"INVENTORY_UNAVAILABLE";
  const message=inventoryErrors[code]??(response.status===401?"Sesi Anda berakhir. Masuk kembali sebelum melanjutkan.":response.status===403?inventoryErrors.INVENTORY_FORBIDDEN:code.includes("INSUFFICIENT")?inventoryErrors.INVENTORY_INSUFFICIENT_STOCK:code.startsWith("FINAL_APPROVAL")?inventoryErrors.FINAL_APPROVAL_REQUIRED:response.status>=500?"Layanan belum dapat memastikan hasil transaksi. Isian tetap tersedia. Coba kirim kembali dengan data yang sama.":"Transaksi belum tersimpan. Periksa barang, jumlah, lokasi, dan dokumen yang dipilih. Hubungi admin jika masalah berlanjut.");
  throw new InventoryRequestError(message,response.status,code);
 }
 return body.data as InventoryCommandResult;
}
