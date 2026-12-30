import { describe, expect, test } from "bun:test";
import type { UnitPanelActivity } from "@smsystem/contracts/unit-panel";
import { buildPartWorkflow, partActivityHref } from "@/modules/units/part-workflow";

function activity(type: UnitPanelActivity["type"], id: string, metadata = {}): UnitPanelActivity {
  return { type, id, title: `${type} ${id}`, status: "OPEN", date: null, url: null, metadata };
}

describe("Part workflow from recorded activities", () => {
  const panel = { id: 12, name: "DOORTRIM LH" };
  test("empty Parts have no invented jobs or stages", () => {
    const graph = buildPartWorkflow({ panel, activities: [] });
    expect(graph.nodes.map(node => node.id)).toEqual(["part:12"]);
    expect(graph.nodes[0].data.title).toBe("DOORTRIM LH");
    expect(graph.edges).toEqual([]);
  });
  test("activity identity includes type; duplicate records do not create duplicate nodes", () => {
    const records = [activity("COUNTDOWN", "1"), activity("PR", "1"), activity("PR", "1"), activity("JOBDESC", "1")];
    const graph = buildPartWorkflow({ panel, activities: records });
    expect(new Set(graph.nodes.map(node => node.id)).size).toBe(3);
    expect(graph.edges).toHaveLength(2);
    expect(graph.nodes.some(node => node.id === "JOBDESC:1")).toBe(false);
    expect(graph.edges.every(edge => edge.source === "part:12")).toBe(true);
    expect(records).toHaveLength(4);
  });
  test("only an explicit WO link connects to a Countdown; dates and titles never imply order", () => {
    const records = [activity("WO", "w1", { linkedCountdownId: "c1" }), activity("COUNTDOWN", "c1"), activity("WO", "w2", { linkedCountdownId: "missing" }), activity("PR", "p1")];
    const graph = buildPartWorkflow({ panel, activities: records });
    expect(graph.edges.find(edge => edge.target === "COUNTDOWN:c1")).toMatchObject({ source: "WO:w1" });
    expect(graph.edges.find(edge => edge.target === "WO:w2")).toMatchObject({ source: "part:12" });
    const ids = new Set(graph.nodes.map(node => node.id));
    expect(graph.edges.every(edge => ids.has(edge.source) && ids.has(edge.target))).toBe(true);
    expect(buildPartWorkflow({ panel, activities: [...records].reverse() })).toEqual(graph);
  });
  test("links stay within operational pages; untrusted URLs are not clickable", () => {
    expect(partActivityHref("/job-plan?planId=abc")).toBe("/job-plan?planId=abc");
    expect(partActivityHref("/countdown/a")).toBe("/countdown/a");
    for (const url of [null, "https://outside.test/wo/1", "//outside.test", "//[", "/\\outside.test", "javascript:alert(1)", "/auth/logout", "/wo/../auth/logout"]) {
      expect(partActivityHref(url)).toBeNull();
    }
  });
});
