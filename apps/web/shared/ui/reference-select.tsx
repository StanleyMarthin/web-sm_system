"use client";

import { useEffect,useRef,useState } from "react";
import { getApiBaseUrl } from "@/shared/api/config/config";
import { SearchableSelect } from "@/shared/ui/compact";

export type ReferenceEntry={id:string|number;label?:string;name?:string;[key:string]:unknown};
export function ReferenceSelect<Key extends string>({source,endpoint="inventory",own=false,onLoaded,options,acceptEntry,parentId,panelId,disposition,...props}:Parameters<typeof SearchableSelect>[0]&{source:Key;endpoint?:"inventory"|"purchase";parentId?:string;panelId?:string;disposition?:"ACCEPTED"|"REJECTED";own?:boolean;onLoaded:(source:Key,entries:ReferenceEntry[])=>void;acceptEntry?:(entry:ReferenceEntry)=>boolean}){
  const [found,setFound]=useState(options.slice(0,25)),[loading,setLoading]=useState(false),[error,setError]=useState<string>(),[hasMore,setHasMore]=useState(false);
  const query=useRef(""),nextOffset=useRef(0),timer=useRef<ReturnType<typeof setTimeout>|null>(null),controller=useRef<AbortController|null>(null);
  const [selected,setSelected]=useState(options.find(option=>option.value===props.value));
  useEffect(()=>()=>{controller.current?.abort();if(timer.current)clearTimeout(timer.current);},[]);
  const load=async(search:string,append=false)=>{
    controller.current?.abort();const request=new AbortController();controller.current=request;setLoading(true);setError(undefined);
    try{
      const params=new URLSearchParams({reference:source,search,limit:"25",offset:String(append?nextOffset.current:0),...(endpoint==="inventory"&&own?{scope:"own"}:{}),...(parentId?{parentId}:{}),...(endpoint==="inventory"&&panelId?{panelId}:{}),...(disposition?{disposition}:{})});
      const response=await fetch(`${getApiBaseUrl()}/api/${endpoint}/references?${params}`,{credentials:"include",signal:request.signal});
      const body=await response.json();
      if(!response.ok||!body.success)throw new Error(response.status===403?"Pilihan ini belum dapat diakses dengan izin Anda.":"Pilihan belum dapat dimuat. Ketik kembali untuk mencoba lagi.");
      if(request.signal.aborted)return;
      const data=body.data,entries=(endpoint==="purchase"?data.rows:data.references[source]??[]) as ReferenceEntry[];
      const choices=entries.filter(entry=>!acceptEntry||acceptEntry(entry)).map(entry=>({value:String(entry.id),label:entry.label??entry.name??String(entry.id)}));
      setFound(current=>append?[...new Map([...current,...choices].map(option=>[option.value,option])).values()]:choices);
      onLoaded(source,entries);setHasMore(Boolean(endpoint==="purchase"?data.meta?.hasMoreRows:data.pagination?.hasMore));nextOffset.current=(endpoint==="purchase"?data.meta?.offset??0:data.pagination?.offset??0)+entries.length;
    }catch(cause){if(!request.signal.aborted)setError(cause instanceof Error&&cause.message.startsWith("Pilihan")?cause.message:"Pilihan belum dapat dimuat. Periksa koneksi dan ketik kembali untuk mencoba lagi.");}
    finally{if(!request.signal.aborted)setLoading(false);}
  };
  const choices=props.value&&selected&&!found.some(option=>option.value===props.value)?[selected,...found]:found;
  return <SearchableSelect {...props} options={choices} loading={loading} searchError={error} hasMore={hasMore} onLoadMore={()=>void load(query.current,true)} onSearchChange={search=>{query.current=search;controller.current?.abort();setHasMore(false);if(timer.current)clearTimeout(timer.current);timer.current=setTimeout(()=>void load(search),250);}} onChange={value=>{setSelected(choices.find(option=>option.value===value));props.onChange(value);}}/>;
}
