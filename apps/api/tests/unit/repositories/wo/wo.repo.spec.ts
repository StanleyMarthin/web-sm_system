import { describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { MySqlWoRepository } from "../../../../src/repositories/wo/wo.repo";

function createRepositoryMock(options: {
  masterPanel?: { id: number; panelName: string | null; namePart: string | null } | null;
} = {}) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  let operation: unknown[] = [];
  const connection = {
    beginTransaction: async () => undefined,
    commit: async () => undefined,
    rollback: async () => undefined,
    release: () => undefined,
    query: async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      if (sql.includes("operation_key=? OR business_event_key=?")) return [[{ id: "1", operation_key: operation[0], business_event_key: operation[1], operation_type: operation[2], request_hash: operation[3], actor_employee_id: operation[4], completed_at: null }]];
      if (sql.includes("FROM sm_document_sequences")) return [[{ next_value: 1 }]];
      if (sql.includes("FROM sm_jobdesc_wo")) {
        return [[{ total: 0 }]];
      }
      if (sql.includes("FROM master_panels")) {
        return [options.masterPanel ? [options.masterPanel] : []];
      }
      return [[]];
    },
    execute: async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      if (sql.includes("sm_transaction_operations") && sql.includes("INSERT")) operation = params;
      return [{}];
    },
  };

  return {
    repository: new MySqlWoRepository(() => ({
      getConnection: async () => connection,
    }) as never, { CORE_DB_NAME: "sms_db", AUDIT_DB_NAME: "sms_log" }),
    statements,
  };
}

describe("MySqlWoRepository master panel relation", () => {
  it("uses the existing section snapshot before the broader panel name", async () => {
    const { repository, statements } = createRepositoryMock();
    await repository.create({ actorId: "EMP-1", fromDivisionId: 1 }, {
      operationKey: "WO-SECTION-TEST", carId: "UNIT-A", toDivisionId: 2, requestDate: "2026-12-04", isPriority: false,
      panelName: "Engine", jobDetail: null, estimatedHours: null, notes: null,
      items: [{ jobDetail: "Repair bracket", panelName: "Engine", sectionName: "Engine mounting",
        panelCategory: "BODY", addPanelToMaster: false, notes: null, estimatedHours: 2.5 }],
    });
    const insert = statements.find(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_wo"));
    expect(insert?.params[7]).toBe("Engine mounting");
  });

  it("does not silently create or ignore a requested Master Panel through WO", async () => {
    const { repository, statements } = createRepositoryMock();
    await rejects(repository.create({ actorId: "EMP-1", fromDivisionId: 1 }, {
      operationKey: "WO-PANEL-TEST", carId: "UNIT-A", toDivisionId: 2, requestDate: "2026-12-04", isPriority: false,
      panelName: "Engine", jobDetail: null, estimatedHours: null, notes: null,
      items: [{ jobDetail: "Repair bracket", panelName: "Engine", sectionName: null,
        panelCategory: "BODY", addPanelToMaster: true, notes: null, estimatedHours: 2.5 }],
    }), /WO_MASTER_PANEL_CREATE_DISABLED/u);
    expect(statements.some(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_wo"))).toBe(false);
    expect(statements.some(({ sql }) => sql.includes("INSERT INTO master_panels"))).toBe(false);
  });

  it("stores master_panel_id when WO is created from a valid master panel", async () => {
    const { repository, statements } = createRepositoryMock({
      masterPanel: {
        id: 12397,
        panelName: "91 DRIVER'S SEAT 2",
        namePart: "Locking Bracket",
      },
    });

    await repository.create(
      { actorId: "EMP-1", fromDivisionId: 1 },
      {
        operationKey: "WO-CREATE-TEST",
        carId: "220S",
        masterPanelId: 12397,
        toDivisionId: 2,
        requestDate: "2026-09-09",
        isPriority: false,
        panelName: null,
        jobDetail: "Repair bracket",
        estimatedHours: 2,
        notes: null,
        items: [],
      },
    );

    const insert = statements.find(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_wo"));
    expect(insert?.sql).toContain("master_panel_id");
    expect(insert?.params[4]).toBe(12397);
    expect(insert?.params[5]).toBe(1);
  });

  it("rejects a master panel that does not belong to the WO unit", async () => {
    const { repository } = createRepositoryMock({ masterPanel: null });

    let errorMessage = "";
    try {
      await repository.create(
        { actorId: "EMP-1", fromDivisionId: 1 },
        {
          operationKey: "WO-CREATE-TEST",
        carId: "UNIT-A",
          masterPanelId: 999,
          toDivisionId: 2,
          requestDate: "2026-09-09",
          isPriority: false,
          panelName: null,
          jobDetail: "Cross unit",
          estimatedHours: null,
          notes: null,
          items: [],
        },
      );
    } catch (error) {
      errorMessage = (error as Error).message;
    }

    expect(errorMessage).toBe("WO_MASTER_PANEL_NOT_FOUND");
  });

  it("keeps legacy WO creation by panelName with master_panel_id null", async () => {
    const { repository, statements } = createRepositoryMock();

    await repository.create(
      { actorId: "EMP-1", fromDivisionId: 1 },
      {
        operationKey: "WO-CREATE-TEST",
        carId: "LEGACY-UNIT",
        toDivisionId: 2,
        requestDate: "2026-09-09",
        isPriority: false,
        panelName: "BODY DEPAN",
        jobDetail: "Legacy WO",
        estimatedHours: null,
        notes: null,
        items: [],
      },
    );

    const insert = statements.find(({ sql }) => sql.includes("INSERT INTO sm_jobdesc_wo"));
    expect(insert?.params[4]).toBe(null);
    expect(insert?.params).toContain("BODY DEPAN");
  });

  it("does not resolve create requests through master panel names", async () => {
    const { repository, statements } = createRepositoryMock();

    await repository.create(
      { actorId: "EMP-1", fromDivisionId: 1 },
      {
        operationKey: "WO-CREATE-TEST",
        carId: "LEGACY-UNIT",
        toDivisionId: 2,
        requestDate: "2026-09-09",
        isPriority: false,
        panelName: "BODY DEPAN",
        jobDetail: "No name lookup",
        estimatedHours: null,
        notes: null,
        items: [],
      },
    );

    const createSql = statements.map(({ sql }) => sql).join("\n");
    expect(createSql.includes("WHERE name = ?")).toBe(false);
    expect(createSql.includes("WHERE panel_name = ?")).toBe(false);
  });
});
