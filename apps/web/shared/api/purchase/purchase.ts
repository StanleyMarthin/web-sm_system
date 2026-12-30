import type { PurchaseCommand, PurchaseCommandResult, PurchaseSection, PurchaseWorkspace, PurchaseQueue,PurchaseReadOptions,PurchaseDetailQuery,PurchaseDocumentDetail } from "@smsystem/contracts/purchase";
import { getApiBaseUrl } from "@/shared/api/config/config";
import type { PurchaseReferenceKey,PurchaseReferencePage } from "@smsystem/contracts/purchase-references";

export async function fetchPurchaseReferences<K extends PurchaseReferenceKey>(reference:K,parentId:string,signal?:AbortSignal):Promise<PurchaseReferencePage<K>>{
 const query=new URLSearchParams({reference,parentId,limit:"100"});
 const response=await fetch(`${getApiBaseUrl()}/api/purchase/references?${query}`,{credentials:"include",signal});
 const body=await response.json();
 if(!response.ok||!body.success)throw new Error("Rincian PO belum dapat dimuat. Tutup formulir lalu coba kembali.");
 return body.data as PurchaseReferencePage<K>;
}

export async function fetchPurchaseDetail(query:PurchaseDetailQuery,signal?:AbortSignal):Promise<PurchaseDocumentDetail>{
 const params=new URLSearchParams({section:query.section,id:query.id,offset:String(query.offset),limit:String(query.limit),historyOffset:String(query.historyOffset)});
 let response:Response;
 try{response=await fetch(`${getApiBaseUrl()}/api/purchase/detail?${params}`,{credentials:"include",cache:"no-store",signal});}
 catch(cause){if(signal?.aborted)throw cause;throw new PurchaseRequestError("Rincian dokumen belum dapat dihubungi. Coba muat rincian kembali.",503,"PURCHASE_DETAIL_UNAVAILABLE");}
 const body=await response.json().catch(()=>null);
 if(!response.ok||!body?.success||!body.data){
  const message=response.status===401?"Sesi Anda berakhir. Masuk kembali sebelum memuat rincian.":response.status===403?"Anda belum memiliki izin untuk melihat rincian dokumen ini.":response.status===404?"Dokumen tidak ditemukan. Muat ulang daftar untuk memeriksa data terbaru.":"Rincian dokumen belum dapat dimuat. Coba muat rincian kembali.";
  throw new PurchaseRequestError(message,response.status,typeof body?.errorCode==="string"?body.errorCode:"PURCHASE_DETAIL_UNAVAILABLE");
 }
 return body.data as PurchaseDocumentDetail;
}

export async function fetchPurchaseWorkspace(cookie: string, section: PurchaseSection, page:PurchaseReadOptions = { offset: 0, limit: 100 },queue:PurchaseQueue="all") {
  try {
    const query = new URLSearchParams({ section, offset: String(page.offset??0), limit: String(page.limit??100),queue,...(page.search?{search:page.search}:{}),...(page.status?{status:page.status}:{}),...(page.sortBy?{sortBy:page.sortBy}:{}),...(page.sortDirection?{sortDirection:page.sortDirection}:{}) });
    const response = await fetch(`${getApiBaseUrl()}/api/purchase?${query}`, {
      headers: { cookie }, cache: "no-store",
    });
    const body = await response.json();
    return { status: response.status, data: response.ok && body.success ? body.data as PurchaseWorkspace : null, message: typeof body.message === "string" ? body.message : "Data Purchase tidak dapat dimuat." };
  } catch {
    return { status: 503, data: null, message: "Layanan Purchase belum dapat dihubungi. Muat ulang untuk mencoba kembali." };
  }
}

export class PurchaseRequestError extends Error {
  constructor(message:string,public readonly status:number,public readonly code:string){super(message);}
  get resultUncertain(){return this.status>=500||this.status===408||this.status>=200&&this.status<300;}
}
const purchaseErrors:Record<string,string>={
 INVENTORY_UOM_NOT_CONFIGURED:"Satuan dasar barang belum terdaftar atau tidak aktif. Minta petugas gudang melengkapi satuan sebelum memproses barang.",
 INVENTORY_UOM_FRACTION_FORBIDDEN:"Satuan barang ini hanya mengizinkan jumlah bulat. Periksa jumlah dan satuan yang dipilih.",
 RETURN_VENDOR_MISMATCH:"Barang retur berasal dari vendor berbeda. Buat retur terpisah untuk setiap vendor.",
 INVENTORY_FUTURE_POSTING:"Waktu barang tiba belum terjadi. Periksa tanggal dan jam penerimaan.",
 INVENTORY_LATE_POSTING_REQUIRES_RECONCILIATION:"Tanggal penerimaan mendahului stock opname yang sudah selesai. Hubungi penanggung jawab gudang untuk rekonsiliasi sebelum mencatat penerimaan.",
 CARRIER_CODE_EXISTS:"Kode ekspedisi sudah dipakai. Pilih ekspedisi yang ada atau gunakan kode lain.",
 CARRIER_NOT_FOUND:"Ekspedisi tidak ditemukan. Muat ulang pilihan sebelum menyimpan.",
 CARRIER_NOT_ACTIVE:"Ekspedisi ini tidak aktif. Pilih ekspedisi aktif atau catat nama ekspedisi lain.",
 VENDOR_CAPABILITY_REQUIRED:"Pilih setidaknya satu layanan vendor: menyediakan barang atau menyediakan jasa.",
 PURCHASE_ASSIGNEE_NOT_ELIGIBLE:"Pilih anggota Purchasing yang aktif dan memiliki izin untuk peran penugasan ini.",
 WOV_CLOSED:"WOV sudah selesai atau dibatalkan. Pilih WOV lain yang masih diproses.",
 GR_DISCREPANCY_NOTES_REQUIRED:"Jumlah atau barang yang tiba berbeda dari pesanan. Isi keterangan selisih atau penerimaan bertahap.",
 GR_DISCREPANCY_UOM_MISMATCH:"Satuan barang berbeda dari PO. Periksa identitas barang dan konversi yang disepakati sebelum mencatat penerimaan.",
 GR_WRONG_SKU_ACCEPTANCE_FORBIDDEN:"Barang yang tiba berbeda dari PO dan harus dikembalikan atau diganti. Catat hasil ditolak QC; penerimaan ini tidak memenuhi kebutuhan PR.",
 QUOTATION_DATE_INVALID:"Periksa tanggal penawaran. Batas berlaku harus sama atau setelah tanggal penawaran.",
 QUOTATION_OFFER_MISMATCH:"Vendor dan mata uang harus sesuai dengan dokumen penawaran yang dipilih.",
 PR_PRICE_CHECK_RESULT_REQUIRED:"Catat hasil penawaran sebelum menyelesaikan pencarian barang atau cek harga.",
 PR_PRICE_CHECK_REQUIRED:"Tindakan ini hanya untuk pengajuan pencarian barang atau cek harga.",
 PR_PRICE_CHECK_HAS_ORDER:"Pengajuan sudah dialokasikan ke PO. Periksa pesanan sebelum menutup kebutuhan.",
 PR_CANCEL_COMMITTED_QUANTITY:"Jumlah yang dibatalkan masih terikat draft PO, pesanan, atau penerimaan. Kurangi jumlah pembatalan; komitmen pembelian harus diselesaikan melalui proses PO.",
 PR_CANCEL_VENDOR_DEPENDENCY:"PR masih terkait pekerjaan vendor. Periksa WOV terkait sebelum membatalkan sisa kebutuhan.",
 PR_PROCESSING_VERSION_CONFLICT:"Sisa kebutuhan sudah berubah. Tutup formulir, muat ulang, lalu periksa jumlah terbaru.",
 PR_CLOSED:"Kebutuhan ini sudah selesai atau dibatalkan. Muat ulang untuk melihat hasil terbaru.",
 PR_PROCESSING_ALREADY_COMPLETED:"Hasil kebutuhan ini sudah diselesaikan. Muat ulang untuk melihat hasil yang tersimpan.",
 FORBIDDEN:"Anda belum memiliki akses untuk tindakan ini. Hubungi admin jika akses diperlukan.",
 PURCHASE_ACCEPT_FORBIDDEN:"Pengajuan ini hanya dapat diterima oleh KD Purchase yang berwenang.",
 DOCUMENT_VERSION_CONFLICT:"Dokumen telah berubah. Tutup formulir, muat ulang, lalu periksa data terbaru sebelum mencoba lagi.",
 COMMERCIAL_APPROVAL_POLICY_REQUIRED:"Kebijakan persetujuan komersial belum ditetapkan. Draft tetap dapat disiapkan; hubungi penanggung jawab Purchasing untuk proses rilis.",
 FINAL_APPROVAL_REQUIRED:"Dokumen belum mendapat persetujuan akhir untuk tindakan ini. Selesaikan approval terlebih dahulu.",
 PO_NOT_RELEASED:"PO belum dirilis. Selesaikan approval dan rilis PO sebelum mencatat pembelian.",
 PO_NOT_PURCHASED:"Pembelian PO belum tercatat. Catat pembelian sebelum pengiriman atau penerimaan barang.",
 PO_REVISION_BELOW_RECEIVED:"Jumlah revisi lebih kecil dari barang yang sudah diterima. Periksa riwayat penerimaan PO.",
 PR_OVERALLOCATED:"Alokasi melebihi jumlah PR yang belum dipesan. Kurangi alokasi atau pilih kebutuhan PR lain.",
 QC_CORRECTION_DOCUMENT_CHANGED:"Pemeriksaan sudah berubah. Tutup formulir, muat ulang riwayat, lalu pilih pemeriksaan terbaru.",
 QC_INSPECTION_ALREADY_SUPERSEDED:"Hasil ini sudah dikoreksi. Muat ulang dan pilih pemeriksaan yang masih berlaku.",
 QC_CORRECTION_MAKER_CHECKER_REQUIRED:"Koreksi harus dicatat oleh pemeriksa lain yang memiliki izin validasi QC.",
 QC_CORRECTION_FORBIDDEN:"Anda memerlukan izin pemeriksaan dan validasi QC untuk mencatat koreksi.",
 QC_CORRECTION_TOTAL_MISMATCH:"Jumlah diterima dan ditolak harus sama dengan jumlah total pada pemeriksaan yang dipilih.",
 QC_CORRECTION_COORDINATION_REQUIRED:"Barang sudah dipindahkan, diserahkan, diretur, atau dikerjakan ulang. Periksa proses terkait sebelum mengoreksi hasil QC.",
 QC_CORRECTION_LINEAGE_REQUIRED:"Riwayat perpindahan pemeriksaan ini belum lengkap. Hubungi admin untuk memeriksa hubungan transaksi sebelum koreksi.",
 QC_CORRECTION_LINEAGE_INVALID:"Hubungan pemeriksaan dan perpindahan barang tidak sesuai. Koreksi belum disimpan; hubungi admin untuk memeriksa riwayatnya.",
 QC_INSPECTION_NOT_FOUND:"Pemeriksaan tidak ditemukan pada jenis dokumen ini. Muat ulang riwayat dan pilih pemeriksaan yang sesuai.",
 QC_QUANTITY_EXCEEDED:"Jumlah hasil QC melebihi sisa barang yang belum diperiksa. Periksa kembali jumlah diterima dan ditolak.",
 GR_SHIPMENT_QUANTITY_EXCEEDED:"Jumlah penerimaan melebihi sisa barang pada pengiriman ini. Periksa penerimaan sebelumnya atau pilih pengiriman yang sesuai.",
 GR_SHIPMENT_MISMATCH:"Barang pengiriman tidak sesuai dengan item PO. Pilih pengiriman untuk barang yang sama.",
 SHIPMENT_EVENT_TIME_INVALID:"Waktu kejadian harus sesuai urutan pelacakan dan tidak boleh di masa depan.",
 SHIPMENT_QUANTITY_EXCEEDED:"Jumlah pengiriman melebihi sisa barang pada PO. Periksa pengiriman yang sudah dicatat.",
 RECEIPT_PHYSICAL_ITEMS_REQUIRED:"Lengkapi identitas setiap barang atau wadah yang diterima sesuai cara pelacakannya.",
 RECEIPT_PHYSICAL_QUANTITY_MISMATCH:"Total jumlah pada identitas fisik harus sama dengan jumlah penerimaan. Barang satuan masing-masing berjumlah satu.",
 RECEIPT_PHYSICAL_TYPE_MISMATCH:"Jenis identitas fisik belum sesuai dengan pengaturan barang. Periksa pilihan barang dan cara pelacakannya.",
 RECEIPT_DUPLICATE_SERIAL:"Nomor seri tercantum lebih dari sekali pada penerimaan ini. Periksa setiap identitas barang.",
 PURCHASE_PHYSICAL_WHOLE_POSITION_REQUIRED:"Barang fisik harus dipindahkan lengkap. Periksa jumlah dan identitas barang yang dipilih.",
 PURCHASE_PHYSICAL_SPLIT_QC_FORBIDDEN:"Untuk satu identitas fisik, tentukan seluruh jumlah diterima atau seluruh jumlah ditolak QC.",
 RETURN_SOURCE_QUANTITY_EXCEEDED:"Jumlah retur melebihi bagian penerimaan yang masih berada pada sumber ini. Pilih sumber barang yang sesuai atau kurangi jumlahnya.",
 RETURN_ALLOCATION_LINEAGE_UNAVAILABLE:"Riwayat alokasi barang ini belum cukup untuk memastikan retur. Hubungi admin untuk memeriksa hubungan penerimaan dan penyerahannya.",
 DUPLICATE_BUSINESS_IDENTITY:"Nomor atau identitas transaksi sudah digunakan. Periksa transaksi yang tersimpan sebelum mencoba lagi.",
 INSUFFICIENT_STOCK:"Saldo barang belum mencukupi. Periksa ketersediaan dan jumlah yang akan diproses.",
};
export async function executePurchaseCommand(command:PurchaseCommand):Promise<PurchaseCommandResult>{
 let response:Response;
 try{response=await fetch(`${getApiBaseUrl()}/api/purchase/commands`,{method:"POST",credentials:"include",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)});}
 catch{throw new PurchaseRequestError("Koneksi terputus. Data formulir tetap tersimpan. Coba kirim kembali tanpa mengubah isian untuk memeriksa hasil transaksi.",503,"PURCHASE_NETWORK_UNAVAILABLE");}
 const body=await response.json().catch(()=>null);
 if(!response.ok||!body?.success){
  const code=typeof body?.errorCode==="string"?body.errorCode:"PURCHASE_UNAVAILABLE";
  const message=purchaseErrors[code]??(response.status===401?"Sesi Anda berakhir. Masuk kembali sebelum melanjutkan.":response.status===403?purchaseErrors.FORBIDDEN:code.includes("COMMERCIAL")?purchaseErrors.COMMERCIAL_APPROVAL_POLICY_REQUIRED:code.startsWith("FINAL_APPROVAL")?purchaseErrors.FINAL_APPROVAL_REQUIRED:response.status>=500?"Layanan belum dapat memastikan hasil transaksi. Isian tetap tersedia. Coba kirim kembali dengan data yang sama.":"Transaksi belum tersimpan. Periksa pilihan dokumen dan jumlah, lalu coba lagi. Hubungi admin jika masalah berlanjut.");
  throw new PurchaseRequestError(message,response.status,code);
 }
 return body.data as PurchaseCommandResult;
}
