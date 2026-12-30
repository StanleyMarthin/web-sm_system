import { randomUUID, randomInt } from "node:crypto";
import { expect,test } from "bun:test";
import type { ApiEnv } from "@/config/env";
import { MySqlCalendarRepository } from "@/repositories/calendar/calendar.repo";
import { MySqlDashboardRepository,buildDashboardQueryParams } from "@/repositories/dashboard/dashboard.repo";
import { MySqlVendorRepository } from "@/repositories/vendor/vendor.repo";
import { createVendorRequestSchema } from "@smsystem/contracts/vendor";
import { ApprovalCoordinator } from "@/services/approval/approval.service";
import { createPurchaseApprovalAdapters } from "@/services/purchase/purchase-approval";
import { withVerifiedServices } from "../../../../tools/acceptance/local-services";
import { createOperationalFixture } from "../../../../tools/acceptance/operational-fixture";
import { commandIdentity as keys } from "../../../../tools/acceptance/warehouse-fixture";
const actual=process.env.SMS_LOCAL_ACCEPTANCE==="1"?test:test.skip;
const env={DB_NAME:"sms_db",CORE_DB_NAME:"sms_db",PURCHASE_DB_NAME:"sms_purchase",WAREHOUSE_DB_NAME:"sms_warehouse",AUDIT_DB_NAME:"sms_log",CLIENT_DB_NAME:"sms_client"} as ApiEnv;

actual("Dashboard official approval counts ignore recommendations, retain intermediate votes and follow canonical target division",async()=>{
 await withVerifiedServices(async({pool,redis})=>{
  const f=await createOperationalFixture(pool),pr=await f.create();
  const vendor=new MySqlVendorRepository(()=>pool,env);
  const wov=await vendor.create({actorId:f.actors.OP.employeeId,actorName:f.actors.OP.fullName,divisionName:"Synthetic",scope:f.actors.OP.scope},createVendorRequestSchema.parse({...keys(),carId:f.carId,targetDivisionId:f.divisionId,items:[{masterItemId:f.inventory.itemId,itemName:"Synthetic pending WOV",quantity:1,uom:"pcs"}]}));
  const dashboard=new MySqlDashboardRepository(pool,env,{} as never,{} as never);
  const params=buildDashboardQueryParams({employeeId:f.actors.KP.employeeId,scope:{canViewAllUnits:false,canViewAssignedUnits:false,divisionIds:[f.divisionId],managedDivisionIds:[],unitIds:[]}},"2026-12-06",{unitId:f.carId,divisionId:String(f.divisionId)});
  const count=()=>dashboard.getPendingActions(params);
  expect(await count()).toMatchObject({prApproval:0,vendorApproval:0});
  const approvals=new ApprovalCoordinator(createPurchaseApprovalAdapters(env),pool,async()=>redis,env);
  const prRun=await approvals.start({subjectType:"PR",subjectId:pr.prId},f.actors.KD),wovRun=await approvals.start({subjectType:"WOV",subjectId:wov.wovId},f.actors.KD);
  await pool.execute("UPDATE sms_db.sm_employee SET division_id=? WHERE employee_id=?",[f.actors.KD_PURCHASE.divisionId,f.actors.OP.employeeId]);
  expect(await count()).toMatchObject({prApproval:1,vendorApproval:1});
  expect(await dashboard.getPendingActions({...params,divisionId:String(f.actors.KD_PURCHASE.divisionId)})).toMatchObject({prApproval:0,vendorApproval:0});
  await approvals.decide(prRun.runKey,f.actors.KP,"APPROVED");
  expect((await count()).prApproval).toBe(1);
  await approvals.decide(prRun.runKey,f.actors.PM,"APPROVED");
  expect((await count()).prApproval).toBe(0);
  await approvals.decide(wovRun.runKey,f.actors.KP,"REJECTED");
  expect((await count()).vendorApproval).toBe(0);
 });
});

actual("Planning vehicle plan and overdue dashboard exclude virtual units while physical rows remain readable",async()=>{
 await withVerifiedServices(async({pool})=>{
  const f=await createOperationalFixture(pool),planId=randomUUID(),countdownId=randomUUID();
  await pool.execute("INSERT INTO sms_db.sm_weekly_plan(id,week_start_date,target_hours,created_by) VALUES (?,DATE_ADD('2100-01-01',INTERVAL ? DAY),1,?)",[planId,randomInt(1000000),f.actors.KD.employeeId]);
  await pool.execute("INSERT INTO sms_db.sm_weekly_plan_units(id,plan_id,car_id,division_id,allocated_hours) VALUES (?,?,?,?,1)",[randomUUID(),planId,f.carId,f.divisionId]);
  await pool.execute("INSERT INTO sms_db.sm_jobdesc_countdown(id,car_id,division_id,remaining_hours,status,deadline_date) VALUES (?,?,?,1,'PLAN','2026-12-01')",[countdownId,f.carId,f.divisionId]);
  const calendar=new MySqlCalendarRepository(()=>pool,env,{} as never),dashboard=new MySqlDashboardRepository(pool,env,{} as never,{} as never);
  const params=buildDashboardQueryParams({employeeId:f.actors.KD.employeeId,scope:f.actors.KD.scope},"2026-12-06",{unitId:f.carId,divisionId:String(f.divisionId)});
  expect(await calendar.listPlanUnits(planId)).toEqual([]);
  expect(await dashboard.listCountdownOverdue(params)).toEqual([]);
  await pool.execute("UPDATE sms_db.cars SET unit_type='PHYSICAL' WHERE id=?",[f.carId]);
  expect((await calendar.listPlanUnits(planId)).map(row=>row.carId)).toEqual([f.carId]);
  expect((await dashboard.listCountdownOverdue(params)).map(row=>row.countdownId)).toEqual([countdownId]);
 });
});
