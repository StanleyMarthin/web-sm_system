import { redirect } from "next/navigation";
import { purchaseReportQuerySchema,type PurchaseReportResult } from "@smsystem/contracts/purchase-reports";
import { getApiBaseUrl } from "@/shared/api/config/config";
import { reportPeriod } from "@/shared/format/report-period";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { PurchaseReportsShell } from "./purchase-reports-shell";

export async function PurchaseReportsContent({cookie,params}:{cookie:string;params:Record<string,string|string[]|undefined>}){
  let period:ReturnType<typeof reportPeriod>;
  try{period=reportPeriod(params);}catch{return <ModuleUnavailableState module="Purchase" title="Periksa periode laporan" message="Pilih tanggal kalender yang valid, berurutan, dan tidak lebih dari 366 hari." backHref="/purchase?section=reports" backLabel="Buka periode bulan ini"/>;}
  const parsed=purchaseReportQuerySchema.safeParse({report:params.report??"workload",from:period.fromTimestamp,to:period.toTimestamp,offset:params.offset??0,limit:25,search:params.search,sortBy:params.sortBy,sortDirection:params.sortDirection});
  if(!parsed.success)return <ModuleUnavailableState module="Purchase" title="Periksa pilihan laporan" message="Pilih jenis laporan dan periode yang valid." backHref="/purchase?section=reports" backLabel="Buka kembali laporan"/>;
  let data:PurchaseReportResult|null=null,status=503;
  try{const query=new URLSearchParams(Object.entries(parsed.data).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)]));const response=await fetch(`${getApiBaseUrl()}/api/purchase/reports?${query}`,{headers:{cookie},cache:"no-store"});status=response.status;const body=await response.json();if(response.ok&&body.success)data=body.data;}catch{}
  if(status===401)redirect("/login");if(status===403)redirect("/forbidden");
  if(!data)return <ModuleUnavailableState module="Purchase" title="Laporan belum dapat dimuat" message="Layanan belum dapat memuat laporan. Muat ulang untuk mencoba kembali." backHref="/purchase?section=reports" backLabel="Muat ulang"/>;
  return <PurchaseReportsShell key={`${data.report}:${period.from}:${period.to}:${parsed.data.search??""}:${parsed.data.sortBy??""}:${parsed.data.sortDirection??""}`} result={data} from={period.from} to={period.to} filters={{search:parsed.data.search,sortBy:parsed.data.sortBy,sortDirection:parsed.data.sortDirection}}/>;
}
