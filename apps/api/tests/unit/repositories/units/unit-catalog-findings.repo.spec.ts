/*
Tujuan: Menjaga temuan pendataan terpisah dari nama pekerjaan Countdown.
Caller: Bun test runner.
Dependensi: UnitCatalogRepository dengan transaksi in-memory.
Main Functions: Countdown findings regression.
Side Effects: Tidak ada akses database atau jaringan nyata.
*/
import { expect, it } from "bun:test";
import { UnitCatalogRepository } from "../../../../src/repositories/units/unit-catalog.repo";

for (const notes of ["Busa retak; bahas dengan KD", "   ", null]) {
  it(`stores findings separately from job description: ${JSON.stringify(notes)}`, async () => {
    const inserts: Array<{sql: string; params: unknown[]}> = [];
    let committed = false;
    const connection = {
      beginTransaction: async () => undefined,
      commit: async () => { committed = true; },
      rollback: async () => undefined,
      release: () => undefined,
      query: async () => [[{status: "ACTIVE"}]],
      execute: async (sql: string, params: unknown[]) => {
        inserts.push({sql, params});
        return [{affectedRows: 1}];
      },
    };
    const repository = new UnitCatalogRepository(
      () => ({getConnection: async () => connection}) as never, {} as never,
    );
    Object.assign(repository, {
      getPanel: async () => ({id: 11}),
      refreshPanelStatus: async () => undefined,
    });
    await repository.createPanelJobdescs("CAR-1", 11, {jobs: [{
      divisionId: 12, jobTypeId: "REPAIR", description: "Repair busa",
      targetHoursInitial: 2, picPlan: "PIC-1", requiredGrade: null,
      standardHours: null, startDate: null, deadlineDate: null,
      notes, taskCategory: "MAIN",
    }]});
    const statement = inserts.find(({sql}) => sql.includes("INSERT INTO sm_jobdesc_countdown"));
    expect(statement?.sql).toContain("temuan_awal");
    expect(statement?.params.at(-1)).toBe(notes?.trim() || null);
    expect(statement?.params.length).toBe(statement?.sql.match(/\?/gu)?.length);
    expect(statement?.params).toContain("Repair busa");
    expect(committed).toBe(true);
  });
}
