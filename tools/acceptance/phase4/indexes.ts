import type {Pool,RowDataPacket} from "mysql2/promise";
import {queryPlans} from "./measurement";
import type {CatalogQuery} from "./catalog";
import {performance} from "node:perf_hooks";
import {summary} from "./measurement";
import {createHash} from "node:crypto";
import {phase4ArmOptions,type ArmOptions} from "./profile";

export interface Candidate {id:string;schema:"sms_db"|"sms_purchase"|"sms_warehouse";table:string;name:string;columns:string[];queries:string[]}
export const candidates:Candidate[]=[
 {id:"IX-002",schema:"sms_warehouse",table:"wh_item_master",name:"ph4_item_part_number",columns:["part_number"],queries:["Q01.partNumber"]},
 {id:"IX-003",schema:"sms_warehouse",table:"wh_item_master",name:"ph4_item_name",columns:["item_name"],queries:["Q01.prefix"]},
 {id:"IX-004",schema:"sms_warehouse",table:"wh_item_aliases",name:"ph4_alias_item",columns:["alias","item_id"],queries:["Q01.alias"]},
 {id:"IX-015",schema:"sms_warehouse",table:"wh_transactions",name:"ph4_request_queue",columns:["car_id","document_status","requested_at"],queries:["Q03.queue"]},
 {id:"IX-025",schema:"sms_warehouse",table:"wh_loans",name:"ph4_loan_deadline",columns:["borrower_id","status","return_deadline_at"],queries:["Q04.overdue"]},
 {id:"IX-030",schema:"sms_purchase",table:"pur_pr_assignments",name:"ph4_assignment_queue",columns:["employee_id","ended_at","started_at"],queries:["Q05.assignment"]},
 {id:"IX-055",schema:"sms_warehouse",table:"wh_material_usage",name:"ph4_usage_unit_time",columns:["car_id","occurred_at"],queries:["Q08.usage"]},
 {id:"IX-067",schema:"sms_warehouse",table:"wh_reservations",name:"ph4_reservation_expiry",columns:["status","expires_at"],queries:["Q10.expiry"]},
];
export const identifier=(value:string)=>{if(!/^[a-zA-Z0-9_]+$/u.test(value))throw new Error("PHASE4_INDEX_IDENTIFIER_INVALID");return `\`${value}\``;};
export async function indexInventory(pool:Pool){
 const [indexes]=await pool.query<RowDataPacket[]>("SELECT TABLE_SCHEMA,TABLE_NAME,INDEX_NAME,NON_UNIQUE,IS_VISIBLE,SEQ_IN_INDEX,COLUMN_NAME,SUB_PART,INDEX_TYPE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA IN ('sms_db','sms_purchase','sms_warehouse','sms_log') ORDER BY TABLE_SCHEMA,TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX");
 const [foreign]=await pool.query<RowDataPacket[]>("SELECT CONSTRAINT_SCHEMA,TABLE_NAME,CONSTRAINT_NAME,COLUMN_NAME,ORDINAL_POSITION FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA IN ('sms_db','sms_purchase','sms_warehouse','sms_log') AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_SCHEMA,TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION");
 return {indexes,foreign};
}
export function readIndexFingerprint(indexes:RowDataPacket[]){
 const rows=indexes.map(row=>Object.fromEntries(["TABLE_SCHEMA","TABLE_NAME","INDEX_NAME","NON_UNIQUE","IS_VISIBLE","SEQ_IN_INDEX","COLUMN_NAME","SUB_PART","INDEX_TYPE"].map(key=>[key,row[key]??null])));
 rows.sort((a,b)=>`${a.TABLE_SCHEMA}.${a.TABLE_NAME}.${a.INDEX_NAME}.${String(a.SEQ_IN_INDEX).padStart(4,"0")}`.localeCompare(`${b.TABLE_SCHEMA}.${b.TABLE_NAME}.${b.INDEX_NAME}.${String(b.SEQ_IN_INDEX).padStart(4,"0")}`));
 return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
export function readArmPlan(inventory:Awaited<ReturnType<typeof indexInventory>>,options:ArmOptions){
 const checked=phase4ArmOptions(options.arm,options.selectedCandidateIds),groups=new Map<string,RowDataPacket[]>();
 for(const row of inventory.indexes){const key=`${row.TABLE_SCHEMA}.${row.TABLE_NAME}.${row.INDEX_NAME}`;groups.set(key,[...(groups.get(key)??[]),row]);}
 const required=new Set<string>();
 for(const[key,rows]of groups)if(rows[0].INDEX_NAME==="PRIMARY"||Number(rows[0].NON_UNIQUE)===0)required.add(key);
 const foreignGroups=new Map<string,RowDataPacket[]>();
 for(const row of inventory.foreign){const key=`${row.CONSTRAINT_SCHEMA}.${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`;foreignGroups.set(key,[...(foreignGroups.get(key)??[]),row]);}
 for(const foreign of foreignGroups.values()){
  const matches=[...groups.entries()].filter(([,rows])=>rows[0].TABLE_SCHEMA===foreign[0].CONSTRAINT_SCHEMA&&rows[0].TABLE_NAME===foreign[0].TABLE_NAME&&foreign.every((column,i)=>column.COLUMN_NAME===rows[i]?.COLUMN_NAME&&!rows[i]?.SUB_PART));
  matches.sort((a,b)=>Number(required.has(b[0]))-Number(required.has(a[0]))||a[1].length-b[1].length||a[0].localeCompare(b[0]));
  if(!matches[0])throw new Error("PHASE4_FOREIGN_KEY_INDEX_MISSING");required.add(matches[0][0]);
 }
 const selected=new Set<string>();
 for(const id of checked.selectedCandidateIds){
  const candidate=candidates.find(candidate=>candidate.id===id);if(!candidate)throw new Error("PHASE4_CANDIDATE_UNKNOWN");
  const key=`${candidate.schema}.${candidate.table}.${candidate.name}`,rows=groups.get(key);
  if(!rows||rows.length!==candidate.columns.length||rows.some((row,i)=>row.COLUMN_NAME!==candidate.columns[i]||row.SUB_PART!=null||Number(row.NON_UNIQUE)!==1))throw new Error("PHASE4_SELECTED_INDEX_MISSING_OR_CHANGED");
  selected.add(key);
 }
 const changes:Array<{key:string;schema:string;table:string;index:string;visible:boolean}>=[];
 for(const[key,rows]of groups){
  const visible=required.has(key)||selected.has(key);
  if(visible!==(rows[0].IS_VISIBLE==="YES"))changes.push({key,schema:rows[0].TABLE_SCHEMA,table:rows[0].TABLE_NAME,index:rows[0].INDEX_NAME,visible});
 }
 const optionalPhysical=[...groups.keys()].filter(key=>!required.has(key)).sort();
 const physicalConstraintOnly=optionalPhysical.length===0,physicalSelectedOnly=checked.arm==="selected"&&optionalPhysical.every(key=>selected.has(key));
 const physicalIndexMode=physicalConstraintOnly?"CONSTRAINT_ONLY":physicalSelectedOnly?"CONSTRAINTS_PLUS_SELECTED":"OPTIMIZER_ONLY";
 return {...checked,required:[...required].sort(),selected:[...selected].sort(),changes,optionalPhysical,physicalConstraintOnly,physicalSelectedOnly,physicalIndexMode};
}
export async function configureReadArm(pool:Pool,options:ArmOptions){
 const before=await indexInventory(pool),plan=readArmPlan(before,options);
 for(const change of plan.changes)await pool.query(`ALTER TABLE ${identifier(change.schema)}.${identifier(change.table)} ALTER INDEX ${identifier(change.index)} ${change.visible?"VISIBLE":"INVISIBLE"}`);
 const inventory=await indexInventory(pool);
 if(readArmPlan(inventory,options).changes.length)throw new Error("PHASE4_INDEX_ARM_CONFIGURATION_FAILED");
 const current=readArmPlan(inventory,options);
 return {...plan,...current,indexFingerprint:readIndexFingerprint(inventory.indexes),inventory,limitation:current.physicalIndexMode==="OPTIMIZER_ONLY"?"Optimizer-only arm: invisible indexes remain physically maintained. Write/storage deltas do not establish physical constraint-only versus selected-index overhead; matching isolated physical baseline is still required.":"Physical index set verified from current metadata; matched data/source/workload and actual write/storage measurements are still required for cost acceptance."};
}
export async function assertReadArm(pool:Pool,options:ArmOptions){
 const inventory=await indexInventory(pool),plan=readArmPlan(inventory,options);
 if(plan.changes.length)throw new Error("PHASE4_READ_ARM_NOT_CONFIGURED");
 return {...plan,indexFingerprint:readIndexFingerprint(inventory.indexes)};
}
export async function constraintReadBaseline(pool:Pool){
 const configured=await configureReadArm(pool,phase4ArmOptions());
 return {...configured,hidden:configured.changes.filter(change=>!change.visible).map(change=>change.key)};
}
async function sample(pool:Pool,queries:CatalogQuery[],count=20){
 const results=[];
 for(const query of queries){
  const values:number[]=[];
  for(let n=0;n<count;n++){const start=performance.now();await pool.query(query.sql,query.values);values.push(performance.now()-start);}
  results.push({query:query.id,...summary(values)});
 }
 return results;
}
export async function compareCandidates(pool:Pool,catalog:CatalogQuery[]){
 const guard=await pool.getConnection();
 const [lock]=await guard.query<RowDataPacket[]>("SELECT GET_LOCK('sms_phase4_matrix',0) locked");
 if(Number(lock[0]?.locked)!==1){guard.release();throw new Error("PHASE4_MATRIX_ALREADY_RUNNING");}
 try{
 const baseline=await constraintReadBaseline(pool),result=[];
 for(const candidate of candidates){
  await constraintReadBaseline(pool);
  const queries=catalog.filter(query=>candidate.queries.includes(query.id));
  const before=await sample(pool,queries),beforePlans=await queryPlans(pool,queries);
  const [existing]=await pool.query<RowDataPacket[]>("SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND INDEX_NAME=?",[candidate.schema,candidate.table,candidate.name]);
  if(!existing.length)await pool.query(`CREATE INDEX ${identifier(candidate.name)} ON ${identifier(candidate.schema)}.${identifier(candidate.table)} (${candidate.columns.map(identifier).join(",")}) INVISIBLE`);
  await pool.query(`ALTER TABLE ${identifier(candidate.schema)}.${identifier(candidate.table)} ALTER INDEX ${identifier(candidate.name)} VISIBLE`);
  const after=await sample(pool,queries),afterPlans=await queryPlans(pool,queries);
  const gains=before.map((b,i)=>b.p95Ms===null||after[i]?.p95Ms==null?0:(b.p95Ms-after[i]!.p95Ms!)/b.p95Ms);
  const selected=gains.some(value=>value>=0.2);
  if(!selected)await pool.query(`ALTER TABLE ${identifier(candidate.schema)}.${identifier(candidate.table)} ALTER INDEX ${identifier(candidate.name)} INVISIBLE`);
  result.push({candidate,before,after,beforePlans,afterPlans,p95Reduction:gains,selected,verdict:selected?"READ_CANDIDATE_ONLY_PENDING_WRITE_REGRESSION":"REJECTED_NO_MEASURED_20_PERCENT_P95_GAIN",caveat:"20same-binding warmSELECT samples are A/B evidence, not full workloadSLO or cold-cache evidence; accepted storage/write impact still requires profiles."});
 }
 const selectedCandidateIds=result.filter(row=>row.selected).map(row=>row.candidate.id);
 const finalArm=await configureReadArm(pool,phase4ArmOptions(selectedCandidateIds.length?"selected":"baseline",selectedCandidateIds));
 return {baseline,candidates:result,selectedCandidateIds,finalArm,finalIndexes:finalArm.inventory,priorEvidenceBoundary:"Prior IX-002 item_code measurements did not evaluate a part_number index. Current positive prefix/alias bindings differ from former empty-result samples; preserve old artifacts as historical, not equivalent before/after evidence."};
 }finally{try{await guard.query("SELECT RELEASE_LOCK('sms_phase4_matrix')");}finally{guard.release();}}
}
