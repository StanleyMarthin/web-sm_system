import type { PurchaseRow,PurchaseWorkspace } from "@smsystem/contracts/purchase";
import type { PurchaseAction } from "./command-form";

export { formatDecimalQuantity as formatPurchaseDecimal } from "@/shared/format/quantity";
export function formatPurchaseDate(value:string|null|undefined):string{
 if(!value)return "—";
 const date=new Date(value);if(Number.isNaN(date.getTime()))return "—";
 return new Intl.DateTimeFormat("id-ID",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Jakarta"}).format(date);
}
const statusLabels:Record<string,string>={OPEN:"Permintaan baru",HUNTING:"Sedang dicari",ORDERED:"Dipesan",ARRIVED:"Barang tiba",DRAFT:"Draft",DRAFT_REVISION:"Draft revisi",SUBMITTED:"Diajukan",RELEASED:"Siap dibeli",PURCHASED:"Sudah dibeli",DELAYED:"Pengiriman terlambat",IN_TRANSIT:"Dalam pengiriman",SHIPPED:"Dikirim",RECEIVED:"Sudah diterima",COMPLETED:"Selesai",CLOSED:"Selesai",ACTIVE:"Aktif",ENDED:"Selesai",INACTIVE:"Nonaktif",PARTIAL:"Diproses sebagian",REJECTED:"Ditolak",CANCELLED:"Dibatalkan",NOT_FOUND:"Belum ditemukan",APPROVED:"Disetujui",RECORDED:"Tercatat",POSTED:"Tercatat",PENDING:"Menunggu keputusan",WAITING_QC:"Menunggu QC",SENT:"Dikirim ke vendor",PROSES_VENDOR:"Dikerjakan vendor",DONE_VENDOR:"Pekerjaan selesai",ACCEPTED_FOR_PROCESSING:"Diterima Purchasing",CURRENT:"Berlaku",SUPERSEDED:"Telah dikoreksi"};
export const purchaseStatusLabel=(status:string)=>statusLabels[status]??status.replace(/_/gu," ").toLocaleLowerCase("id-ID");
export function purchaseReceiptTracking(references:Pick<PurchaseWorkspace["references"],"items"|"orderItems">,line:Record<string,string>):string|undefined{
 return line.receivedItemId?references.items.find(item=>item.id===line.receivedItemId)?.trackingPolicy:references.orderItems.find(item=>item.id===line.poItemId)?.trackingPolicy;
}
export function canCompletePriceCheck(row:PurchaseRow,references:PurchaseWorkspace["references"]):boolean{
 return (row.intent??references.requestItems.find(item=>item.id===row.id)?.intent)==="PRICE_CHECK"&&!!row.receivedBy&&!['COMPLETED','CANCELLED','REJECTED'].includes(row.status);
}
export function canCompleteHunting(row:PurchaseRow,references:PurchaseWorkspace["references"]):boolean{
 return (row.intent??references.requestItems.find(item=>item.id===row.id)?.intent)==="HUNTING"&&!!row.receivedBy&&!['COMPLETED','CANCELLED','REJECTED'].includes(row.status);
}

export function purchaseInitialValues(action:PurchaseAction,references:PurchaseWorkspace["references"],selected?:PurchaseRow|null):Record<string,string>{
 const values:Record<string,string>={currency:"IDR",method:"NORMAL",active:"ACTIVE",role:"HUNTER",cycleType:"INITIAL",acceptedQty:"0",rejectedQty:"0",assignmentSubjectType:"PR"};
 if(!selected)return values;
 if(action.type.startsWith("order.")&&action.type!=="order.create"||action.type==="receipt.create"){
  const order=references.orders.find(order=>order.id===selected.id);
  if(order){values.poId=order.id;values.expectedVersion=String(order.version);const approval=references.approvalResults.find(result=>result.subjectType==="PO_REVISION"&&result.subjectId===order.pendingRevisionId&&result.version===order.version);if(approval)values.approvalResultId=approval.id;}
 }
 if(action.type==="shipment.track"){const shipment=references.shipments?.find(row=>row.id===selected.id);if(shipment){values.shipmentId=shipment.id;values.expectedVersion=String(shipment.version);}}
 if(action.type==="request.complete-price-check"||action.type==="request.complete-information"||action.type==="request.cancel-remainder"){values.prItemId=selected.id;values.expectedVersion=String(selected.version??"");}
 if(action.type==="request.cancel-remainder"){values.expectedProcessingVersion=String(selected.processingVersion??"");values.quantity=selected.remainingQuantity??"";}
 if(action.type==="assignment.set"){
  if(selected.subjectType==="WOV"||references.wov.some(row=>row.id===selected.id)){values.assignmentSubjectType="WOV";values.wovId=selected.subjectId??selected.id;}
  else values.prItemId=selected.requestItemId??selected.id;
 }
 if(action.type==="sourcing.record")values.prItemId=selected.id;
 if(action.type.startsWith("wov."))values.wovId=selected.id;
 if(action.type==="vendor.save"){values.id=selected.id;values.code=selected.number;values.name=selected.title;values.active=selected.status;values.vendorType=selected.vendorType??"SUPPLIER";values.contactName=selected.contactName??"";values.email=selected.email??"";values.suppliesGoods=selected.suppliesGoods===undefined?"":selected.suppliesGoods?"YES":"NO";values.providesServices=selected.providesServices===undefined?"":selected.providesServices?"YES":"NO";values.contactPhone=selected.contactPhone??"";values.address=selected.address??"";values.notes=selected.notes??"";}
 return values;
}

export const purchaseOptionLabels:Record<string,string>={YES:"Ya",NO:"Tidak",ON_SITE:"Di workshop",OFF_SITE:"Di lokasi vendor",UNKNOWN:"Belum dikonfirmasi",AVAILABLE:"Tersedia",PREORDER:"Perlu dipesan",UNAVAILABLE:"Tidak tersedia",IN_TRANSIT:"Dalam perjalanan",DELAYED:"Terlambat",ARRIVED:"Tiba di tujuan",NORMAL:"Pembelian biasa",EMERGENCY:"Pembelian darurat",ACTIVE:"Aktif",INACTIVE:"Nonaktif",HUNTER:"Pencarian barang",ADMIN:"Administrasi",INITIAL:"Pekerjaan awal",REWORK:"Perbaikan ulang",ACCEPTED:"Barang diterima QC",REJECTED:"Barang ditolak QC",REPLACE:"Ganti barang",CANCEL:"Batalkan pembelian",CREDIT:"Kredit dari vendor"};
export function purchaseApprovalValues(references:PurchaseWorkspace["references"],poId?:string,assignmentId?:string):Record<string,string>{
 const document=poId?references.orders.find(order=>order.id===poId):references.assignments.find(assignment=>assignment.id===assignmentId);
 if(!document)return {expectedVersion:"",approvalResultId:""};
 const subjectId=poId?(document as PurchaseWorkspace["references"]["orders"][number]).pendingRevisionId:document.id;
 const result=references.approvalResults.find(result=>result.subjectType===(poId?"PO_REVISION":"WOV_ASSIGNMENT")&&result.subjectId===subjectId&&result.version===document.version);
 return {expectedVersion:String(document.version),approvalResultId:result?.id??""};
}
export function purchaseQcCorrectionValues(row:Record<string,unknown>|null,employeeId:string,permissions:readonly string[]):Record<string,string>|null{
 if(!row||row.status!=="CURRENT"||typeof row.inspectionId!=="string"||typeof row.inspectorId!=="string"||row.inspectorId===employeeId||!permissions.includes("QC_SUBMIT")||!permissions.includes("QC_VALIDATE"))return null;
 const version=Number(row.sourceVersion);
 if(!Number.isSafeInteger(version)||version<1||typeof row.acceptedQty!=="string"||typeof row.rejectedQty!=="string")return null;
 return {inspectionId:row.inspectionId,expectedVersion:String(version),acceptedQty:row.acceptedQty,rejectedQty:row.rejectedQty,inspectionLabel:typeof row.item==="string"?row.item:"Pemeriksaan terpilih"};
}

export const purchaseRiskDescriptions:Partial<Record<PurchaseAction["type"],string>>={
 "request.complete-price-check":"Cek harga akan ditandai selesai tanpa membuat pesanan. Pastikan hasil penawaran dan keputusan pemohon sudah dicatat.",
 "request.complete-information":"Pencarian barang akan ditandai selesai tanpa membuat pesanan. Pastikan hasil penawaran dan keputusan pemohon sudah dicatat.",
 "request.cancel-remainder":"Sisa kebutuhan PR akan dikurangi sesuai jumlah ini. Jumlah awal dan riwayat tetap tersimpan. Tindakan ini tidak membatalkan PO atau barang yang sudah diterima.",
 "order.release":"PO akan siap untuk dibeli sesuai persetujuan komersial yang berlaku. Periksa vendor, harga, dan jumlah barang.",
 "order.purchase":"Pembelian sesuai PO ini akan dicatat. Pastikan tanggal pembelian dan dokumen pendukung sudah benar.",
 "receipt.create":"Barang akan diterima ke lokasi yang dipilih. Cocokkan jumlah dan kondisi dengan barang yang benar-benar tiba.",
 "receipt.correct-inspection":"Hasil QC lama tetap tercatat. Koreksi membalik hasil sebelumnya dan mencatat hasil baru dengan jumlah total yang sama. Barang yang sudah dipindahkan atau diserahkan perlu diselesaikan melalui proses koreksi terkait.",
 "wov.correct-inspection":"Hasil QC lama tetap tercatat. Koreksi mengubah pembagian jumlah diterima dan ditolak tanpa mengubah jumlah pekerjaan. Pekerjaan yang sudah diproses ulang perlu diselesaikan melalui proses koreksi terkait.",
 "receipt.inspect":"Hasil QC menentukan barang yang dapat diserahkan atau dikembalikan. Periksa jumlah yang diterima dan ditolak.",
 "handover.create":"Penanggung jawab fisik barang akan berpindah ke penerima yang dipilih. Periksa penerima, jumlah, dan lokasi tujuan.",
 "return.create":"Barang akan dikeluarkan untuk dikembalikan ke vendor. Periksa jumlah, alasan, dan penyelesaian pengembaliannya.",
 "wov.release":"Pekerjaan vendor akan dapat dimulai sesuai penugasan yang telah disetujui. Periksa vendor, lingkup pekerjaan, dan nilainya.",
 "wov.inspect":"Hasil QC akan menentukan pekerjaan yang diterima dan yang perlu dikerjakan ulang. Cocokkan dengan hasil pemeriksaan sebenarnya.",
 "wov.dispatch":"Barang akan keluar dari lokasi asal dan berada dalam tanggung jawab vendor. Periksa barang, jumlah, dan penerima di vendor.",
 "wov.return":"Barang akan diterima kembali dari vendor untuk diperiksa QC. Cocokkan jumlah dan hasil pekerjaan dengan barang yang benar-benar tiba.",
};
