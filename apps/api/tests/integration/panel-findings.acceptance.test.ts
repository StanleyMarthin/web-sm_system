import { expect, test } from "bun:test";
import { createPool, type RowDataPacket } from "mysql2/promise";
import { randomUUID } from "node:crypto";
import { PanelFindingsRepository } from "@/repositories/units/panel-findings.repo";
import { UnitCatalogRepository } from "@/repositories/units/unit-catalog.repo";
import { CountdownRepository } from "@/repositories/countdown/countdown.repo";
import { panelFindingInputSchema } from "@smsystem/contracts/panel-finding";

const socket = process.env.SMS_COUNTDOWN_STAGE_SOCKET;
(socket ? test : test.skip)("one physical Part retains independent findings, photo ownership, revisions and Countdown source", async () => {
  if (!socket?.startsWith("/tmp/sms-plan30-stage-") || !socket.endsWith("/mysql.sock")) throw Error("ISOLATED_SOCKET_REQUIRED");
  const pool = createPool({ socketPath: socket, user: "root", database: "sms_db" });
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const actorId = "SM-03.004";
  const photos: number[] = [];
  let countdownId: string | undefined;
  try {
    const [identity] = await pool.query<RowDataPacket[]>("SELECT @@server_uuid uuid");
    expect(identity[0].uuid).not.toBe("2db4856e-3269-11f1-9252-eaad70158eb2");
    const [refs] = await pool.query<RowDataPacket[]>("SELECT cd.car_id unitId,cd.panel_id panelId,cd.job_type_id jobTypeId,cd.division_id divisionId FROM sm_jobdesc_countdown cd WHERE cd.id='fadcf4fd-25a1-5df0-8c30-f8f4e4fdfd32'");
    const { unitId, panelId, jobTypeId, divisionId } = refs[0];
    const [other] = await pool.query<RowDataPacket[]>("SELECT id FROM sm_divisi WHERE parent_id IS NULL AND id<>? LIMIT 1", [divisionId]);
    const otherDivision = Number(other[0].id);
    const repo = new PanelFindingsRepository(() => pool);
    const own = { actorId, allowedDivisionIds: [Number(divisionId)] };
    const foreign = { actorId, allowedDivisionIds: [otherDivision] };
    const input = panelFindingInputSchema.parse({ id: ids[0], divisionId: Number(divisionId), initialFinding: "Busa sisi kiri retak", workDescription: "Sanding sisi kiri", photoIds: [] });
    const [before] = await pool.query<RowDataPacket[]>("SELECT notes FROM master_panels WHERE id=?", [panelId]);
    for (let index = 0; index < 2; index++) {
      const [next] = await pool.query<RowDataPacket[]>("SELECT COALESCE(MAX(id),0)+1 id FROM masterpanel_images");
      const id = Number(next[0].id);
      await pool.execute("INSERT INTO masterpanel_images(id,part_id,url_image,caption) VALUES(?,?,?,?)", [id, panelId, `https://fixture.invalid/${ids[index]}.jpg`, "Disposable stage fixture"]);
      photos.push(id);
    }
    input.photoIds = [String(photos[0])];
    expect(await repo.save(unitId, panelId, input, own)).toMatchObject({ reused: false });
    expect(await repo.save(unitId, panelId, input, own)).toMatchObject({ reused: true });
    await repo.save(unitId, panelId, { ...input, id: ids[1], divisionId: otherDivision, initialFinding: "Kabel terlepas", photoIds: [String(photos[1])] }, foreign);
    await repo.save(unitId, panelId, { ...input, id: ids[2], initialFinding: "Kain sobek", photoIds: [] }, own);
    let findings = (await repo.list(unitId, panelId, own)).findings.filter(row => ids.includes(row.id));
    expect(findings).toHaveLength(3);
    expect(findings.find(row => row.id === ids[1])?.canEdit).toBe(false);
    expect(findings.find(row => row.id === ids[0])?.photos.map(photo => photo.id)).toEqual([String(photos[0])]);
    await expect(repo.save(unitId, panelId, { ...input, id: ids[1], expectedVersion: 1 }, own)).rejects.toThrow("PANEL_FINDING_FORBIDDEN");
    await expect(repo.save(unitId, panelId, { ...input, expectedVersion: 1, photoIds: [String(photos[1])] }, own)).rejects.toThrow("PANEL_FINDING_PHOTO_ASSIGNED");
    await expect(repo.save(unitId, panelId, { ...input, expectedVersion: 1, photoIds: ["999999999999999"] }, own)).rejects.toThrow("PANEL_FINDING_PHOTO_INVALID");
    const edited = { ...input, expectedVersion: 1, workDescription: "Ratakan ujung kiri" };
    await repo.save(unitId, panelId, edited, own);
    expect(await repo.save(unitId, panelId, edited, own)).toMatchObject({ reused: true });
    await expect(repo.save(unitId, panelId, { ...edited, workDescription: "Stale edit" }, own)).rejects.toThrow("PANEL_FINDING_CONFLICT");
    findings = (await repo.list(unitId, panelId, own)).findings.filter(row => ids.includes(row.id));
    expect(findings.find(row => row.id === ids[0])?.version).toBe(2);
    expect(findings.find(row => row.id === ids[1])?.initialFinding).toBe("Kabel terlepas");
    const surveys = await new UnitCatalogRepository(() => pool, {} as never).listSurveys(unitId);
    expect(surveys.find(row => row.id === `finding-${ids[0]}`)?.photos.map(photo => photo.url)).toEqual([`https://fixture.invalid/${ids[0]}.jpg`]);
    expect(surveys.find(row => row.id === `finding-${ids[1]}`)?.notes).toContain("Kabel terlepas");
    const [after] = await pool.query<RowDataPacket[]>("SELECT notes FROM master_panels WHERE id=?", [panelId]);
    expect(after).toEqual(before);
    const [unlinked] = await pool.query<RowDataPacket[]>("SELECT id FROM sm_jobdesc_countdown WHERE finding_id IN (?,?,?)", ids);
    expect(unlinked).toHaveLength(0);
    const countdown = new CountdownRepository(() => pool);
    const scope = { employeeId: actorId, scope: { canViewAllUnits: true, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] } };
    const draft = { carId: unitId, panelId: Number(panelId), jobTypeId, divisionId: Number(divisionId), targetHoursInitial: 2, deadlineDate: "2026-12-31", findingId: ids[0], workDescription: edited.workDescription };
    const created = await countdown.createCountdown(scope, draft);
    countdownId = created.countdownId;
    expect(created.findingId).toBe(ids[0]);
    await expect(countdown.createCountdown(scope, { ...draft, findingId: ids[1] })).rejects.toThrow("COUNTDOWN_FINDING_INVALID");
  } finally {
    if (countdownId) await pool.execute("DELETE FROM sm_jobdesc_countdown WHERE id=?", [countdownId]);
    await pool.execute("DELETE FROM sm_panel_findings WHERE id IN (?,?,?)", ids);
    for (const id of photos) await pool.execute("DELETE FROM masterpanel_images WHERE id=?", [id]);
    const [remaining] = await pool.query<RowDataPacket[]>("SELECT id FROM sm_panel_findings WHERE id IN (?,?,?)", ids);
    expect(remaining).toHaveLength(0);
    await pool.end();
  }
});
