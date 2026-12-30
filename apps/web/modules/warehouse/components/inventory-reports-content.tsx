import { redirect } from "next/navigation";
import { inventoryReportQuerySchema,type InventoryReportResult } from "@smsystem/contracts/inventory-reports";
import { getApiBaseUrl } from "@/shared/api/config/config";
import { ModuleUnavailableState } from "@/shared/ui/module-unavailable-state";
import { InventoryReportsShell } from "./inventory-reports-shell";
import { reportPeriod } from "@/shared/format/report-period";

export async function InventoryReportsContent({cookie,params}:{cookie:string;params:Record<string,string|string[]|undefined>}){
  let period:ReturnType<typeof reportPeriod>;
  try{period=reportPeriod(params);}catch{return <ModuleUnavailableState module="Warehouse" title="Periksa periode laporan" message="Pilih tanggal kalender yang valid, berurutan, dan tidak lebih dari 366 hari." backHref="/warehouse?engine=reports" backLabel="Buka periode bulan ini"/>;}
  const {from,to}=period;
  const report=params.report??"positions",timeBasis=params.timeBasis??"occurred";
  const parsed=inventoryReportQuerySchema.safeParse({report,timeBasis,from:period.fromTimestamp,to:period.toTimestamp,offset:params.offset??0,limit:25,search:params.search,sortBy:params.sortBy,sortDirection:params.sortDirection});
  if(!parsed.success)return <ModuleUnavailableState module="Warehouse" title="Periksa periode laporan" message="Pilih tanggal yang valid, berurutan, dan tidak lebih dari 366 hari." backHref="/warehouse?engine=reports" backLabel="Buka periode bulan ini"/>;
  let data:InventoryReportResult|null=null,message="Laporan belum dapat dimuat. Coba kembali beberapa saat lagi.",status=503;
  try{
    const query=new URLSearchParams(Object.entries(parsed.data).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)]));
    const response=await fetch(`${getApiBaseUrl()}/api/inventory/reports?${query}`,{headers:{cookie},cache:"no-store"});
    status=response.status;
    const body=await response.json();
    if(response.ok&&body.success)data=body.data;
    else if(response.status===400)message="Periode atau pilihan laporan belum valid. Periksa tanggal yang dipilih.";
  }catch{message="Layanan laporan belum dapat dihubungi. Muat ulang untuk mencoba kembali.";}
  if(status===401)redirect("/login");
  if(status===403)redirect("/forbidden");
  if(!data)return <ModuleUnavailableState module="Warehouse" title="Laporan belum dapat dimuat" message={message} backHref="/warehouse?engine=reports" backLabel="Muat ulang"/>;
  return <InventoryReportsShell key={`${data.report}:${from}:${to}:${data.timeBasis}:${parsed.data.search}:${parsed.data.sortBy}:${parsed.data.sortDirection}`} result={data} from={from} to={to} filters={{search:parsed.data.search,sortBy:parsed.data.sortBy,sortDirection:parsed.data.sortDirection}}/>;
}
