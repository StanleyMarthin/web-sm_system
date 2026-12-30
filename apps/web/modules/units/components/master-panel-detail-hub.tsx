"use client";

import type { UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PartDetailWorkspace, type PartActionPermissions } from "./part-detail-workspace";

export function MasterPanelDetailHub({ detail, permissions }: { detail: UnitPanelDetail; permissions: PartActionPermissions }) {
  const router = useRouter();
  return <section className="space-y-4">
    <Link href={`/units/${encodeURIComponent(detail.unitId)}?tab=master-panel`} className="inline-flex min-h-11 items-center border border-border px-3 text-sm hover:bg-muted">Kembali ke daftar Part</Link>
    <PartDetailWorkspace key={`${detail.unitId}:${detail.panel.id}`} detail={detail} permissions={permissions} onRefresh={async () => router.refresh()} />
  </section>;
}
