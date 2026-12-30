import type { UnitPanelActivity, UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import type { Edge, Node } from "@xyflow/react";
import { primaryPartActivities } from "./part-tree";

export const partActivityLabels = {
  PART: "Part",
  COUNTDOWN: "Pekerjaan · Countdown",
  JOBDESC: "Plan harian",
  PR: "Permintaan pembelian · PR",
  WO: "Perintah kerja · WO",
  WOV: "Pekerjaan vendor",
};

export type PartWorkflowNode = Node<{
  title: string;
  kind: keyof typeof partActivityLabels;
  status: string | null;
  targetHours?: unknown;
  actualHours?: unknown;
  remainingHours?: unknown;
  progressPercent?: number | null;
}, "activity">;

export function partActivityHref(value: string | null): string | null {
  if (!value?.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  const url = new URL(value, "https://local.invalid");
  return url.origin === "https://local.invalid" && /^\/(?:countdown|job-plan|pr|wo|vendor)(?:\/|$)/u.test(url.pathname)
    ? `${url.pathname}${url.search}${url.hash}` : null;
}

export function buildPartWorkflow(detail: {
  panel: Pick<UnitPanelDetail["panel"], "id" | "name">;
  activities: UnitPanelActivity[];
}): { nodes: PartWorkflowNode[]; edges: Edge[] } {
  const partId = `part:${detail.panel.id}`;
  const activities = [...new Map(primaryPartActivities(detail.activities).map(activity => [`${activity.type}:${activity.id}`, activity])).values()]
    .sort((a, b) => a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
  const types = ["WO", "COUNTDOWN", "PR", "WOV"] as const;
  const ordered = types.flatMap(type => activities.filter(activity => activity.type === type));
  const nodes: PartWorkflowNode[] = [{ id: partId, type: "activity", position: { x: 0, y: 40 + Math.max(0, Math.floor((ordered.length - 1) / 2) * 95) }, data: { title: detail.panel.name, kind: "PART", status: null } }];
  const edges: Edge[] = [];
  ordered.forEach((activity, index) => {
    const id = `${activity.type}:${activity.id}`;
    const linkedWo = activity.type === "COUNTDOWN" ? activities.find(record => record.type === "WO" && String(record.metadata.linkedCountdownId ?? "") === activity.id) : undefined;
    nodes.push({ id, type: "activity", position: { x: 340 + (index % 2) * 340, y: 40 + Math.floor(index / 2) * 230 }, data: { title: activity.title, kind: activity.type, status: activity.status, targetHours: activity.metadata.targetHours, actualHours: activity.metadata.totalActualHours, remainingHours: activity.metadata.remainingHours, progressPercent: activity.metadata.progressPercent == null ? null : Number(activity.metadata.progressPercent) } });
    edges.push({ id: `link:${id}`, type: linkedWo ? "default" : "part", source: linkedWo ? `WO:${linkedWo.id}` : partId, target: id, label: linkedWo ? "Countdown WO" : undefined });
  });
  return { nodes, edges };
}
