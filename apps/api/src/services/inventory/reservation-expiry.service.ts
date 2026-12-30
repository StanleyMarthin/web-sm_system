import type {Pool,PoolConnection,RowDataPacket} from "mysql2/promise";
import type {ApiEnv} from "@/config/env";
import {qualifyTable} from "@/db/identifier";
import {insertAuditLog} from "@/repositories/audit/audit.repo";
import {emitTransactionEvent} from "@/services/transactions/business-transaction";
import {formatQuantity,parseQuantity} from "@/services/transactions/decimal";

export async function expireLockedReservations(connection:PoolConnection,env:Pick<ApiEnv,"WAREHOUSE_DB_NAME"|"AUDIT_DB_NAME"|"CORE_DB_NAME">,balanceIds:string[]){
 if(!balanceIds.length)return 0;
 const table=qualifyTable(env.WAREHOUSE_DB_NAME,"wh_reservations"),ids=[...new Set(balanceIds)].sort();
 const [expired]=await connection.query<RowDataPacket[]>(`SELECT id,balance_id,transaction_item_id,reserved_qty,fulfilled_qty,released_qty FROM ${table} WHERE balance_id IN (${ids.map(()=>"?").join(",")}) AND status IN ('ACTIVE','PARTIAL') AND expires_at<=UTC_TIMESTAMP(3) ORDER BY balance_id,id FOR UPDATE`,ids);
 for(const row of expired){
  await connection.execute(`UPDATE ${table} SET released_qty=reserved_qty-fulfilled_qty,status='EXPIRED' WHERE id=?`,[row.id]);
  await insertAuditLog(connection,env.WAREHOUSE_DB_NAME,env.AUDIT_DB_NAME,{actorId:null,actorName:"Sistem",action:"reservation.expire",module:"wh_reservations",recordId:String(row.id),oldValue:row,newValue:{status:"EXPIRED",releasedQuantity:formatQuantity(parseQuantity(String(row.reserved_qty))-parseQuantity(String(row.fulfilled_qty)))}});
  await emitTransactionEvent(connection,env,{eventType:"inventory.reservation.expired",aggregateReference:String(row.id),payload:{reservationId:String(row.id),balanceId:String(row.balance_id),requestItemId:String(row.transaction_item_id)}});
 }
 return expired.length;
}

export async function expireReservationBatch(pool:Pick<Pool,"getConnection">,env:Pick<ApiEnv,"WAREHOUSE_DB_NAME"|"AUDIT_DB_NAME"|"CORE_DB_NAME">){
 const connection=await pool.getConnection();
 try{
  await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");await connection.beginTransaction();
  const [candidates]=await connection.query<RowDataPacket[]>(`SELECT DISTINCT balance_id FROM ${qualifyTable(env.WAREHOUSE_DB_NAME,"wh_reservations")} WHERE status IN ('ACTIVE','PARTIAL') AND expires_at<=UTC_TIMESTAMP(3) ORDER BY balance_id LIMIT 100`);
  const ids=candidates.map(row=>String(row.balance_id));
  if(ids.length)await connection.query(`SELECT id FROM ${qualifyTable(env.WAREHOUSE_DB_NAME,"wh_inventory_balances")} WHERE id IN (${ids.map(()=>"?").join(",")}) ORDER BY id FOR UPDATE`,ids);
  const expired=await expireLockedReservations(connection,env,ids);
  await connection.commit();return{expired};
 }catch(error){await connection.rollback();throw error;}
 finally{connection.release();}
}
