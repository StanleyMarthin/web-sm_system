export interface ServerListQuery {search?:string;status?:string;sortBy?:string;sortDirection?:"asc"|"desc";catalog?:import("@smsystem/contracts/inventory").InventoryReadOptions["catalog"]}
export function serverListHref(base:string,query:ServerListQuery,offset=0){
 const [path,raw]=base.split("?"),params=new URLSearchParams(raw);
 for(const [key,value] of Object.entries(query)){if(value)params.set(key,value);else params.delete(key);}
 params.set("offset",String(offset));return `${path}?${params}`;
}
