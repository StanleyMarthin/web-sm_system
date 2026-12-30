import { expect, test } from "bun:test";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createUnitRequestSchema, updateUnitRequestSchema, type UnitBoardRow } from "@smsystem/contracts/unit";
import {
  buildCreateUnitInput,
  buildUnitMutationInput,
  emptyUnitForm,
  emptyUnitMutationReferences,
  UnitMutationDialog,
  unitFormFromRow,
  type UnitFormState,
} from "@/modules/units/components/unit-mutation-dialog";

function collectElements(node: ReactNode, matches: ReactElement<Record<string, unknown>>[] = []) {
  if (!isValidElement<Record<string, unknown>>(node)) return matches;
  matches.push(node);
  const children = node.props.children;
  if (Array.isArray(children)) {
    for (const child of children) collectElements(child, matches);
  } else if (children) {
    collectElements(children as ReactNode, matches);
  }
  return matches;
}

test("physical create payload omits name+owner slug and forces server-generated unitId", () => {
  const form: UnitFormState = {
    ...emptyUnitForm(),
    unitType: "PHYSICAL",
    unitId: "MB-190-SL_MR-ALPHA",
    unitName: "MB 190 SL",
    customerName: "Mr. Alpha",
    kpId: "SM-08.005",
  };

  const payload = buildCreateUnitInput(form);
  const parsed = createUnitRequestSchema.parse(payload);

  expect(payload.unitId).toBeNull();
  expect(parsed.unitId).toBeNull();
  expect(parsed.unitType).toBe("PHYSICAL");
  expect(parsed.unitName).toBe("MB 190 SL");
  expect(parsed.customerName).toBe("Mr. Alpha");
});

test("virtual create payload preserves explicit identifier and accepts blank for automatic server ID", () => {
  const explicit = buildCreateUnitInput({
    ...emptyUnitForm(),
    unitType: "VIRTUAL",
    unitId: "OFFICE",
    unitName: "Office Operations",
  });
  expect(createUnitRequestSchema.parse(explicit).unitId).toBe("OFFICE");

  const automatic = buildCreateUnitInput({
    ...emptyUnitForm(),
    unitType: "VIRTUAL",
    unitId: "   ",
    unitName: "Workshop Overhead",
  });
  expect(createUnitRequestSchema.parse(automatic).unitId).toBeNull();
});

test("typing vehicle name and owner in create dialog never populates a unitId slug", () => {
  let state: UnitFormState = { ...emptyUnitForm(), unitType: "PHYSICAL", kpId: "SM-08.005" };
  const handleChange = (next: UnitFormState) => {
    state = next;
  };

  const renderDialog = () =>
    UnitMutationDialog({
      mode: "create",
      form: state,
      references: emptyUnitMutationReferences,
      pending: false,
      onChange: handleChange,
      onClose: () => {},
      onSubmit: () => {},
    });

  const elements = collectElements(renderDialog());
  const unitNameInput = elements.find((el) => el.type === "input" && el.props.placeholder === "Contoh: MB 190 SL");
  const ownerInput = elements.find((el) => el.type === "input" && el.props.list === "unit-customers");

  expect(unitNameInput).toBeDefined();
  expect(ownerInput).toBeDefined();

  (unitNameInput!.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: "MB 190 SL" } });
  const updatedElements = collectElements(renderDialog());
  const nextOwnerInput = updatedElements.find((el) => el.type === "input" && el.props.list === "unit-customers");
  (nextOwnerInput!.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: "Mr. Alpha" } });

  expect(state.unitName).toBe("MB 190 SL");
  expect(state.customerName).toBe("Mr. Alpha");
  expect(state.unitId).toBe("");
  expect(buildCreateUnitInput(state).unitId).toBeNull();
});

test("switching create unit type from VIRTUAL back to PHYSICAL clears manual virtual ID", () => {
  let state: UnitFormState = { ...emptyUnitForm(), unitType: "VIRTUAL", unitId: "OFFICE", unitName: "Office" };
  const tree = UnitMutationDialog({
    mode: "create",
    form: state,
    references: emptyUnitMutationReferences,
    pending: false,
    onChange: (next) => {
      state = next;
    },
    onClose: () => {},
    onSubmit: () => {},
  });

  const elements = collectElements(tree);
  const typeSelect = elements.find((el) => el.type === "select" && el.props.value === "VIRTUAL");
  expect(typeSelect).toBeDefined();

  (typeSelect!.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: "PHYSICAL" } });
  expect(state.unitType).toBe("PHYSICAL");
  expect(state.unitId).toBe("");
});

test("create mode shows read-only automatic message for physical units and edit mode preserves read-only ID", () => {
  const createPhysicalHtml = renderToStaticMarkup(
    <UnitMutationDialog
      mode="create"
      form={emptyUnitForm()}
      references={emptyUnitMutationReferences}
      pending={false}
      onChange={() => {}}
      onClose={() => {}}
      onSubmit={() => {}}
    />,
  );
  expect(createPhysicalHtml).toContain("Dibuat otomatis");
  expect(createPhysicalHtml).not.toContain("Otomatis dibuat server");
  expect(createPhysicalHtml).not.toContain("Otomatis dari nama unit dan pemilik");

  const createVirtualHtml = renderToStaticMarkup(
    <UnitMutationDialog
      mode="create"
      form={{ ...emptyUnitForm(), unitType: "VIRTUAL", unitId: "OFFICE" }}
      references={emptyUnitMutationReferences}
      pending={false}
      onChange={() => {}}
      onClose={() => {}}
      onSubmit={() => {}}
    />,
  );
  expect(createVirtualHtml).toContain('value="OFFICE"');
  expect(createVirtualHtml).toContain("Opsional (mis. OFFICE), kosong untuk otomatis");

  const legacyRow = {
    unitId: "MB500SEL_MRSILMY",
    unitType: "PHYSICAL",
    unitName: "MB 500 SEL",
    plateNumber: null,
    policeNumber: null,
    customerName: "Mr. Silmy",
    vehicleYear: null,
    engineNumber: null,
    vehicleColor: null,
    vehicleNotes: null,
    hasBpkb: null,
    hasStnk: null,
    stnkTaxDueDate: null,
    bpkbTaxDueDate: null,
    restorationType: "FULL_RESTORATION",
    isMargin: true,
    incomingDate: null,
    targetTdAwal: null,
    targetTdCoo: null,
    targetDelivery: null,
    deliveredAt: null,
    kpId: "SM-08.005",
    kdId: null,
    kpName: "KP",
    kdName: null,
    advisorName: "-",
    targetDeliveryDate: null,
    etaDate: null,
    riskLevel: "UNKNOWN",
    progressPercent: 0,
    remainingHours: 0,
    woOpenCount: 0,
    prOpenCount: 0,
    qcIssueOpenCount: 0,
    issueOpenCount: 0,
    status: "PLAN",
  } satisfies UnitBoardRow;

  const editForm = {
    ...unitFormFromRow(legacyRow),
    unitName: "MB 500 SEL Classic",
    customerName: "New Owner",
  };
  const editHtml = renderToStaticMarkup(
    <UnitMutationDialog
      mode="edit"
      form={editForm}
      references={emptyUnitMutationReferences}
      pending={false}
      onChange={() => {}}
      onClose={() => {}}
      onSubmit={() => {}}
    />,
  );
  expect(editHtml).toContain('value="MB500SEL_MRSILMY"');
  expect(editHtml).toContain("disabled");

  const updatePayload = buildUnitMutationInput(editForm);
  expect("unitId" in updatePayload).toBe(false);
  expect(updateUnitRequestSchema.parse(updatePayload).unitName).toBe("MB 500 SEL Classic");
});
