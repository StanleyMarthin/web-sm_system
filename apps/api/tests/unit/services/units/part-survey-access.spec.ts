import assert from "node:assert/strict";
import { test } from "bun:test";
import { DefaultUnitsService } from "@/services/units/units.service";
import type { WebSession } from "@/services/auth/session.service";

const scope = { canViewAllUnits: false, canViewAssignedUnits: false, divisionIds: [], managedDivisionIds: [], unitIds: [] };
const user = (permissions: string[]) => ({ user: { employeeId: "FIELD", fullName: "Field", permissions, scope } }) as unknown as WebSession;

test("survey-only part access follows Pendataan availability without widening operational or Data Unit scope", async () => {
  for (const permissions of [["UNIT_CATALOG_SURVEY"], ["UNIT_CATALOG_MANAGE"], ["TASK_EXECUTE"], ["COUNTDOWN_CREATE"]]) {
    const actor = user(permissions);
    const survey = permissions[0].startsWith("UNIT_CATALOG_");
    const original = structuredClone(actor);
    const calls: Array<{kind: string; input: Record<string, unknown>}> = [];
    const read = (kind: string) => async (input: Record<string, unknown>) => { calls.push({kind,input}); return null; };
    const service = new DefaultUnitsService({
      findUnitPanels: read("parts"), findUnitPanelDetail: read("detail"), findUnitSummary: read("summary"),
      createUnitPanel: async (input: Record<string, unknown>) => { calls.push({kind:"create",input}); return {id:7}; },
      updateUnitPanelSurvey: async (input: Record<string, unknown>) => { calls.push({kind:"survey",input}); return {before:{notes:""},after:{id:7,notes:"Retak"}}; },
    } as never, {log: async () => {}} as never);
    await service.getUnitPanels(actor,"CAR");
    await service.getUnitPanelDetail(actor,"CAR",7);
    await service.createUnitPanel(actor,"CAR",{operationKey:"op",businessEventKey:"op",section:"PINTU",name:"DOOR"} as never);
    await service.updateUnitPanelSurvey(actor,"CAR",7,{notes:"Retak",expectedNotesVersion:"a".repeat(64)});
    await service.getUnitSummary(actor,"CAR");
    for (const call of calls) {
      assert.equal(call.input.unitId,"CAR"); assert.equal(call.input.employeeId,"FIELD");
      if(call.kind==="summary" || call.kind==="detail") assert.equal(call.input.scope,scope);
      else assert.equal((call.input.scope as typeof scope).canViewAllUnits,survey);
      if(call.kind==="detail") {
        assert.equal((call.input.unitAccessScope as typeof scope).canViewAllUnits,survey);
        assert.equal(call.input.canViewMaterials,false);assert.equal(call.input.canViewInventory,false);
      }
    }
    assert.deepEqual(actor,original);
  }
});
