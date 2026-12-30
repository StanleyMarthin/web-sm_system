import { afterAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgGridReactProps } from "ag-grid-react";
const original = { ...await import("ag-grid-react") };
let captured: AgGridReactProps;
mock.module("ag-grid-react", () => ({ ...original, AgGridReact: (props: AgGridReactProps) => { captured = props; return null; } }));
const { SmsAgGrid, SmsAgGridCore } = await import("@/shared/datagrid/sms-ag-grid");
afterAll(() => mock.module("ag-grid-react", () => original));

function popup(sheet = true) {
 const classes = new Set<string>(); const properties: Record<string, string> = {};
 const view = { innerWidth: 800, innerHeight: 500, visualViewport: null as unknown };
 const element = { ownerDocument: { defaultView: view }, classList: { add: (name: string) => classes.add(name) }, querySelector: () => sheet ? {} : null,
  style: { left: "700px", top: "-80px", setProperty: (name: string, value: string) => { properties[name] = value; } },
  getBoundingClientRect: () => ({ left: 700, top: -80, width: 322, height: 400 }) };
 return { element: element as unknown as HTMLElement, classes, properties, view };
}
function position(element: HTMLElement) { captured.postProcessPopup?.({ type: "columnFilter", ePopup: element } as never); }

test("Core and wrapper escape grid clipping by default, preserving explicit popup owners", () => {
 const previous = globalThis.document; const body = {} as HTMLElement;
 Object.assign(globalThis, { document: { body } });
 try { for (const Grid of [SmsAgGrid, SmsAgGridCore]) {
  renderToStaticMarkup(<Grid />); expect(captured.popupParent).toBe(body);
  const owner = {} as HTMLElement; renderToStaticMarkup(<Grid popupParent={owner} />); expect(captured.popupParent).toBe(owner);
 } } finally { if(previous) Object.assign(globalThis, {document:previous}); else Reflect.deleteProperty(globalThis,"document"); }
});
test("filter popup stays inside visible viewport after AG Grid positions it, then calls caller override", () => {
 const p = popup(); let caller = 0;
 renderToStaticMarkup(<SmsAgGridCore postProcessPopup={() => { caller++; expect(p.element.style.left).toBe("466px"); }} />);
 position(p.element);
 expect(p.classes.has("sms-spreadsheet-popup")).toBe(true);
 expect(p.properties["--sms-filter-max-height"]).toBe("476px");
 expect(p.element.style.top).toBe("12px"); expect(caller).toBe(1);
});
test("visual viewport offsets and keyboard height bound popup without changing custom filters", () => {
 renderToStaticMarkup(<SmsAgGridCore />);
 const p = popup(); p.view.visualViewport = {width:380,height:280,offsetLeft:15,offsetTop:70}; position(p.element);
 expect(p.properties["--sms-filter-max-height"]).toBe("256px"); expect(p.element.style.left).toBe("61px"); expect(p.element.style.top).toBe("82px");
 const custom = popup(false); position(custom.element);
 expect(custom.element.style.left).toBe("700px"); expect(custom.element.style.top).toBe("-80px"); expect(custom.classes.size).toBe(0);
});
