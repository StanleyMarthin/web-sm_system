import type {Pool,RowDataPacket} from "mysql2/promise";
import {createHash} from "node:crypto";
import {statfs} from "node:fs/promises";
import {inventoryPositionKey} from "../../../apps/api/src/services/inventory/inventory-engine";
import {fixtureDate,fixtureId,phase4Datasets,type Dataset} from "./profile";
import {syntheticFixture} from "../../local/synthetic";
import {phase4DockerRoot} from "./environment";

type Value=string|number|null;
export interface SeedResult {dataset:Dataset;actorId:string;divisionId:number;locationIds:[number,number];counts:Record<string,number>;fixtureHash:string;notes:string[]}
export function phase4StorageEstimate(dataset:Dataset){const size=phase4Datasets[dataset];return size.movementItems*1700+size.balances*1800+size.prItems*1800+1024*1024*1024;}
export async function assertPhase4Storage(dataset:Dataset,copies=1){
 const filesystem=await phase4DockerRoot(),disk=await statfs(filesystem),freeBytes=BigInt(disk.bavail)*BigInt(disk.bsize),estimateBytes=BigInt(phase4StorageEstimate(dataset))*BigInt(copies);
 if(freeBytes<estimateBytes)throw new Error(`PHASE4_STORAGE_PREFLIGHT_REQUIRED:${freeBytes}:${estimateBytes}`);
 return{filesystem,freeBytes:freeBytes.toString(),estimateBytes:estimateBytes.toString(),copies,scope:"Conservative existing seed estimate, not proof of eventual dataset/index/binlog capacity"};
}
async function insert(pool:Pool,table:string,columns:string[],count:number,make:(index:number)=>Value[]){
 if(!/^sms_(db|warehouse|purchase)\.[a-z_]+$/u.test(table)||columns.some(column=>!/^[a-z_]+$/u.test(column)))throw new Error("PHASE4_SEED_TABLE_INVALID");
 for(let offset=0;offset<count;offset+=500){
  const rows=Array.from({length:Math.min(500,count-offset)},(_,i)=>make(offset+i));
  const ids=rows.map(row=>row[0]);
  const [existing]=await pool.query<RowDataPacket[]>(`SELECT \`${columns[0]}\` id FROM ${table} WHERE \`${columns[0]}\` IN (${ids.map(()=>"?").join(",")})`,ids);
  const present=new Set(existing.map(row=>String(row.id))),missing=rows.filter(row=>!present.has(String(row[0])));
  if(missing.length)await pool.query(`INSERT INTO ${table} (${columns.join(",")}) VALUES ${missing.map(()=>`(${columns.map(()=>"?").join(",")})`).join(",")}`,missing.flat());
 }
}
export async function seedPhase4(pool:Pool,dataset:Dataset):Promise<SeedResult>{
 const size=phase4Datasets[dataset];await assertPhase4Storage(dataset);
 const [marker]=await pool.query<RowDataPacket[]>("SELECT environment,project_name FROM sms_local_setup.installation WHERE id=1");
 if(marker[0]?.environment!=="development"||marker[0]?.project_name!=="smsystem-local")throw new Error("PHASE4_SEED_ENVIRONMENT_INVALID");
 const actorId=syntheticFixture.actorId;
 const [actors]=await pool.query<RowDataPacket[]>("SELECT division_id FROM sms_db.sm_employee WHERE employee_id=?",[actorId]);
 if(!actors[0])throw new Error("PHASE4_SEED_ACTOR_REQUIRED");
 const divisionId=Number(actors[0].division_id),locationIds:[number,number]=[910001,910002];
 await pool.execute("INSERT IGNORE INTO sms_warehouse.wh_storage_locations(id,location_type,label,location_code,warehouse_id) VALUES (910001,'GUDANG','Phase4 synthetic A','PH4-A',?),(910002,'GUDANG','Phase4 synthetic B','PH4-B',?)",[syntheticFixture.warehouseId,syntheticFixture.warehouseId]);
 await insert(pool,"sms_db.cars",["id","unit_name","unit_type","status"],100,i=>[fixtureId(1,i),`Phase4 unit ${i}`,i%10===0?"VIRTUAL":"PHYSICAL","PLAN"]);
 await insert(pool,"sms_warehouse.wh_item_master",["id","item_code","item_name","item_category","uom","tracking_policy","qc_required","is_active","part_number"],size.items,i=>[fixtureId(2,i),`PH4-SKU-${String(i).padStart(8,"0")}`,`Phase4 part ${String(i).padStart(8,"0")}`,i%4===0?"TOOLS":"SPARE_PART","pcs","QUANTITY",0,1,`PH4-PN-${String(i).padStart(8,"0")}`]);
 const [aliases]=await pool.query<RowDataPacket[]>("SELECT item_id FROM sms_warehouse.wh_item_aliases WHERE alias LIKE 'PH4 alias %'");
 const existingAliases=new Set(aliases.map(row=>String(row.item_id)));
 for(let offset=0;offset<size.items;offset+=500){const values=Array.from({length:Math.min(500,size.items-offset)},(_,i)=>offset+i).filter(i=>!existingAliases.has(fixtureId(2,i))).map(i=>[fixtureId(2,i),`PH4 alias ${String(i).padStart(8,"0")}`,"MANUAL"]);if(values.length)await pool.query(`INSERT INTO sms_warehouse.wh_item_aliases(item_id,alias,source) VALUES ${values.map(()=>"(?,?,?)").join(",")}`,values.flat());}
 await insert(pool,"sms_warehouse.wh_stock_card",["id","entry_no","car_id","car_name","part_name","condition_type","qty","date_in","status","label"],100,i=>[fixtureId(3,i),1,fixtureId(1,i),`Phase4 unit ${i}`,"Phase4 multi-SKU group","RESTORE","0","2026-01-01","IN_STORAGE",`Phase4 card ${i}`]);
 await insert(pool,"sms_warehouse.wh_stock_card_items",["id","stock_card_id","item_id"],size.physicalItems,i=>[fixtureId(4,i),fixtureId(3,i%100),fixtureId(2,i%10000)]);
 await insert(pool,"sms_warehouse.wh_inventory_items",["id","item_id","stock_card_item_id","item_type","serial_number","current_car_id"],size.physicalItems,i=>[fixtureId(5,i),fixtureId(2,i%10000),fixtureId(4,i),i%10===0?"CONTAINER":"INDIVIDUAL",`PH4-SERIAL-${i}`,fixtureId(1,i%100)]);
 const pooled=size.balances-size.physicalItems,physicalQty=(i:number)=>i%10===0?"0":"1";
 await insert(pool,"sms_warehouse.wh_inventory_lots",["id","item_id","lot_number","manufactured_date","expiry_date","created_by"],Math.ceil(pooled/2),i=>[fixtureId(8,i),fixtureId(2,i%5000),`PH4-LOT-${i}`,"2026-01-01","2030-01-01",actorId]);
 const position=(i:number,physical:boolean)=>({locationId:locationIds[i%2],ownerPartyId:syntheticFixture.companyPartyId,conditionCode:"GOOD",availabilityState:"AVAILABLE" as const,...(physical?{inventoryItemId:fixtureId(5,i),stockCardItemId:fixtureId(4,i)}:{lotId:fixtureId(8,Math.floor(i/2))})});
 for(const physical of [true,false])await insert(pool,"sms_warehouse.wh_inventory_balances",["id","position_key","item_id","location_id","owner_party_id","condition_code","availability_state","inventory_item_id","stock_card_item_id","lot_id","qty","presence_active","row_version"],physical?size.physicalItems:pooled,i=>{const itemId=fixtureId(2,physical?i%10000:Math.floor(i/2)%5000),p=position(i,physical);return[fixtureId(physical?6:7,i),inventoryPositionKey(itemId,p),itemId,p.locationId,p.ownerPartyId,p.conditionCode,p.availabilityState,physical?fixtureId(5,i):null,physical?fixtureId(4,i):null,physical?null:fixtureId(8,Math.floor(i/2)),physical?physicalQty(i):"1000",physical?1:0,1];});
 const openingCount=size.balances;
 for(const physical of [true,false]){
  const count=physical?size.physicalItems:pooled,headerKind=physical?9:26,itemKind=physical?10:27;
  await insert(pool,"sms_warehouse.wh_inventory_movements",["id","business_event_key","movement_type","request_hash","actor_id","occurred_at","posted_at","movement_status"],Math.ceil(count/100),i=>[fixtureId(headerKind,i),`phase4:opening:${physical?"physical":"pooled"}:${i}`,"OPENING_BALANCE","0".repeat(64),actorId,fixtureDate(0),fixtureDate(0),"POSTED"]);
  await insert(pool,"sms_warehouse.wh_inventory_movement_items",["id","movement_id","item_id","destination_balance_id","base_qty","presence_move","destination_version_after","destination_presence_after"],count,i=>[fixtureId(itemKind,i),fixtureId(headerKind,Math.floor(i/100)),fixtureId(2,physical?i%10000:Math.floor(i/2)%5000),fixtureId(physical?6:7,i),physical?physicalQty(i):"1000",physical?1:0,1,physical?1:0]);
 }
 const historical=size.movementItems-openingCount,previousGrowth=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_inventory_movement_items WHERE id LIKE 'f40c0000-%'");
 if(Number(previousGrowth[0][0]?.n??0)>historical)throw new Error("PHASE4_SEED_SHRINK_FORBIDDEN");
 await insert(pool,"sms_warehouse.wh_inventory_movements",["id","business_event_key","movement_type","request_hash","actor_id","occurred_at","posted_at","movement_status"],Math.ceil(historical/3),i=>[fixtureId(11,i),`phase4:history:${i}`,"TRANSFER","0".repeat(64),actorId,fixtureDate(i),fixtureDate(i+(i%20===0?1:0)),"POSTED"]);
 await insert(pool,"sms_warehouse.wh_inventory_movement_items",["id","movement_id","item_id","source_balance_id","destination_balance_id","base_qty","presence_move","source_version_after","destination_version_after"],historical,i=>{const pair=Math.floor(i/2)%5000,forward=i%2===0,version=Math.floor(i/10000)*2+2+i%2;return[fixtureId(12,i),fixtureId(11,Math.floor(i/3)),fixtureId(2,pair),fixtureId(7,pair*2+(forward?0:1)),fixtureId(7,pair*2+(forward?1:0)),"0.000001",0,version,version];});
 await pool.execute(`UPDATE sms_warehouse.wh_inventory_balances b JOIN (SELECT balance_id,MAX(v) v FROM (SELECT source_balance_id balance_id,source_version_after v FROM sms_warehouse.wh_inventory_movement_items WHERE id LIKE 'f40c0000-%' UNION ALL SELECT destination_balance_id,destination_version_after FROM sms_warehouse.wh_inventory_movement_items WHERE id LIKE 'f40c0000-%') versions GROUP BY balance_id) last_version ON last_version.balance_id=b.id SET b.row_version=last_version.v`);
 await insert(pool,"sms_warehouse.wh_transactions",["id","transaction_type","item_category","car_id","car_name","employee_id","requester_id","employee_name","division_id","division_name","item_name","item_master_id","qty","uom","document_status","request_number","requested_at","request_date","created_at"],size.requestHeaders,i=>[fixtureId(13,i),"PENGAMBILAN","SPARE_PART",fixtureId(1,i%100),`Phase4 unit ${i%100}`,actorId,actorId,"Synthetic Phase4 actor",divisionId,"Synthetic","Phase4 synthetic multi-item request",fixtureId(2,i%size.items),"3","pcs","SUBMITTED",`PH4-WR-${i}`,fixtureDate(i),fixtureDate(i),fixtureDate(i)]);
 await insert(pool,"sms_warehouse.wh_transaction_items",["id","transaction_id","item_id","purpose","original_qty","revised_qty","return_deadline_at","search_deadline_at"],size.requestHeaders*size.requestLines,i=>[fixtureId(14,Math.floor(i/size.requestLines)*8+i%size.requestLines),fixtureId(13,Math.floor(i/size.requestLines)),fixtureId(2,i%10000),i%3===0?"LOAN":i%3===1?"MATERIAL":"INSTALL","1","1",fixtureDate(i),fixtureDate(i)]);
 const prHeaders=Math.ceil(size.prItems/size.prLines);
 await insert(pool,"sms_purchase.pur_pr_header",["id","pr_number","car_id","car_name","requested_by","requested_by_name","division_name","status","created_at","request_division_id"],prHeaders,i=>[fixtureId(15,i),`PH4-PR-${i}`,fixtureId(1,i%100),`Phase4 unit ${i%100}`,actorId,"Synthetic Phase4 actor","Synthetic","OPEN",fixtureDate(i),divisionId]);
 await insert(pool,"sms_purchase.pur_pr_items",["id","pr_id","item_name","item_id","qty","uom","estimated_price","status"],size.prItems,i=>[fixtureId(16,Math.floor(i/size.prLines)*8+i%size.prLines),fixtureId(15,Math.floor(i/size.prLines)),`Phase4 part ${i}`,fixtureId(2,i%10000),"10","pcs","100.123456",i%4===0?"ORDERED":"HUNTING"]);
 await insert(pool,"sms_purchase.pur_pr_assignments",["id","pr_item_id","employee_id","assignment_role","assigned_by","started_at"],size.prItems,i=>[fixtureId(17,Math.floor(i/size.prLines)*8+i%size.prLines),fixtureId(16,Math.floor(i/size.prLines)*8+i%size.prLines),actorId,i%2===0?"HUNTER":"ADMIN",actorId,fixtureDate(i)]);
 await insert(pool,"sms_purchase.pur_vendors",["id","vendor_code","vendor_name","is_active"],100,i=>[fixtureId(20,i),`PH4-VND-${i}`,`Phase4 synthetic vendor ${i}`,1]);
 await insert(pool,"sms_purchase.pur_pr_sourcing",["id","pr_item_id","assignment_id","vendor_id","item_id","qty","unit_price","currency","sourced_by","sourced_at","notes"],Math.floor(size.prItems/2),i=>[fixtureId(18,Math.floor(i/size.prLines)*8+i%size.prLines),fixtureId(16,Math.floor(i/size.prLines)*8+i%size.prLines),fixtureId(17,Math.floor(i/size.prLines)*8+i%size.prLines),fixtureId(20,i%100),fixtureId(2,i%10000),"10","100.123456","IDR",actorId,fixtureDate(i),"Synthetic benchmark quotation evidence; no commercial approval"]);
 await insert(pool,"sms_purchase.pur_po_header",["id","vendor_id","currency","order_method","document_status","po_number","maker_id","created_at"],1000,i=>[fixtureId(21,i),fixtureId(20,i%100),i%3===0?"USD":"IDR",i%4===0?"EMERGENCY":"NORMAL","DRAFT",`PH4-PO-${i}`,actorId,fixtureDate(i)]);
 await insert(pool,"sms_purchase.pur_po_items",["id","po_id","item_id","qty","unit_price","uom"],4000,i=>[fixtureId(22,i),fixtureId(21,Math.floor(i/4)),fixtureId(2,i%10000),"10","100.123456","pcs"]);
 await insert(pool,"sms_purchase.vnd_wo_vendor",["id","wov_number","car_id","requested_by","requested_by_name","division_name","status","vendor_name","item_name","quantity","created_at"],1000,i=>[fixtureId(30,i),`PH4-WOV-${i}`,fixtureId(1,i%100),actorId,"Synthetic Phase4 actor","Synthetic","OPEN",`Phase4 synthetic vendor ${i%100}`,`Phase4 vendor task ${i}`,"10",fixtureDate(i)]);
 await insert(pool,"sms_warehouse.wh_loans",["id","transaction_item_id","borrower_id","issued_qty","baseline_qty","returned_qty","return_deadline_at","status","baseline_balance_id"],1000,i=>[fixtureId(41,i),fixtureId(14,i*8),actorId,"0","1",i%3===0?"0.5":"0",fixtureDate(i),i%3===0?"PARTIAL":"OPEN",fixtureId(7,(i%5000)*2)]);
 await insert(pool,"sms_warehouse.wh_reservations",["id","balance_id","transaction_item_id","reserved_qty","status","expires_at","created_by"],1000,i=>[fixtureId(42,i),fixtureId(7,(i%5000)*2),fixtureId(14,i*8),"0.000001","ACTIVE",fixtureDate(i),actorId]);
 await pool.execute("UPDATE sms_warehouse.wh_transaction_items i JOIN sms_warehouse.wh_loans l ON l.transaction_item_id=i.id JOIN sms_warehouse.wh_inventory_balances b ON b.id=l.baseline_balance_id SET i.item_id=b.item_id,i.purpose='LOAN',i.baseline_fulfilled_qty=1 WHERE l.id LIKE 'f4290000-%' AND l.issued_qty=0 AND l.baseline_qty=1");
 await pool.execute("UPDATE sms_warehouse.wh_loans SET returned_qty=0,status='OPEN' WHERE id LIKE 'f4290000-%' AND issued_qty=0 AND baseline_qty=1");
 const [identityMismatch]=await pool.query<RowDataPacket[]>("SELECT COUNT(*) n FROM sms_warehouse.wh_loans l JOIN sms_warehouse.wh_transaction_items i ON i.id=l.transaction_item_id JOIN sms_warehouse.wh_inventory_balances b ON b.id=l.baseline_balance_id WHERE l.id LIKE 'f4290000-%' AND (i.item_id<>b.item_id OR i.purpose<>'LOAN' OR i.baseline_fulfilled_qty<>l.baseline_qty)");
 if(Number(identityMismatch[0].n)!==0)throw new Error("PHASE4_OPENING_OBLIGATION_IDENTITY_MISMATCH");
 await insert(pool,"sms_warehouse.wh_replenishment_policies",["id","item_id","location_id","warehouse_id","minimum_qty","target_qty"],1000,i=>[fixtureId(43,i),fixtureId(2,i),locationIds[0],syntheticFixture.warehouseId,"2000","3000"]);
 await pool.execute("UPDATE sms_warehouse.wh_replenishment_policies p JOIN sms_warehouse.wh_storage_locations l ON l.id=p.location_id SET p.warehouse_id=l.warehouse_id WHERE p.id LIKE 'f42b0000-%' AND p.warehouse_id IS NULL AND l.warehouse_id=?",[syntheticFixture.warehouseId]);
 const counts:Record<string,number>={};
 for(const table of ["wh_item_master","wh_inventory_balances","wh_inventory_items","wh_inventory_movement_items","wh_transaction_items","wh_loans","wh_reservations"]){const [rows]=await pool.query<RowDataPacket[]>(`SELECT COUNT(*) n FROM sms_warehouse.${table}`);counts[table]=Number(rows[0].n);}
 for(const table of ["pur_pr_header","pur_pr_items","pur_pr_assignments","pur_pr_sourcing","pur_po_header","vnd_wo_vendor"]){const [rows]=await pool.query<RowDataPacket[]>(`SELECT COUNT(*) n FROM sms_purchase.${table}`);counts[table]=Number(rows[0].n);}
 const fixtureHash=createHash("sha256").update(JSON.stringify({dataset,size,counts})).digest("hex");
 return {dataset,actorId,divisionId,locationIds,counts,fixtureHash,notes:["Synthetic benchmark-only records, no operational import or fabricated durable approval.","Historical bulk ledger is synthetic opening fixture; runtime mutations use canonical Inventory Engine.","Historical transfer headers use3details consistently across serial dataset growth; actual header/detail counts recorded, not assumed from proposed ratios.","Fixed100unit,5000pooledSKU hotset provides deterministic skew; zero-content containers, aliases, opening loans, reservations and 1-year dates included.","Rich partial GR/QC/handover/WOV rework scenario fixture must pass before full load begins."]};
}
