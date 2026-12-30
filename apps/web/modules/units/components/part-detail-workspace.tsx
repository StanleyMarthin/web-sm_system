"use client";

import type { UnitPanelActivity, UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import { useEffect, useMemo, useState } from "react";
import { PartDialog as WorkspaceDialog } from "./part-dialog";
import { WorkflowJobCreateForm } from "@/modules/workflow-job/components/workflow-job-create-form";
import type { WorkflowCreateType } from "@/modules/workflow-job/workflow-job-create";
import { PartWorkflowPanel } from "./part-workflow-panel";
import { PanelMediaGallery } from "./panel-media-gallery";
import { PartActivityDetail } from "./part-activity-detail";
import { primaryPartActivities } from "../part-tree";
import { PartAddMenu } from "./part-add-menu";
import { PartFindingsTable } from "./part-findings-table";
import type { PanelFinding } from "@smsystem/contracts/panel-finding";
import { fetchPanelFindings } from "@/shared/api/units/panel-findings";
import { PartCountdownHistory } from "./part-countdown-history";
import { PartInventory } from "./part-inventory";

export interface PartActionPermissions {
  canSurveyPanels?: boolean;
  canCreateCountdown: boolean;
  canCreateWo: boolean;
  canCreatePr: boolean;
  canCreateVendor: boolean;
}
export const partActionLabels: Record<WorkflowCreateType, string> = { COUNTDOWN: "Jobdesc / Countdown", WO: "Work Order", PR: "Order / Permintaan pembelian", WOV: "Pekerjaan vendor" };

export function PartDetailWorkspace({ detail: originalDetail, permissions, onRefresh }: { detail: UnitPanelDetail; permissions: PartActionPermissions; onRefresh: () => Promise<void> }) {
  const detail = { ...originalDetail, activities: primaryPartActivities(originalDetail.activities) };
  const [tab, setTab] = useState<"survey" | "activities" | "gallery" | "materials" | "timeline" | "part">("survey");
  const [create, setCreate] = useState<WorkflowCreateType | null>(null);
  useEffect(() => {
    const syncTab = () => {
      if (window.location.hash === "#materials") setTab("materials");
      if (window.location.hash === "#riwayat-pekerjaan") setTab("activities");
    };
    queueMicrotask(syncTab);
    window.addEventListener("hashchange", syncTab);
    return () => window.removeEventListener("hashchange", syncTab);
  }, []);
  const [selected, setSelected] = useState<UnitPanelActivity | null>(null);
  const allowed = (Object.keys(partActionLabels) as WorkflowCreateType[]).filter(type => ({ COUNTDOWN: permissions.canCreateCountdown, WO: permissions.canCreateWo, PR: permissions.canCreatePr, WOV: permissions.canCreateVendor })[type]);
  return <section className="space-y-4">
    <header>
      <p className="text-sm text-muted-foreground">{detail.panel.category} / {detail.panel.section}</p>
      <h2 className="mt-1 break-words text-xl font-semibold">{detail.panel.name}</h2>
      {detail.panel.partNumber ? <p className="mt-1 break-words text-sm text-muted-foreground">Nomor part: {detail.panel.partNumber}</p> : null}
    </header>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
      <div className="flex flex-wrap gap-1" aria-label="Tampilan detail Part">
        {([["survey", "Pendataan"], ["part", "Detail part"], ["activities", "Pekerjaan / order"], ["gallery", "Galeri"], ["materials", "Bahan penunjang"], ["timeline", "Alur pekerjaan"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)} className={`min-h-11 border-b-2 px-3 text-sm ${tab === value ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:bg-muted"}`}>{label}</button>)}
      </div>
      <PartAddMenu label="Tambah aktivitas" actions={allowed.map(type => ({ label: partActionLabels[type], onSelect: () => setCreate(type) }))} />
    </div>
    {tab === "survey" ? <PartFindingsTable key={`${detail.panel.id}:${detail.panel.notesVersion ?? detail.panel.notes}`} panel={detail.panel} canEdit={permissions.canSurveyPanels ?? false} onSaved={() => { void onRefresh(); }} /> : null}
    {tab === "part" ? <PartInventory detail={detail} /> : null}
    {tab === "activities" ? <>
      {detail.activities.length ? <div id="riwayat-pekerjaan" className="scroll-mt-24 overflow-x-auto border border-border"><table className="w-full text-left text-sm">
        <thead className="bg-muted"><tr>{["Pekerjaan / dokumen", "Tanggal", "PIC", "Progres", "Status", "Target", "Aktual", "Sisa"].map(label => <th key={label} scope="col" className="whitespace-nowrap p-3 font-medium">{label}</th>)}</tr></thead>
        <tbody>{detail.activities.map(activity => <PartCountdownHistory key={`${activity.type}:${activity.id}`} activity={activity} onSelect={() => setSelected(activity)} />)}</tbody>
      </table></div> : <p className="py-4 text-sm text-muted-foreground">Belum ada pekerjaan atau dokumen. Gunakan tombol + sesuai kebutuhan.</p>}
      {detail.warnings?.map(warning => <p key={warning} role="status" className="text-sm text-muted-foreground">{warning}</p>)}
    </> : null}
    {tab === "materials" ? <section id="materials" className="scroll-mt-24 space-y-2"><h3 className="font-semibold">Bahan penunjang &amp; penggunaan</h3>
      {detail.materials?.length ? <div className="overflow-x-auto border border-border"><table className="w-full text-left text-sm"><thead className="bg-muted"><tr>{["Bahan", "Dipakai", "Dikembalikan", "Pemakaian bersih", "Pengguna / tanggal"].map(label => <th key={label} className="p-3">{label}</th>)}</tr></thead><tbody>{detail.materials.map(material => <tr key={material.id} className="border-t border-border"><td className="p-3">{material.itemName}</td><td className="p-3">{material.consumedQuantity} {material.uom}</td><td className="p-3">{material.reversedQuantity === null ? "-" : `${material.reversedQuantity} ${material.uom}`}</td><td className="p-3">{material.netQuantity === null ? "-" : `${material.netQuantity} ${material.uom}`}</td><td className="p-3">{material.employeeName} · {material.usageDate}</td></tr>)}</tbody></table></div> : <p className="py-4 text-sm text-muted-foreground">Belum ada pemakaian bahan penunjang yang tercatat pada Part ini.</p>}
      {detail.warnings?.map(warning => <p key={warning} role="status" className="text-sm text-muted-foreground">{warning}</p>)}
    </section> : null}
    {tab === "gallery" ? <PanelMediaGallery unitId={detail.unitId} panelId={detail.panel.id} panelName={detail.panel.name} /> : null}
    {tab === "timeline" ? <PartWorkflowPanel detail={detail} /> : null}
    {selected ? <WorkspaceDialog title="Detail pekerjaan / dokumen" onClose={() => setSelected(null)}><PartActivityDetail key={`${selected.type}:${selected.id}`} activity={selected} /></WorkspaceDialog> : null}
    {create ? <PartCreateDialog detail={detail} type={create} onClose={() => setCreate(null)} onCreated={() => { setCreate(null); void onRefresh(); }} /> : null}
  </section>;
}

export function PartCreateDialog({ detail, type, initialFindings, onClose, onCreated }: { detail: UnitPanelDetail; type: WorkflowCreateType; initialFindings?: string; onClose: () => void; onCreated: () => void }) {
  const [saving, setSaving] = useState(false);
  const [findings, setFindings] = useState<PanelFinding[]>([]);
  const [selectedFindingId, setSelectedFindingId] = useState("");
  const [findingError, setFindingError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (type === "COUNTDOWN") void fetchPanelFindings(detail.unitId, detail.panel.id).then(result => { if (active) setFindings(result.findings); }).catch(() => { if (active) setFindingError("Temuan Part belum dapat dimuat. Tutup lalu coba lagi."); });
    return () => { active = false; };
  }, [type, detail.unitId, detail.panel.id]);
  const selectedFinding = findings.find(finding => finding.id === selectedFindingId);
  const context = useMemo(() => ({ carId: detail.unitId, panelId: detail.panel.id, panelName: detail.panel.name, panelCategory: detail.panel.category, sectionName: detail.panel.section, initialFindings: selectedFinding?.initialFinding ?? initialFindings ?? "", workDescription: selectedFinding?.workDescription ?? "", findingId: selectedFinding?.id ?? null, divisionId: selectedFinding?.divisionId ? String(selectedFinding.divisionId) : undefined }), [detail.unitId, detail.panel.id, detail.panel.name, detail.panel.category, detail.panel.section, detail.panel.notes, initialFindings, selectedFinding]);
  return <WorkspaceDialog title={`Tambah ${partActionLabels[type]}`} pending={saving} onClose={onClose}>
    {type === "COUNTDOWN" ? <label className="mb-4 block space-y-2 text-sm"><span>Temuan awal sumber (opsional)</span><select value={selectedFindingId} disabled={saving} onChange={event => setSelectedFindingId(event.target.value)} className="min-h-11 w-full border border-border bg-background px-3"><option value="">Tanpa temuan terpilih</option>{findings.map(finding => <option key={finding.id} value={finding.id}>{finding.divisionName || "Divisi belum ditentukan"} · {finding.initialFinding}</option>)}</select>{findingError ? <span role="alert" className="block text-destructive">{findingError}</span> : null}</label> : null}
    <WorkflowJobCreateForm context={context}
      unitName={detail.countdownReferences.units.find(unit => unit.value === detail.unitId)?.label ?? "Unit terkait"}
      references={detail.countdownReferences} allowedTypes={[type]} defaultType={type} isSaving={saving} onSavingChange={setSaving}
      onCancel={onClose} onCreated={onCreated} />
  </WorkspaceDialog>;
}
