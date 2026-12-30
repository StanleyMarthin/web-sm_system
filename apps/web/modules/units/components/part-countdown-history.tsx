"use client";

import type { UnitPanelActivity } from "@smsystem/contracts/unit-panel";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { partHours } from "../part-tree";
import { partActivityLabels } from "../part-workflow";

export function PartCountdownHistory({ activity, onSelect }: { activity: UnitPanelActivity; onSelect: () => void }) {
  const metadata = activity.metadata;
  return <tr className="border-t border-border align-top">
    <td className="min-w-64 p-3">
      {activity.type === "COUNTDOWN" ? <p className="break-words py-2 font-medium">{activity.title}</p> : <button type="button" onClick={onSelect} className="min-h-11 w-full break-words py-2 text-left font-medium underline decoration-border underline-offset-4">{activity.title}</button>}
      <p className="text-xs text-muted-foreground">{partActivityLabels[activity.type]}{activity.type === "COUNTDOWN" ? ` · ${metadata.divisionName || "Divisi belum ditentukan"}` : ""}</p>
    </td>
    <td className="whitespace-nowrap p-3">{activity.date?.slice(0, 10) || "-"}</td>
    <td className="min-w-36 p-3">{String(metadata.picName || "-")}</td>
    <td className="p-3 tabular-nums">{metadata.progressPercent == null ? "-" : `${metadata.progressPercent}%`}</td>
    <td className="p-3">{humanizeCodeLabel(activity.status)}</td>
    {[metadata.targetHours, metadata.totalActualHours, metadata.remainingHours].map((value, index) => <td key={index} className="p-3 tabular-nums">{partHours(value)}</td>)}
  </tr>;
}
