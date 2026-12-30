"use client";

import type { UnitPanelActivity } from "@smsystem/contracts/unit-panel";
import Link from "next/link";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { partActivityHref, partActivityLabels } from "../part-workflow";
import { partHours } from "../part-tree";

export function PartActivityDetail({ activity }: { activity: UnitPanelActivity }) {
  if (activity.type === "COUNTDOWN") return null;
  const href = partActivityHref(activity.url);
  return <section className="space-y-4 text-sm" aria-label="Detail aktivitas">
    <div>
      <p className="text-muted-foreground">{partActivityLabels[activity.type]} · {humanizeCodeLabel(activity.status)}</p>
      <h3 className="mt-1 whitespace-pre-wrap break-words text-lg font-semibold">{activity.title}</h3>
    </div>
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {[["Target kerja", activity.metadata.targetHours], ["Jam aktual", activity.metadata.totalActualHours], ["Sisa jam", activity.metadata.remainingHours]].map(([label, value]) => <div key={String(label)}><dt className="text-muted-foreground">{String(label)}</dt><dd className="mt-1 font-semibold">{partHours(value)}</dd></div>)}
    </dl>
    {Object.entries(activity.metadata).filter(([key, value]) => ["temuanAwal", "keterangan", "jobDetail", "divisionName", "vendorName", "itemSummary"].includes(key) && typeof value === "string" && value.trim()).map(([key, value]) => <p key={key} className="whitespace-pre-wrap break-words">{String(value)}</p>)}
    {href ? <Link className="inline-flex min-h-11 items-center border border-border px-3 underline" href={href}>Buka halaman lengkap</Link> : null}
  </section>;
}
