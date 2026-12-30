import { expect, test } from "bun:test";
import { createPool, type RowDataPacket } from "mysql2/promise";
import { randomUUID } from "node:crypto";
import { CountdownRepository } from "@/repositories/countdown/countdown.repo";

const socket = process.env.SMS_COUNTDOWN_STAGE_SOCKET;
const isolatedTest = socket ? test : test.skip;

isolatedTest("normalized Countdown roundtrip retains steps, master identity, instructions, notes and grade", async () => {
  if (!socket?.startsWith("/tmp/sms-plan30-stage-") || !socket.endsWith("/mysql.sock")) throw Error("ISOLATED_SOCKET_REQUIRED");
  const pool = createPool({ socketPath: socket, user: "root", database: "sms_db", timezone: "Z" });
  let coreId: string | undefined;
  const planId = randomUUID(); const actualId = randomUUID(); const detailId = randomUUID();
  try {
    const [identity] = await pool.query<RowDataPacket[]>("SELECT @@server_uuid uuid");
    expect(identity[0]?.uuid === "2db4856e-3269-11f1-9252-eaad70158eb2").toBe(false);
    const [columns] = await pool.query<RowDataPacket[]>("SHOW COLUMNS FROM sm_jobdesc_countdown");
    expect(columns.some(row => row.Field === "section_name")).toBe(false);
    expect(columns.some(row => row.Field === "work_description")).toBe(true);
    const [references] = await pool.query<RowDataPacket[]>("SELECT c.car_id carId,c.division_id divisionId,c.panel_id panelId,c.job_type_id jobTypeId,mp.name_part panelName,mp.panel_name sectionName FROM sm_jobdesc_countdown c JOIN master_panels mp ON mp.id=c.panel_id WHERE c.id=?", ["fadcf4fd-25a1-5df0-8c30-f8f4e4fdfd32"]);
    const reference = references[0]!;
    const input = { carId: String(reference.carId), divisionId: Number(reference.divisionId), panelId: Number(reference.panelId), jobTypeId: String(reference.jobTypeId),
      targetHoursInitial: 3, deadlineDate: "2026-12-31", workDescription: "Ratakan busa bagian tengah", keterangan: "Catatan anggota, bukan instruksi",
      workSteps: [{ instruction: "Periksa bentuk" }, { instruction: "Sanding sisi kiri" }] };
    const params = { employeeId: "SM-03.004", scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } };
    const repo = new CountdownRepository(() => pool);
    const created = await repo.createCountdown(params, input);
    coreId = created.countdownId;
    expect(created).toMatchObject({ panelName: reference.panelName, sectionName: reference.sectionName, workDescription: input.workDescription, keterangan: input.keterangan });
    expect(created.workSteps?.map(step => step.instruction)).toEqual(["Periksa bentuk", "Sanding sisi kiri"]);
    const { workSteps: _steps, ...withoutSteps } = input;
    const edited = await repo.updateCountdown(params, coreId, { ...withoutSteps, workDescription: "Ujung kiri saja" });
    expect(edited?.workSteps?.map(step => step.instruction)).toEqual(["Periksa bentuk", "Sanding sisi kiri"]);
    await pool.execute("INSERT INTO sm_jobdesc_plan(id,core_id,task_date,assigned_user_id,jobdescription,note,dailyTargetHours) VALUES(?,?,'2026-12-30','SM-11.005',?,?, '01:00:00')", [planId, coreId, "Instruksi KD: sanding sisi kiri", "Alasan Plan: bahan baru tersedia"]);
    await pool.execute("INSERT INTO sm_jobdesc_actual(id,plandaily_id,duration_hours,billed_duration_hours,daily_notes,is_historical_unbilled) VALUES(?,?,1,NULL,?,1)", [actualId, planId, "Catatan Aktual: menunggu lem"]);
    await pool.execute("INSERT INTO sm_jobdesc_countdown_detail(id,countdown_id,car_id,ref_actual_id,employee_id,employee_name,employee_role,work_date,start_time,finish_time,raw_duration_hours,billed_hours,is_historical_unbilled,task_status) VALUES(?,?,?,?,'SM-11.005','KARSITO','OP_WORK','2026-12-30','14:00','15:00',1,NULL,1,'PENDING')", [detailId, coreId, reference.carId, actualId]);
    const detail = await repo.findCountdownDetail({ ...params, countdownId: coreId });
    const [employees] = await pool.query<RowDataPacket[]>("SELECT grade FROM sm_employee WHERE employee_id='SM-11.005'");
    expect(detail?.details[0]).toMatchObject({ instruction: "Instruksi KD: sanding sisi kiri", planNotes: "Alasan Plan: bahan baru tersedia", dailyNotes: "Catatan Aktual: menunggu lem", employeeGrade: String(employees[0]?.grade).trim(), billedHours: null });
    expect(detail?.details[0]?.employeeRole).toBe(detail?.details[0]?.employeeGrade);
    const cleared = await repo.updateCountdown(params, coreId, { ...withoutSteps, workDescription: null, workSteps: [] });
    expect(cleared?.workSteps).toEqual([]);
    expect(cleared?.workDescription).toBe(null);
    expect(cleared?.targetHoursInitial).toBe(3);
  } finally {
    await pool.execute("DELETE FROM sm_jobdesc_countdown_detail WHERE id=?", [detailId]);
    await pool.execute("DELETE FROM sm_jobdesc_actual WHERE id=?", [actualId]);
    await pool.execute("DELETE FROM sm_jobdesc_plan WHERE id=?", [planId]);
    if (coreId) await pool.execute("DELETE FROM sm_jobdesc_countdown WHERE id=?", [coreId]);
    await pool.end();
  }
});
