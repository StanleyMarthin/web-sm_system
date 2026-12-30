import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { AuthUser } from "@smsystem/contracts/auth";
import { inventoryReportQuerySchema, type InventoryReportQuery, type InventoryReportResult } from "../../../../../packages/contracts/src/inventory/inventory-reports";
import { permissionCodes } from "@smsystem/permissions";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { getMySqlPool } from "@/db/mysql";
import { qualifyTable } from "@/db/identifier";
import { InventoryError } from "./inventory-engine";

const sqlDate = (value: string) => new Date(value).toISOString().slice(0, 23).replace("T", " ");

export class DefaultInventoryReportsService {
  constructor(private readonly pool: Pick<Pool, "getConnection"> = getMySqlPool(), private readonly env: ApiEnv = getApiEnv()) {}
  private wh(table: string) { return qualifyTable(this.env.WAREHOUSE_DB_NAME, table); }
  private core(table: string) { return qualifyTable(this.env.CORE_DB_NAME, table); }

  private page(query:InventoryReportQuery,values:unknown[],window=false){
    const searchFields=query.report==="material"?["item","unitName","job","division"]:query.report==="turnover"?["item","unit","owner"]:["item","unit","location","owner"];
    if(query.search){const pattern=`%${query.search.replace(/[=%_]/gu,"=$&")}%`;values.push(...searchFields.map(()=>pattern));}
    const field=query.sortBy??"item",numeric=/quantity$/iu.test(field)||["turnoverRatio","usageCount","presenceInCount","presenceOutCount"].includes(field);
    const order=(prefix:string)=>`${numeric?`CAST(${prefix}.\`${field}\` AS DECIMAL(60,24))`:`${prefix}.\`${field}\``} ${query.sortDirection.toUpperCase()},${prefix}.id`;
    values.push(query.limit,query.offset);
    return `,filtered_rows AS (SELECT * FROM report_rows${query.search?` WHERE (${searchFields.map(field=>`\`${field}\` LIKE ? ESCAPE '='`).join(" OR ")})`:""}),
      page_rows AS (SELECT * FROM filtered_rows ORDER BY ${order("filtered_rows")} LIMIT ? OFFSET ?),metadata AS (
        SELECT COUNT(*) reportTotal${window?",(SELECT DATE_FORMAT(DATE_SUB(cutoff,INTERVAL 1 YEAR),'%Y-%m-%dT%H:%i:%s.000Z') FROM period) windowStart":""} FROM filtered_rows
      ) SELECT page_rows.*,metadata.reportTotal${window?",metadata.windowStart":""} FROM metadata LEFT JOIN page_rows ON TRUE ORDER BY ${order("page_rows")}`;
  }

  private unitScope(actor: AuthUser, unitExpression: string, values: unknown[]) {
    if (actor.scope.canViewAllUnits) return "TRUE";
    const clauses: string[] = [];
    if (actor.scope.unitIds.length) {
      clauses.push(`scope_car.id IN (${actor.scope.unitIds.map(() => "?").join(",")})`);
      values.push(...actor.scope.unitIds);
    }
    if (actor.scope.canViewAssignedUnits) {
      clauses.push(`EXISTS(SELECT 1 FROM ${this.core("car_project_assignment")} assignment WHERE assignment.car_id=scope_car.id AND assignment.ended_at IS NULL AND (assignment.kp_id=? OR assignment.advisor_id=? OR assignment.kd_id=?))`);
      values.push(actor.employeeId, actor.employeeId, actor.employeeId);
    }
    const divisionIds = [...new Set([...actor.scope.divisionIds, ...actor.scope.managedDivisionIds])];
    if (divisionIds.length) {
      clauses.push(`EXISTS(SELECT 1 FROM ${this.core("sm_jobdesc_countdown")} scope_job WHERE scope_job.car_id=scope_car.id AND scope_job.division_id IN (${divisionIds.map(() => "?").join(",")}))`);
      values.push(...divisionIds);
    }
    return `EXISTS(SELECT 1 FROM ${this.core("cars")} scope_car WHERE scope_car.id=${unitExpression} AND (${clauses.join(" OR ") || "FALSE"}))`;
  }

  async read(input: unknown, actor: AuthUser): Promise<InventoryReportResult> {
    if (!actor.permissions.some(permission => permission === permissionCodes.inventoryView || permission === permissionCodes.warehouseView)) throw new InventoryError("INVENTORY_FORBIDDEN", 403);
    const query = inventoryReportQuerySchema.parse(input);
    const connection = await this.pool.getConnection();
    try {
      const records = query.report === "positions" ? await this.positions(connection, query, actor) :query.report==="deadstock"?await this.deadstock(connection,query,actor):query.report==="turnover"?await this.turnover(connection,query,actor):await this.material(connection, query, actor);
      const total = Number(records[0]?.reportTotal ?? 0);
      if (!Number.isSafeInteger(total) || total < 0) throw new InventoryError("INVENTORY_REPORT_TOTAL_INVALID", 500);
      const rows = records.filter(row => row.id !== null).map(({ reportTotal: _total,windowStart:_windowStart, ...row }) => row);
      return {
        report: query.report, from: query.report==="deadstock"?String(records[0].windowStart):query.from, to: query.to, timeBasis: query.timeBasis, rows,
        pagination: { offset: query.offset, limit: query.limit, total, hasMore: query.offset + rows.length < total },
        summary: { rowCount: total }, asOf: new Date().toISOString(),
      };
    } finally { connection.release(); }
  }

  private turnover(connection:PoolConnection,query:InventoryReportQuery,actor:AuthUser){
    const values:unknown[]=[sqlDate(query.from),sqlDate(query.to)],currentUnit="COALESCE(physical.current_car_id,card.car_id)";
    const filters=[`((card_item.id IS NULL AND physical.current_car_id IS NULL) OR ${this.unitScope(actor,currentUnit,values)})`];
    if(query.itemId){filters.push("b.item_id=?");values.push(query.itemId);}
    if(query.locationId){filters.push("b.location_id=?");values.push(query.locationId);}
    if(query.carId){filters.push(`${currentUnit}=?`);values.push(query.carId);}
    if(query.search){
      const pattern=`%${query.search.replace(/[=%_]/gu,"=$&")}%`;
      filters.push(`(b.item_id IN (SELECT id FROM ${this.wh("wh_item_master")} search_item WHERE search_item.item_name LIKE ? ESCAPE '=' OR search_item.uom LIKE ? ESCAPE '=') OR owner.name LIKE ? ESCAPE '=')`);
      values.push(pattern,pattern,pattern);
    }
    if(query.itemId)values.push(query.itemId);
    const page=this.page(query,values);
    return connection.query<RowDataPacket[]>(`WITH period AS (SELECT CAST(? AS DATETIME(3)) begins,CAST(? AS DATETIME(3)) ends),scoped AS (
      SELECT b.id,b.item_id,b.owner_party_id FROM ${this.wh("wh_inventory_balances")} b
      JOIN ${this.wh("wh_inventory_parties")} owner ON owner.id=b.owner_party_id AND owner.party_type='COMPANY'
      LEFT JOIN ${this.wh("wh_stock_card_items")} card_item ON card_item.id=b.stock_card_item_id
      LEFT JOIN ${this.wh("wh_stock_card")} card ON card.id=card_item.stock_card_id
      LEFT JOIN ${this.wh("wh_inventory_items")} physical ON physical.id=b.inventory_item_id WHERE ${filters.join(" AND ")}
    ),facts AS (
      SELECT DISTINCT i.id,i.source_balance_id,i.destination_balance_id,i.base_qty,h.occurred_at
      FROM ${this.wh("wh_inventory_movement_items")} i JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id
      CROSS JOIN period p WHERE h.movement_status='POSTED' AND h.occurred_at<p.ends ${query.search?"AND i.item_id IN (SELECT item_id FROM scoped)":""} ${query.itemId?"AND i.item_id=?":""}
    ),legs AS (
      SELECT s.item_id,s.owner_party_id,i.base_qty delta,i.occurred_at event_at FROM facts i
      JOIN scoped s ON s.id=i.destination_balance_id
      UNION ALL
      SELECT s.item_id,s.owner_party_id,-i.base_qty,i.occurred_at FROM facts i
      JOIN scoped s ON s.id=i.source_balance_id
    ),stock AS (
      SELECT l.item_id,l.owner_party_id,SUM(CASE WHEN l.event_at<p.begins THEN l.delta ELSE 0 END) opening_qty,SUM(l.delta) closing_qty,
        CAST(SUM(l.delta*TIMESTAMPDIFF(MICROSECOND,GREATEST(l.event_at,p.begins),p.ends)) AS DECIMAL(60,24))/TIMESTAMPDIFF(MICROSECOND,p.begins,p.ends) average_qty
      FROM legs l CROSS JOIN period p GROUP BY l.item_id,l.owner_party_id,p.begins,p.ends
    ),used AS (
      SELECT s.item_id,s.owner_party_id,SUM(CASE WHEN h.movement_type='REVERSAL' THEN -i.base_qty ELSE i.base_qty END) qty
      FROM ${this.wh("wh_inventory_movement_items")} i JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id
      LEFT JOIN ${this.wh("wh_inventory_movements")} original ON original.id=h.reverses_movement_id
      JOIN scoped s ON s.id=CASE WHEN h.movement_type='REVERSAL' THEN i.destination_balance_id ELSE i.source_balance_id END CROSS JOIN period p
      WHERE h.movement_status='POSTED' AND h.occurred_at>=p.begins AND h.occurred_at<p.ends
        AND (h.movement_type IN ('CONSUMPTION','INSTALLATION','LOAN_ISSUE') OR h.movement_type='REVERSAL' AND original.movement_type IN ('CONSUMPTION','INSTALLATION','LOAN_ISSUE'))
      GROUP BY s.item_id,s.owner_party_id
    ),report_rows AS (
      SELECT CONCAT(s.item_id,':',s.owner_party_id) id,m.item_name item,m.uom unit,o.name owner,
        CAST(CAST(s.opening_qty AS DECIMAL(36,6)) AS CHAR) openingQuantity,CAST(CAST(s.closing_qty AS DECIMAL(36,6)) AS CHAR) closingQuantity,
        CAST(CAST(s.average_qty AS DECIMAL(48,24)) AS CHAR) averageQuantity,CAST(CAST(COALESCE(u.qty,0) AS DECIMAL(36,6)) AS CHAR) usedQuantity,
        CAST(CAST(COALESCE(u.qty,0)/NULLIF(s.average_qty,0) AS DECIMAL(48,6)) AS CHAR) turnoverRatio,
        CASE WHEN s.average_qty<=0 THEN 'NO_AVERAGE_STOCK' WHEN COALESCE(u.qty,0)<0 THEN 'NET_CORRECTION' ELSE 'CALCULATED' END calculationStatus
      FROM stock s JOIN ${this.wh("wh_item_master")} m ON m.id=s.item_id JOIN ${this.wh("wh_inventory_parties")} o ON o.id=s.owner_party_id
      LEFT JOIN used u ON u.item_id=s.item_id AND u.owner_party_id=s.owner_party_id
      WHERE s.average_qty>0 OR s.closing_qty<>0 OR COALESCE(u.qty,0)<>0
    )${page}`,values).then(([rows])=>rows);
  }

  private deadstock(connection:PoolConnection,query:InventoryReportQuery,actor:AuthUser){
    const values:unknown[]=[sqlDate(query.to)],currentUnit="COALESCE(physical.current_car_id,card.car_id)";
    const filters=[`((card_item.id IS NULL AND physical.current_car_id IS NULL) OR ${this.unitScope(actor,currentUnit,values)})`];
    if(query.itemId){filters.push("b.item_id=?");values.push(query.itemId);}
    const displayFilters:string[]=[];
    if(query.locationId){displayFilters.push("a.location_id=?");values.push(query.locationId);}
    if(query.carId){displayFilters.push("a.car_id=?");values.push(query.carId);}
    if(query.itemId)values.push(query.itemId);
    const page=this.page(query,values,true);
    return connection.query<RowDataPacket[]>(`WITH period AS (SELECT CAST(? AS DATETIME(3)) cutoff),authorized AS (
      SELECT b.id,b.item_id,b.location_id,b.owner_party_id,b.condition_code,b.availability_state,${currentUnit} car_id
      FROM ${this.wh("wh_inventory_balances")} b JOIN ${this.wh("wh_inventory_parties")} owner ON owner.id=b.owner_party_id AND owner.party_type='COMPANY'
      LEFT JOIN ${this.wh("wh_stock_card_items")} card_item ON card_item.id=b.stock_card_item_id
      LEFT JOIN ${this.wh("wh_stock_card")} card ON card.id=card_item.stock_card_id
      LEFT JOIN ${this.wh("wh_inventory_items")} physical ON physical.id=b.inventory_item_id WHERE ${filters.join(" AND ")}
    ),scoped AS (SELECT a.* FROM authorized a ${displayFilters.length?`WHERE ${displayFilters.join(" AND ")}`:""}
    ),facts AS (
      SELECT DISTINCT i.id,i.source_balance_id,i.destination_balance_id,i.base_qty,h.occurred_at
      FROM ${this.wh("wh_inventory_movement_items")} i JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id
      CROSS JOIN period p WHERE h.movement_status='POSTED' AND h.occurred_at<p.cutoff ${query.itemId?"AND i.item_id=?":""}
    ),legs AS (
      SELECT i.destination_balance_id balance_id,SUM(i.base_qty) delta,MIN(i.occurred_at) received_at
      FROM facts i WHERE i.destination_balance_id IS NOT NULL GROUP BY i.destination_balance_id
      UNION ALL
      SELECT i.source_balance_id,-SUM(i.base_qty),NULL
      FROM facts i WHERE i.source_balance_id IS NOT NULL GROUP BY i.source_balance_id
    ),positions AS (
      SELECT l.balance_id,SUM(l.delta) qty,MIN(l.received_at) first_received_at FROM legs l
      JOIN authorized a ON a.id=l.balance_id GROUP BY l.balance_id
    ),identity_age AS (
      SELECT a.item_id,a.owner_party_id,MIN(p.first_received_at) first_received_at FROM positions p
      JOIN authorized a ON a.id=p.balance_id GROUP BY a.item_id,a.owner_party_id
    ),usage_history AS (
      SELECT i.item_id,b.owner_party_id,MAX(h.occurred_at) last_usage_at
      FROM ${this.wh("wh_inventory_movement_items")} i JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id
      JOIN ${this.wh("wh_inventory_balances")} b ON b.id=i.source_balance_id JOIN authorized visible_source ON visible_source.id=b.id CROSS JOIN period p
      WHERE h.movement_status='POSTED' AND h.movement_type IN ('CONSUMPTION','INSTALLATION','LOAN_ISSUE') AND i.base_qty>0 AND h.occurred_at<p.cutoff
        AND EXISTS(SELECT 1 FROM scoped s WHERE s.item_id=i.item_id AND s.owner_party_id=b.owner_party_id)
        AND NOT EXISTS(SELECT 1 FROM ${this.wh("wh_inventory_movements")} reversed WHERE reversed.reverses_movement_id=h.id AND reversed.movement_status='POSTED' AND reversed.occurred_at<p.cutoff)
      GROUP BY i.item_id,b.owner_party_id
    ),report_rows AS (
      SELECT CONCAT(s.item_id,':',s.location_id,':',s.owner_party_id,':',s.condition_code,':',s.availability_state) id,
        s.item_id itemId,m.item_name item,m.uom unit,l.label location,owner.name owner,s.condition_code conditionCode,s.availability_state availabilityState,
        CAST(SUM(p.qty) AS CHAR) quantity,MIN(age.first_received_at) firstReceiptAt,MAX(u.last_usage_at) lastUsageAt,
        CASE WHEN MIN(age.first_received_at)<=DATE_SUB(period.cutoff,INTERVAL 1 YEAR) THEN 'DEADSTOCK' ELSE 'RECENT_STOCK' END status
      FROM scoped s JOIN positions p ON p.balance_id=s.id JOIN ${this.wh("wh_item_master")} m ON m.id=s.item_id
      JOIN ${this.wh("wh_storage_locations")} l ON l.id=s.location_id JOIN ${this.wh("wh_inventory_parties")} owner ON owner.id=s.owner_party_id
      JOIN identity_age age ON age.item_id=s.item_id AND age.owner_party_id=s.owner_party_id
      LEFT JOIN usage_history u ON u.item_id=s.item_id AND u.owner_party_id=s.owner_party_id CROSS JOIN period
      WHERE u.last_usage_at IS NULL OR u.last_usage_at<DATE_SUB(period.cutoff,INTERVAL 1 YEAR)
      GROUP BY s.item_id,m.item_name,m.uom,s.location_id,l.label,s.owner_party_id,owner.name,s.condition_code,s.availability_state,period.cutoff HAVING SUM(p.qty)>0
    )${page}`,values).then(([rows])=>rows);
  }

  private positions(connection: PoolConnection, query: InventoryReportQuery, actor: AuthUser) {
    const clock = query.timeBasis === "posted" ? "h.posted_at" : "h.occurred_at";
    const values: unknown[] = [];
    const currentUnit = "COALESCE(physical.current_car_id,card.car_id)";
    const conditions = [`((card_item.id IS NULL AND physical.current_car_id IS NULL) OR ${this.unitScope(actor, currentUnit, values)})`];
    if (query.itemId) { conditions.push("b.item_id=?"); values.push(query.itemId); }
    if (query.locationId) { conditions.push("b.location_id=?"); values.push(query.locationId); }
    if (query.carId) { conditions.push(`${currentUnit}=?`); values.push(query.carId); }
    values.push(sqlDate(query.to), sqlDate(query.to), sqlDate(query.from), sqlDate(query.from), sqlDate(query.from), sqlDate(query.from), sqlDate(query.from));
    const page=this.page(query,values);
    return connection.query<RowDataPacket[]>(`WITH scoped_balances AS (
      SELECT b.id FROM ${this.wh("wh_inventory_balances")} b
      LEFT JOIN ${this.wh("wh_stock_card_items")} card_item ON card_item.id=b.stock_card_item_id
      LEFT JOIN ${this.wh("wh_stock_card")} card ON card.id=card_item.stock_card_id
      LEFT JOIN ${this.wh("wh_inventory_items")} physical ON physical.id=b.inventory_item_id
      WHERE ${conditions.join(" AND ")}
    ), legs AS (
      SELECT i.source_balance_id balance_id,i.base_qty quantity,i.presence_move presenceMove,${clock} event_at,'OUT' direction
      FROM ${this.wh("wh_inventory_movement_items")} i JOIN scoped_balances scoped ON scoped.id=i.source_balance_id
      JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id
      WHERE i.source_balance_id IS NOT NULL AND h.movement_status='POSTED' AND ${clock}<?
      UNION ALL
      SELECT i.destination_balance_id,i.base_qty,i.presence_move,${clock},'IN'
      FROM ${this.wh("wh_inventory_movement_items")} i JOIN scoped_balances scoped ON scoped.id=i.destination_balance_id
      JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id
      WHERE i.destination_balance_id IS NOT NULL AND h.movement_status='POSTED' AND ${clock}<?
    ), position_totals AS (
      SELECT balance_id,
        SUM(CASE WHEN event_at<? THEN CASE WHEN direction='IN' THEN quantity ELSE -quantity END ELSE 0 END) opening_qty,
        SUM(CASE WHEN event_at>=? AND direction='IN' THEN quantity ELSE 0 END) in_qty,
        SUM(CASE WHEN event_at>=? AND direction='OUT' THEN quantity ELSE 0 END) out_qty,
        SUM(CASE WHEN event_at>=? AND direction='IN' AND presenceMove=1 THEN 1 ELSE 0 END) presence_in,
        SUM(CASE WHEN event_at>=? AND direction='OUT' AND presenceMove=1 THEN 1 ELSE 0 END) presence_out
      FROM legs GROUP BY balance_id
    ), report_rows AS (
      SELECT b.id,b.item_id itemId,m.item_name item,m.uom unit,b.location_id locationId,location.label location,
        owner.name owner,custodian.name custodian,b.condition_code conditionCode,b.availability_state availabilityState,
        ${currentUnit} carId,car.unit_name unitName,
        CAST(p.opening_qty AS CHAR) openingQuantity,CAST(p.in_qty AS CHAR) inQuantity,CAST(p.out_qty AS CHAR) outQuantity,
        CAST(p.opening_qty+p.in_qty-p.out_qty AS CHAR) closingQuantity,p.presence_in presenceInCount,p.presence_out presenceOutCount
      FROM position_totals p JOIN ${this.wh("wh_inventory_balances")} b ON b.id=p.balance_id
      JOIN ${this.wh("wh_item_master")} m ON m.id=b.item_id
      JOIN ${this.wh("wh_storage_locations")} location ON location.id=b.location_id
      JOIN ${this.wh("wh_inventory_parties")} owner ON owner.id=b.owner_party_id
      LEFT JOIN ${this.wh("wh_inventory_parties")} custodian ON custodian.id=b.custodian_party_id
      LEFT JOIN ${this.wh("wh_stock_card_items")} card_item ON card_item.id=b.stock_card_item_id
      LEFT JOIN ${this.wh("wh_stock_card")} card ON card.id=card_item.stock_card_id
      LEFT JOIN ${this.wh("wh_inventory_items")} physical ON physical.id=b.inventory_item_id
      LEFT JOIN ${this.core("cars")} car ON car.id=${currentUnit}
    )${page}`, values).then(([rows]) => rows);
  }

  private material(connection: PoolConnection, query: InventoryReportQuery, actor: AuthUser) {
    const clock = query.timeBasis === "posted" ? "h.posted_at" : "h.occurred_at";
    const values: unknown[] = [sqlDate(query.from), sqlDate(query.to)];
    const conditions = [`${clock}>=?`, `${clock}<?`, this.unitScope(actor, "u.car_id", values)];
    if (query.itemId) { conditions.push("i.item_id=?"); values.push(query.itemId); }
    if (query.locationId) { conditions.push("position.location_id=?"); values.push(query.locationId); }
    if (query.carId) { conditions.push("u.car_id=?"); values.push(query.carId); }
    if (query.countdownId) { conditions.push("u.countdown_id=?"); values.push(query.countdownId); }
    if (query.divisionId) { conditions.push("u.division_id=?"); values.push(query.divisionId); }
    const page=this.page(query,values);
    return connection.query<RowDataPacket[]>(`WITH report_rows AS (
      SELECT CONCAT(i.item_id,':',u.car_id,':',COALESCE(u.countdown_id,'-'),':',u.division_id) id,
        i.item_id itemId,m.item_name item,m.uom unit,u.car_id carId,car.unit_name unitName,
        u.countdown_id countdownId,job.work_description job,u.division_id divisionId,division.name division,
        CAST(SUM(CASE WHEN h.movement_type='CONSUMPTION' THEN i.base_qty ELSE 0 END) AS CHAR) consumedQuantity,
        CAST(SUM(CASE WHEN h.movement_type='REVERSAL' THEN i.base_qty ELSE 0 END) AS CHAR) reversedQuantity,
        CAST(SUM(CASE WHEN i.source_balance_id IS NOT NULL THEN i.base_qty ELSE -i.base_qty END) AS CHAR) netQuantity,
        COUNT(DISTINCT u.id) usageCount
      FROM ${this.wh("wh_inventory_movement_items")} i
      JOIN ${this.wh("wh_inventory_movements")} h ON h.id=i.movement_id AND h.movement_status='POSTED'
      LEFT JOIN ${this.wh("wh_inventory_movements")} original ON original.id=h.reverses_movement_id
      JOIN ${this.wh("wh_material_usage")} u ON u.id=i.material_usage_id
      JOIN ${this.wh("wh_item_master")} m ON m.id=i.item_id
      JOIN ${this.core("cars")} car ON car.id=u.car_id
      LEFT JOIN ${this.core("sm_jobdesc_countdown")} job ON job.id=u.countdown_id
      JOIN ${this.core("sm_divisi")} division ON division.id=u.division_id
      LEFT JOIN ${this.wh("wh_inventory_balances")} position ON position.id=COALESCE(i.source_balance_id,i.destination_balance_id)
      WHERE (h.movement_type='CONSUMPTION' OR (h.movement_type='REVERSAL' AND original.movement_type='CONSUMPTION'))
        AND ${conditions.join(" AND ")}
      GROUP BY i.item_id,m.item_name,m.uom,u.car_id,car.unit_name,u.countdown_id,job.work_description,u.division_id,division.name
    )${page}`, values).then(([rows]) => rows);
  }
}
