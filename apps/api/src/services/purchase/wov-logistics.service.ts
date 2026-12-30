import {randomUUID,createHash} from "node:crypto";
import type {PoolConnection,RowDataPacket} from "mysql2/promise";
import type {AuthUser} from "@smsystem/contracts/auth";
import type {PurchaseCommand,PurchaseCommandResult} from "@smsystem/contracts/purchase";
import type {ApiEnv} from "@/config/env";
import {qualifyTable} from "@/db/identifier";
import {postInventory,positionFromBalance,type InventoryBalance} from "@/services/inventory/inventory-engine";
import {formatQuantity,parseQuantity} from "@/services/transactions/decimal";
import {lockPurchaseApprovalDocument} from "./purchase-approval";
import {PurchaseError} from "./purchase-policy";
import {receiptPresenceMove} from "./purchase-physical.service";
import {assertFinalApproval} from "@/services/approval/approval.service";
import {documentHash} from "@/services/transactions/business-transaction";

type Logistics=Extract<PurchaseCommand,{type:"wov.dispatch"|"wov.return"}>;
const q=(value:unknown)=>parseQuantity(String(value));
const event=(key:string,suffix:string)=>createHash("sha256").update(`${key}:${suffix}`).digest("hex");
async function one(connection:PoolConnection,sql:string,params:unknown[],code:string){const [rows]=await connection.query<RowDataPacket[]>(sql,params);if(!rows[0])throw new PurchaseError(code,404);return rows[0];}

export async function processWovLogistics(connection:PoolConnection,env:ApiEnv,actor:AuthUser,command:Logistics):Promise<PurchaseCommandResult>{
 const p=(table:string)=>qualifyTable(env.PURCHASE_DB_NAME,table),w=(table:string)=>qualifyTable(env.WAREHOUSE_DB_NAME,table);
 const dispatch=command.type==="wov.return"?await one(connection,`SELECT d.*,m.destination_balance_id balance_id FROM ${p("vnd_wo_vendor_inventory_links")} d JOIN ${w("wh_inventory_movement_items")} m ON m.id=d.movement_item_id WHERE d.id=? AND d.link_type='DISPATCH'`,[command.dispatchId],"WOV_DISPATCH_NOT_FOUND"):null;
 const item=await one(connection,`SELECT i.*,a.wov_id,a.vendor_id,a.execution_location,a.status,a.document_version,w.item_id,h.car_id FROM ${p("vnd_wo_vendor_assignment_items")} i JOIN ${p("vnd_wo_vendor_assignments")} a ON a.id=i.assignment_id JOIN ${p("vnd_wo_vendor_items")} w ON w.id=i.wov_item_id JOIN ${p("vnd_wo_vendor")} h ON h.id=a.wov_id WHERE i.id=?`,[dispatch?.assignment_item_id??(command as Extract<Logistics,{type:"wov.dispatch"}>).assignmentItemId],"WOV_ASSIGNMENT_ITEM_NOT_FOUND");
 const locked=await lockPurchaseApprovalDocument(connection,env,{subjectType:"WOV_ASSIGNMENT",subjectId:String(item.assignment_id)},actor);
 await assertFinalApproval(connection,{subjectType:"WOV_ASSIGNMENT",subjectId:String(item.assignment_id),documentVersion:locked.version,documentHash:documentHash(locked.document)},env);
 const assignment=await one(connection,`SELECT status FROM ${p("vnd_wo_vendor_assignments")} WHERE id=?`,[item.assignment_id],"WOV_ASSIGNMENT_NOT_FOUND");
 const currentItem=await one(connection,`SELECT qty,accepted_qty FROM ${p("vnd_wo_vendor_assignment_items")} WHERE id=? FOR UPDATE`,[item.id],"WOV_ASSIGNMENT_ITEM_NOT_FOUND");Object.assign(item,currentItem);
 if(!["RELEASED","IN_PROGRESS"].includes(assignment.status))throw new PurchaseError("WOV_ASSIGNMENT_NOT_RELEASED");
 if(item.execution_location!=="OFF_SITE")throw new PurchaseError("WOV_OFF_SITE_REQUIRED");
 if(!item.item_id)throw new PurchaseError("WOV_SERVICE_HAS_NO_PHYSICAL_ITEM");
 const source=await one(connection,`SELECT b.*,COALESCE(physical.current_car_id,card.car_id) current_car_id FROM ${w("wh_inventory_balances")} b LEFT JOIN ${w("wh_stock_card_items")} ci ON ci.id=b.stock_card_item_id LEFT JOIN ${w("wh_stock_card")} card ON card.id=ci.stock_card_id LEFT JOIN ${w("wh_inventory_items")} physical ON physical.id=b.inventory_item_id WHERE b.id=?`,[dispatch?.balance_id??(command as Extract<Logistics,{type:"wov.dispatch"}>).sourceBalanceId],"INVENTORY_BALANCE_NOT_FOUND") as InventoryBalance;
 if(source.item_id!==item.item_id)throw new PurchaseError("WOV_INVENTORY_ITEM_MISMATCH");
 if(source.current_car_id&&source.current_car_id!==item.car_id)throw new PurchaseError("WOV_INVENTORY_UNIT_MISMATCH");
 const owner=await one(connection,`SELECT party_type,customer_account_id FROM ${w("wh_inventory_parties")} WHERE id=? AND is_active=1`,[source.owner_party_id],"INVENTORY_PARTY_NOT_FOUND");
 if(owner.party_type==="CUSTOMER"){
  const [accounts]=await connection.query<RowDataPacket[]>(`SELECT account_id FROM ${qualifyTable(env.CLIENT_DB_NAME,"sm_portal_account_cars")} WHERE car_id=? AND account_id=?`,[item.car_id,owner.customer_account_id]);
  if(accounts.length!==1)throw new PurchaseError("WOV_INVENTORY_OWNER_MISMATCH");
 }
 let custodian:string|null,cycleItemId:string|null=null;
 if(command.type==="wov.dispatch"){
  const vendor=await one(connection,`SELECT vendor_id,party_type FROM ${w("wh_inventory_parties")} WHERE id=? AND is_active=1`,[command.vendorCustodianPartyId],"INVENTORY_PARTY_NOT_FOUND");
  if(vendor.party_type!=="VENDOR"||vendor.vendor_id!==item.vendor_id)throw new PurchaseError("WOV_VENDOR_CUSTODY_MISMATCH");
  const [previous]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(qty),0) qty FROM ${p("vnd_wo_vendor_inventory_links")} WHERE assignment_item_id=? AND link_type='DISPATCH'`,[item.id]);
  const [returned]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(qty),0) qty FROM ${p("vnd_wo_vendor_inventory_links")} WHERE assignment_item_id=? AND link_type='RETURN'`,[item.id]);
  if(q(command.qty)>q(item.qty)-q(item.accepted_qty)-q(previous[0].qty)+q(returned[0].qty))throw new PurchaseError("WOV_DISPATCH_QUANTITY_EXCEEDED");
  if(command.rejectedReturnId){
   const rejected=await one(connection,`SELECT * FROM ${p("vnd_wo_vendor_inventory_links")} WHERE id=? AND link_type='RETURN' AND assignment_item_id=? FOR UPDATE`,[command.rejectedReturnId,item.id],"WOV_REJECTED_RETURN_NOT_FOUND");
   const [resent]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(qty),0) qty FROM ${p("vnd_wo_vendor_inventory_links")} WHERE rejected_return_id=?`,[rejected.id]);
   if(rejected.rejected_balance_id!==source.id||source.availability_state!=="UNVERIFIED"||q(command.qty)>q(rejected.rejected_qty)-q(resent[0].qty))throw new PurchaseError("WOV_REWORK_INVENTORY_MISMATCH");
  }else if(source.availability_state!=="AVAILABLE")throw new PurchaseError("WOV_REWORK_REFERENCE_REQUIRED");
  custodian=command.vendorCustodianPartyId;
 }else{
  await connection.query(`SELECT id FROM ${p("vnd_wo_vendor_inventory_links")} WHERE id=? FOR UPDATE`,[dispatch!.id]);
  const cycle=await one(connection,`SELECT i.* FROM ${p("vnd_wo_vendor_cycle_items")} i WHERE i.id=? AND i.assignment_item_id=? FOR UPDATE`,[command.cycleItemId,item.id],"WOV_CYCLE_ITEM_NOT_FOUND");cycleItemId=String(cycle.id);
  const [prior]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(qty),0) qty FROM ${p("vnd_wo_vendor_inventory_links")} WHERE dispatch_id=?`,[dispatch!.id]);
  const [cyclePrior]=await connection.query<RowDataPacket[]>(`SELECT COALESCE(SUM(qty),0) qty FROM ${p("vnd_wo_vendor_inventory_links")} WHERE cycle_item_id=? AND link_type='RETURN'`,[cycle.id]);
  if(q(command.qty)>q(dispatch!.qty)-q(prior[0].qty)||q(command.qty)>q(cycle.qty)-q(cyclePrior[0].qty))throw new PurchaseError("WOV_RETURN_QUANTITY_EXCEEDED");
  const vendor=await one(connection,`SELECT vendor_id,party_type FROM ${w("wh_inventory_parties")} WHERE id=? AND is_active=1`,[source.custodian_party_id],"INVENTORY_PARTY_NOT_FOUND");
  if(vendor.party_type!=="VENDOR"||vendor.vendor_id!==item.vendor_id)throw new PurchaseError("WOV_VENDOR_CUSTODY_MISMATCH");
  custodian=command.custodianPartyId??null;
  if(custodian){const recipient=await one(connection,`SELECT party_type FROM ${w("wh_inventory_parties")} WHERE id=? AND is_active=1`,[custodian],"INVENTORY_PARTY_NOT_FOUND");if(recipient.party_type==="VENDOR")throw new PurchaseError("WOV_RETURN_CUSTODIAN_INVALID");}
 }
 const posting=await postInventory(connection,{businessEventKey:event(command.businessEventKey,"wov-inventory"),movementType:command.type==="wov.dispatch"?"VENDOR_DISPATCH":"VENDOR_RETURN",items:[{itemId:source.item_id,sourceBalanceId:source.id,quantity:command.qty,presenceMove:receiptPresenceMove(source,command.qty),destination:{...positionFromBalance(source),locationId:command.locationId,custodianPartyId:custodian,availabilityState:"HOLD"}}]},actor.employeeId,env.WAREHOUSE_DB_NAME);
 const id=randomUUID();await connection.execute(`INSERT INTO ${p("vnd_wo_vendor_inventory_links")} (id,assignment_item_id,cycle_item_id,dispatch_id,rejected_return_id,link_type,movement_item_id,qty,created_by) VALUES (?,?,?,?,?,?,?,?,?)`,[id,item.id,cycleItemId,dispatch?.id??null,command.type==="wov.dispatch"?command.rejectedReturnId??null:null,command.type==="wov.dispatch"?"DISPATCH":"RETURN",posting.items[0].movementItemId,command.qty,actor.employeeId]);
 await connection.execute(`UPDATE ${p("vnd_wo_vendor")} h JOIN ${w("wh_inventory_movements")} m ON m.id=? SET h.${command.type==="wov.dispatch"?"date_out":"date_in"}=DATE(m.occurred_at) WHERE h.id=?`,[posting.movementId,item.wov_id]);
 return{id,status:command.type==="wov.dispatch"?"AT_VENDOR":"RETURNED_HOLD"};
}

export async function inspectWovReturns(connection:PoolConnection,env:ApiEnv,actorId:string,cycleItemId:string,acceptedQty:string,rejectedQty:string,businessEventKey:string,released?:ReadonlyMap<string,bigint>){
 const postings:Array<{movementId:string;disposition:"ACCEPTED"|"REJECTED";vendorReturnId:string}>=[];
 const p=(table:string)=>qualifyTable(env.PURCHASE_DB_NAME,table),w=(table:string)=>qualifyTable(env.WAREHOUSE_DB_NAME,table);
 const returnIds=released?[...released.keys()].sort():[];
 if(released&&!returnIds.length)throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
 const [links]=await connection.query<RowDataPacket[]>(`SELECT l.*,m.destination_balance_id balance_id FROM ${p("vnd_wo_vendor_inventory_links")} l JOIN ${w("wh_inventory_movement_items")} m ON m.id=l.movement_item_id WHERE l.cycle_item_id=? AND l.link_type='RETURN'${released?` AND l.id IN (${returnIds.map(()=>"?").join(",")})`:""} ORDER BY l.id FOR UPDATE`,[cycleItemId,...returnIds]);
 if(released&&(links.length!==released.size||links.some(row=>{const amount=released.get(String(row.id))!;return amount<=0n||amount>q(row.qty)-q(row.accepted_qty)-q(row.rejected_qty);})))throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
 if(!links.length)return postings;
 let accepted=q(acceptedQty),rejected=q(rejectedQty);
 if(released&&accepted+rejected!==[...released.values()].reduce((sum,amount)=>sum+amount,0n))throw new PurchaseError("QC_CORRECTION_LINEAGE_INVALID");
 if(accepted+rejected>links.reduce((sum,row)=>sum+q(row.qty)-q(row.accepted_qty)-q(row.rejected_qty),0n))throw new PurchaseError("WOV_QC_BEFORE_PHYSICAL_RETURN");
 for(const link of links){
  let pending=released?.get(String(link.id))??q(link.qty)-q(link.accepted_qty)-q(link.rejected_qty);if(pending<=0n||accepted+rejected===0n)continue;
  const source=await one(connection,`SELECT * FROM ${w("wh_inventory_balances")} WHERE id=?`,[link.balance_id],"INVENTORY_BALANCE_NOT_FOUND") as InventoryBalance;
  const takeAccepted=accepted<pending?accepted:pending;pending-=takeAccepted;
  const takeRejected=rejected<pending?rejected:pending;
  if(source.inventory_item_id&&takeAccepted>0n&&takeRejected>0n)throw new PurchaseError("PURCHASE_PHYSICAL_SPLIT_QC_FORBIDDEN");
  let acceptedBalanceId:string|null=null,rejectedBalanceId:string|null=null;
  for(const [type,amount] of [["accepted",takeAccepted],["rejected",takeRejected]] as const){
   if(amount===0n)continue;const quantity=formatQuantity(amount);
   const posting=await postInventory(connection,{businessEventKey:event(businessEventKey,`wov-qc:${link.id}:${type}`),movementType:"QC_DISPOSITION",items:[{itemId:source.item_id,sourceBalanceId:source.id,quantity,presenceMove:receiptPresenceMove(source,quantity),destination:{...positionFromBalance(source),availabilityState:type==="accepted"?"AVAILABLE":"UNVERIFIED"}}]},actorId,env.WAREHOUSE_DB_NAME);
   postings.push({movementId:posting.movementId,disposition:type==="accepted"?"ACCEPTED":"REJECTED",vendorReturnId:String(link.id)});
   if(type==="accepted")acceptedBalanceId=posting.items[0].destinationBalanceId;else rejectedBalanceId=posting.items[0].destinationBalanceId;
  }
  await connection.execute(`UPDATE ${p("vnd_wo_vendor_inventory_links")} SET accepted_qty=accepted_qty+?,rejected_qty=rejected_qty+?,accepted_balance_id=COALESCE(?,accepted_balance_id),rejected_balance_id=COALESCE(?,rejected_balance_id) WHERE id=?`,[formatQuantity(takeAccepted),formatQuantity(takeRejected),acceptedBalanceId,rejectedBalanceId,link.id]);accepted-=takeAccepted;rejected-=takeRejected;
 }
 return postings;
}
