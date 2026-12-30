import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createUnitRequestSchema, updateUnitRequestSchema } from "@smsystem/contracts/unit";
import { UnitsRepository } from "@/repositories/units/units.repo";

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const env = {
  CORE_DB_NAME: "sms_db",
  PURCHASE_DB_NAME: "sms_purchase",
  WAREHOUSE_DB_NAME: "sms_warehouse",
  CLIENT_DB_NAME: "sms_client",
};

interface StoredCar {
  unitId: string;
  unitType: "PHYSICAL" | "VIRTUAL";
  unitName: string;
  customerName: string | null;
  kpId: string | null;
  status: string;
}

function createFakeUnitPool(options?: {
  initialCars?: StoredCar[];
  forceIdCollisions?: number;
}) {
  const cars = new Map<string, StoredCar>(
    (options?.initialCars ?? []).map((car) => [car.unitId, { ...car }]),
  );
  const idChecks: string[] = [];
  const executions: Array<{ sql: string; values: unknown[] }> = [];
  let remainingForcedCollisions = options?.forceIdCollisions ?? 0;

  const pool = {
    getConnection: async () => pool,
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT id FROM cars WHERE id = ?")) {
        const candidate = String(values[0] ?? "");
        idChecks.push(candidate);
        if (remainingForcedCollisions > 0) {
          remainingForcedCollisions -= 1;
          return [[{ id: candidate }]];
        }
        return [cars.has(candidate) ? [{ id: candidate }] : []];
      }

      if (sql.includes("WHERE ub.unitId = ?")) {
        const car = cars.get(String(values[0] ?? ""));
        if (!car) return [[]];
        return [[{
          unitId: car.unitId,
          unitType: car.unitType,
          unitName: car.unitName,
          plateNumber: null,
          policeNumber: null,
          customerName: car.customerName,
          vehicleYear: null,
          engineNumber: null,
          vehicleColor: null,
          vehicleNotes: null,
          hasBpkb: null,
          hasStnk: null,
          stnkTaxDueDate: null,
          bpkbTaxDueDate: null,
          restorationType: "FULL_RESTORATION",
          isMargin: 1,
          incomingDate: null,
          targetTdAwal: null,
          targetTdCoo: null,
          targetDelivery: null,
          deliveredAt: null,
          kpId: car.kpId,
          kdId: null,
          kpName: car.kpId ? "KP Test" : "-",
          kdName: null,
          advisorName: "-",
          etaDate: null,
          riskLevel: "UNKNOWN",
          progressPercent: 0,
          remainingHours: 0,
          woOpenCount: 0,
          prOpenCount: 0,
          qcIssueOpenCount: 0,
          issueOpenCount: 0,
          status: car.status,
        }]];
      }

      return [[]];
    },
    execute: async (sql: string, values: unknown[] = []) => {
      executions.push({ sql, values });
      if (sql.includes("INSERT INTO cars")) {
        const unitId = String(values[0]);
        const unitName = String(values[1]);
        const customerName = values[4] === null ? null : String(values[4]);
        const unitType = values[19] === "VIRTUAL" ? "VIRTUAL" : "PHYSICAL";
        cars.set(unitId, {
          unitId,
          unitType,
          unitName,
          customerName,
          kpId: null,
          status: "PLAN",
        });
      } else if (sql.includes("INSERT INTO car_project_assignment")) {
        const car = cars.get(String(values[1]));
        if (car) car.kpId = String(values[2]);
      } else if (sql.includes("UPDATE cars")) {
        const unitId = String(values[19]);
        const car = cars.get(unitId);
        if (car) {
          car.unitName = String(values[0]);
          car.customerName = values[3] === null ? null : String(values[3]);
        }
      }
      return [{ affectedRows: 1 }];
    },
  };

  return { pool, cars, idChecks, executions };
}

test("new physical vehicle defaults to an opaque UUIDv4 instead of a name+owner slug", async () => {
  const { pool } = createFakeUnitPool();
  const repository = new UnitsRepository(() => pool as never, env as never);

  const unit = await repository.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitId: null,
      unitType: "PHYSICAL",
      unitName: "MB 190 SL",
      customerName: "Budi Santoso",
      kpId: "SM-08.005",
    }),
  });

  expect(UUID_V4_PATTERN.test(unit.unitId)).toBe(true);
  expect(unit.unitId.length).toBe(36);
  expect(unit.unitId.toUpperCase().includes("MB")).toBe(false);
  expect(unit.unitId.toUpperCase().includes("BUDI")).toBe(false);
});

test("two physical vehicles with the same name and different owners receive distinct UUIDv4 IDs", async () => {
  const { pool } = createFakeUnitPool();
  const repository = new UnitsRepository(() => pool as never, env as never);

  const first = await repository.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitType: "PHYSICAL",
      unitName: "MB 190 SL",
      customerName: "Owner Alpha",
      kpId: "SM-08.005",
    }),
  });
  const second = await repository.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitType: "PHYSICAL",
      unitName: "MB 190 SL",
      customerName: "Owner Beta",
      kpId: "SM-08.005",
    }),
  });

  expect(UUID_V4_PATTERN.test(first.unitId)).toBe(true);
  expect(UUID_V4_PATTERN.test(second.unitId)).toBe(true);
  expect(first.unitId).not.toBe(second.unitId);
});

test("changing vehicle name and owner preserves primary ID for both UUID and legacy units", async () => {
  const { pool, executions } = createFakeUnitPool({
    initialCars: [
      {
        unitId: "MB500SEL_MRSILMY",
        unitType: "PHYSICAL",
        unitName: "MB 500 SEL",
        customerName: "Mr. Silmy",
        kpId: "SM-08.005",
        status: "PLAN",
      },
    ],
  });
  const repository = new UnitsRepository(() => pool as never, env as never);

  const created = await repository.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitType: "PHYSICAL",
      unitName: "Porsche 356",
      customerName: "Owner One",
      kpId: "SM-08.005",
    }),
  });

  const updatedUuid = await repository.updateUnit({
    actorId: "SYN-ACTOR",
    unitId: created.unitId,
    input: updateUnitRequestSchema.parse({
      unitType: "PHYSICAL",
      unitName: "Porsche 356 Speedster",
      customerName: "Owner Two",
      kpId: "SM-08.005",
    }),
  });
  expect(updatedUuid.before.unitId).toBe(created.unitId);
  expect(updatedUuid.after.unitId).toBe(created.unitId);
  expect(updatedUuid.after.unitName).toBe("Porsche 356 Speedster");
  expect(updatedUuid.after.customerName).toBe("Owner Two");

  const updatedLegacy = await repository.updateUnit({
    actorId: "SYN-ACTOR",
    unitId: "MB500SEL_MRSILMY",
    input: updateUnitRequestSchema.parse({
      unitType: "PHYSICAL",
      unitName: "MB 500 SEL Classic",
      customerName: "New Owner",
      kpId: "SM-08.005",
    }),
  });
  expect(updatedLegacy.after.unitId).toBe("MB500SEL_MRSILMY");
  expect(updatedLegacy.after.unitName).toBe("MB 500 SEL Classic");
  expect(updatedLegacy.after.customerName).toBe("New Owner");

  const updateQueries = executions.filter((entry) => entry.sql.includes("UPDATE cars"));
  expect(updateQueries.length).toBe(2);
  for (const query of updateQueries) {
    const setClause = query.sql.slice(query.sql.indexOf("SET"), query.sql.indexOf("WHERE"));
    expect(/\bid\s*=/iu.test(setClause)).toBe(false);
  }
});

test("virtual units preserve explicit internal IDs and default to UUIDv4 when omitted", async () => {
  const { pool } = createFakeUnitPool();
  const repository = new UnitsRepository(() => pool as never, env as never);

  const office = await repository.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitId: "OFFICE",
      unitType: "VIRTUAL",
      unitName: "Office Operations",
    }),
  });
  expect(office.unitId).toBe("OFFICE");

  await assert.rejects(
    repository.createUnit({
      actorId: "SYN-ACTOR",
      input: createUnitRequestSchema.parse({
        unitId: "OFFICE",
        unitType: "VIRTUAL",
        unitName: "Duplicate Office",
      }),
    }),
    /UNIT_ALREADY_EXISTS/,
  );

  const autoVirtual = await repository.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitId: null,
      unitType: "VIRTUAL",
      unitName: "Workshop Overhead",
    }),
  });
  expect(UUID_V4_PATTERN.test(autoVirtual.unitId)).toBe(true);
});

test("physical creation ignores explicit legacy slugs and generates distinct UUIDv4 IDs", async () => {
  const { pool, cars } = createFakeUnitPool();
  const repository = new UnitsRepository(() => pool as never, env as never);

  const first = await repository.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitId: "OLD-NAME_OWNER",
      unitType: "PHYSICAL",
      unitName: "MB 280 SL",
      customerName: "Owner First",
      kpId: "SM-08.005",
    }),
  });
  const second = await repository.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitId: "OLD-NAME_OWNER",
      unitName: "MB 280 SL",
      customerName: "Owner Second",
      kpId: "SM-08.005",
    }),
  });

  expect(first.unitId).not.toBe("OLD-NAME_OWNER");
  expect(second.unitId).not.toBe("OLD-NAME_OWNER");
  expect(UUID_V4_PATTERN.test(first.unitId)).toBe(true);
  expect(UUID_V4_PATTERN.test(second.unitId)).toBe(true);
  expect(first.unitId).not.toBe(second.unitId);
  expect(cars.has("OLD-NAME_OWNER")).toBe(false);
});

test("UUID collision retries with a fresh UUIDv4 without suffixing and fails after bounded attempts", async () => {
  const retryFixture = createFakeUnitPool({ forceIdCollisions: 1 });
  const retryRepo = new UnitsRepository(() => retryFixture.pool as never, env as never);

  const created = await retryRepo.createUnit({
    actorId: "SYN-ACTOR",
    input: createUnitRequestSchema.parse({
      unitType: "PHYSICAL",
      unitName: "MB 300 SL",
      customerName: "Owner Retry",
      kpId: "SM-08.005",
    }),
  });

  expect(retryFixture.idChecks.length).toBe(2);
  expect(UUID_V4_PATTERN.test(retryFixture.idChecks[0] ?? "")).toBe(true);
  expect(UUID_V4_PATTERN.test(retryFixture.idChecks[1] ?? "")).toBe(true);
  expect(retryFixture.idChecks[1]).not.toBe(retryFixture.idChecks[0]);
  expect(created.unitId).toBe(retryFixture.idChecks[1]);

  const exhaustedFixture = createFakeUnitPool({ forceIdCollisions: 10 });
  const exhaustedRepo = new UnitsRepository(() => exhaustedFixture.pool as never, env as never);

  await assert.rejects(
    exhaustedRepo.createUnit({
      actorId: "SYN-ACTOR",
      input: createUnitRequestSchema.parse({
        unitType: "PHYSICAL",
        unitName: "MB 300 SL",
        customerName: "Owner Exhausted",
        kpId: "SM-08.005",
      }),
    }),
    /UNIT_ID_GENERATION_FAILED/,
  );
  expect(exhaustedFixture.idChecks.length).toBe(5);
  expect(exhaustedFixture.idChecks.every((candidate) => UUID_V4_PATTERN.test(candidate))).toBe(true);
});
