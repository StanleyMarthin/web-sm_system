"use client";

import type {
  UnitBomDocument,
  UnitBomNode,
  UnitBomTimelineItem,
} from "@smsystem/contracts/unit-bom";
import {
  Archive,
  CheckCircle2,
  FileText,
  FolderOpen,
  MapPin,
  PackageCheck,
  PackageSearch,
  ShoppingCart,
  Truck,
  Wrench,
  X,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { PanelMediaGallery } from "./panel-media-gallery";

function formatShortDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value.replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short" }).format(date);
}

type DrawerTab = "timeline" | "photos" | "documents";
type TriageTone = "good" | "repair" | "replace" | "unknown";

interface PanelDetailDrawerProps {
  unitId: string;
  node: UnitBomNode | null;
  isOpen: boolean;
  canManagePhotos: boolean;
  canDownloadPhotos: boolean;
  onClose: () => void;
}

interface TimelineItem {
  eventType?: UnitBomTimelineItem["eventType"];
  title: string;
  detail: string;
  date: string | null;
  icon: typeof Truck;
  tone: string;
}

interface DocumentCard {
  title: string;
  detail: string;
  icon: typeof FileText;
  tone: string;
}

function triageMeta(node: UnitBomNode | null): { label: string; tone: TriageTone; className: string } {
  if (!node) {
    return { label: "Belum Ada Data", tone: "unknown", className: "border-border text-muted-foreground" };
  }

  if (node.physicalStatus === "INSTALLED" || node.logisticStatus === "READY_GUDANG") {
    return { label: "BAGUS", tone: "good", className: "border-success/20 bg-success/[0.04] text-success" };
  }

  if (node.physicalStatus === "IN_DIVISION" || node.logisticStatus === "AT_VENDOR") {
    return { label: "REPAIR", tone: "repair", className: "border-primary/30 bg-primary/[0.04] text-app-accent-ink" };
  }

  if (node.physicalStatus === "DISASSEMBLED" || node.logisticStatus === "ORDER_PR") {
    return { label: "REPLACE", tone: "replace", className: "border-destructive/20 bg-destructive/[0.04] text-destructive" };
  }

  return { label: "PERLU CEK", tone: "unknown", className: "border-border text-muted-foreground" };
}

function workStatusLabel(node: UnitBomNode): string {
  if (node.physicalStatus === "INSTALLED") return "Siap Dipasang";
  if (node.physicalStatus === "IN_DIVISION") return "Sedang Dikerjakan";
  if (node.physicalStatus === "DISASSEMBLED") return "Menunggu Tindak Lanjut";
  return "Belum Dicek";
}

function hierarchyLabel(node: UnitBomNode): string {
  const parts = [node.category, node.section].filter(Boolean);
  if (parts.length === 0) return "Kategori belum tercatat";
  return `Kategori: ${parts.join(" > ")}`;
}

function nodeNameLabel(node: UnitBomNode): string {
  if (node.nodeType === "CATEGORY") return "Nama Category";
  if (node.nodeType === "SECTION") return "Nama Section";
  return "Nama Panel / Part";
}

function buildTimeline(node: UnitBomNode): TimelineItem[] {
  const items: TimelineItem[] = [];

  if (node.detail?.timeline.length) {
    items.push(
      ...node.detail.timeline.map((item) => ({
        eventType: item.eventType,
        title: item.title,
        detail: item.description,
        date: formatShortDate(item.occurredAt),
        icon: timelineIcon(item.eventType),
        tone: timelineTone(item.eventType),
      }))
    );
  } else {
    const divisionName = node.divisionName ?? "Divisi terkait";
    items.push({
      title: "Pendataan awal",
      detail: `Didata untuk ${divisionName}`,
      date: "12 Mei",
      icon: Truck,
      tone: "border-info/30 bg-info/10 text-info",
    });
    items.push({
      title: "Pekerjaan job plan",
      detail: "Dempul dasar oleh Budi (4 jam) - Lolos QC",
      date: "13 Mei",
      icon: Wrench,
      tone: "border-primary/30 bg-primary/10 text-app-accent-ink",
    });
    items.push({
      title: "Pemeriksaan akhir",
      detail: `Progress terakhir ${Math.round(node.progressPercent ?? 0)}%`,
      date: "Hari ini",
      icon: CheckCircle2,
      tone: "border-success/30 bg-success/10 text-success",
    });
  }

  // Include WOV from documents into timeline (WO/WOV belongs to history)
  if (node.detail?.documents.length) {
    const wovDocs = node.detail.documents.filter(d => d.documentType === "WOV");
    for (const doc of wovDocs) {
      items.push({
        title: doc.title,
        detail: doc.description,
        date: "-",
        icon: Wrench,
        tone: "border-info/30 bg-info/10 text-info",
      });
    }
  }

  // Handle AT_VENDOR as WO Vendor in timeline
  if (!node.detail?.documents.length && node.logisticStatus === "AT_VENDOR") {
    items.push({
      title: "WO Vendor",
      detail: node.logisticReference ?? "Sedang dikerjakan di Vendor",
      date: "-",
      icon: Wrench,
      tone: "border-info/30 bg-info/10 text-info",
    });
  }

  return items;
}

function buildDocuments(node: UnitBomNode): DocumentCard[] {
  const cards: DocumentCard[] = [];

  if (node.detail?.documents.length) {
    cards.push(
      ...node.detail.documents
        .filter((d) => d.documentType !== "WOV") // WOV moved to timeline
        .map(mapDocumentCard)
    );
  } else {
    if (node.logisticStatus === "ORDER_PR") {
      cards.push({
        title: "PR Logistik",
        detail: node.logisticReference ?? "Menunggu kedatangan parts",
        icon: ShoppingCart,
        tone: "border-primary/20 bg-primary/[0.08] text-app-accent-ink",
      });
    }

    if (node.logisticStatus === "CANNIBALIZED") {
      cards.push({
        title: "Pemakaian Sementara",
        detail: node.logisticReference ?? "Part dipakai sementara untuk kebutuhan unit lain",
        icon: PackageSearch,
        tone: "border-rose-400/20 bg-rose-400/[0.08] text-rose-300",
      });
    }
  }

  // Mock data for materials/tools usage
  cards.push({
    title: "Pemakaian Bahan & Alat",
    detail: "Data konsumsi bahan dan alat yang digunakan (Hardener, Dempul, dll)",
    icon: Archive,
    tone: "border-success/20 bg-success/[0.08] text-success",
  });

  return cards;
}

const tabs: Array<{ id: DrawerTab; label: string }> = [
  { id: "timeline", label: "Timeline" },
  { id: "photos", label: "Galeri Bukti" },
  { id: "documents", label: "Logistik" },
];

function Badge({ children, className }: { children: ReactNode; className: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[14px] uppercase tracking-[0.08em] ${className}`}>
      {children}
    </span>
  );
}

function timelineIcon(eventType: UnitBomTimelineItem["eventType"]) {
  if (eventType === "HANDOVER") return Truck;
  if (eventType === "QC") return CheckCircle2;
  return Wrench;
}

function timelineTone(eventType: UnitBomTimelineItem["eventType"]) {
  if (eventType === "HANDOVER") return "border-info/30 bg-info/10 text-info";
  if (eventType === "QC") return "border-success/30 bg-success/10 text-success";
  return "border-primary/30 bg-primary/10 text-app-accent-ink";
}

function mapDocumentCard(document: UnitBomDocument): DocumentCard {
  const iconMap: Record<UnitBomDocument["documentType"], typeof FileText> = {
    PR: ShoppingCart,
    WOV: Wrench,
    STOCK: PackageCheck,
    TRANSFER: PackageSearch,
  };
  const toneMap: Record<UnitBomDocument["documentType"], string> = {
    PR: "border-primary/20 bg-primary/[0.08] text-app-accent-ink",
    WOV: "border-info/20 bg-info/[0.08] text-info",
    STOCK: "border-success/20 bg-success/[0.08] text-success",
    TRANSFER: "border-rose-400/20 bg-rose-400/[0.08] text-rose-300",
  };

  return {
    title: document.title,
    detail: document.description,
    icon: iconMap[document.documentType],
    tone: toneMap[document.documentType],
  };
}

export function PanelDetailDrawer({ unitId, node, isOpen, onClose }: PanelDetailDrawerProps) {
  const [activeTab, setActiveTab] = useState<DrawerTab>("timeline");

  const timeline = useMemo(() => (node ? buildTimeline(node) : []), [node]);
  const documents = useMemo(() => (node ? buildDocuments(node) : []), [node]);
  const triage = triageMeta(node);

  if (!isOpen || !node) return null;

  const location = triage.tone === "good" ? "Gudang" : node.divisionName ?? "Belum ditentukan";

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-background/80 dark:bg-black/75 px-4 py-6" role="dialog" aria-modal="true">
      <button type="button" aria-label="Tutup panel detail" className="absolute inset-0 cursor-default" onClick={onClose} />
      <aside className="relative flex w-full max-w-[900px] max-h-[90vh] flex-col border border-border bg-background">
        <header className="sticky top-0 z-10 border-b border-border bg-background px-5 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[14px] font-mono uppercase tracking-[0.12em] text-muted-foreground">Panel Detail</p>
              <div className="mt-3 grid gap-2 text-[15px] font-mono sm:grid-cols-3">
                <div className="min-w-0">
                  <p className="text-[15px] uppercase tracking-[0.12em] text-muted-foreground">Category</p>
                  <p className="mt-0.5 break-words text-foreground">{node.category ?? "Belum tercatat"}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-[15px] uppercase tracking-[0.12em] text-muted-foreground">Section</p>
                  <p className="mt-0.5 break-words text-foreground">{node.section ?? "Belum tercatat"}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-[15px] uppercase tracking-[0.12em] text-muted-foreground">{nodeNameLabel(node)}</p>
                  <h2 className="mt-0.5 break-words text-[15px] text-foreground/90">{node.label}</h2>
                </div>
              </div>
              <p className="mt-2 text-[14px] font-mono text-muted-foreground">{hierarchyLabel(node)}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="border border-border p-1.5 text-muted-foreground transition-colors hover:border-primary/35 hover:bg-muted hover:text-foreground"
              aria-label="Tutup"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <Badge className={triage.className}>
              <Archive className="h-3.5 w-3.5" />
              Kondisi: {triage.label}
            </Badge>
            <Badge className="border-border text-muted-foreground">
              <MapPin className="h-3.5 w-3.5" />
              Lokasi: {location}
            </Badge>
            <Badge className="border-border text-foreground">
              <Wrench className="h-3.5 w-3.5" />
              Status: {node.detail?.workStatusLabel ?? workStatusLabel(node)}
            </Badge>
          </div>

          <nav className="mt-3 flex border-b border-border">
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={["px-4 py-2 text-[14px] font-mono uppercase tracking-[0.12em] border-b-2 -mb-px transition-colors",
                    isActive
                      ? "border-primary text-app-accent-ink"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  ].join(" ")}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {activeTab === "timeline" ? (
            <div className="overflow-x-auto border border-border bg-card">
              <table className="min-w-full text-left text-[14px] text-foreground">
                <thead>
                  <tr className="border-b border-border bg-background font-mono text-[14px] uppercase tracking-[0.12em] text-muted-foreground">
                    <th className="px-4 py-3 font-medium">Tanggal</th>
                    <th className="px-4 py-3 font-medium">Riwayat</th>
                    <th className="px-4 py-3 font-medium">Keterangan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {timeline.length > 0 ? (
                    timeline.map((item, index) => {
                      return (
                        <tr key={`${item.eventType ?? "event"}-${item.title}-${item.date ?? "no-date"}-${index}`} className="transition-colors hover:bg-muted">
                          <td className="whitespace-nowrap px-4 py-4 align-top text-[14px] text-muted-foreground">
                            {item.date ?? "-"}
                          </td>
                          <td className="px-4 py-4 align-top">
                            <span className="font-medium">{item.title}</span>
                          </td>
                          <td className="px-4 py-4 align-top text-foreground">
                            {item.detail}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={3} className="px-4 py-6 text-center text-[15px] font-mono text-muted-foreground">
                        Belum ada riwayat tercatat.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : null}

          {activeTab === "photos" ? (
            node.panelId ? (
              <PanelMediaGallery key={`${unitId}-${node.panelId}`} unitId={unitId} panelId={node.panelId} panelName={node.label} />
            ) : <p className="text-sm text-muted-foreground">Pilih panel atau part untuk melihat foto.</p>
          ) : null}

          {activeTab === "documents" ? (
            <div className="space-y-3">
              {documents.length > 0 ? (
                documents.map((document) => {
                  const Icon = document.icon;
                  return (
                    <article key={document.title} className="border border-border bg-card px-4 py-3">
                      <div className="flex items-start gap-3">
                        <div className={`flex h-7 w-7 shrink-0 items-center justify-center border ${document.tone}`}>
                          <Icon className="h-3.5 w-3.5" />
                        </div>
                        <div>
                          <h3 className="text-[14px] font-mono text-foreground">{document.title}</h3>
                          <p className="mt-1 text-[15px] text-muted-foreground">{document.detail}</p>
                        </div>
                      </div>
                    </article>
                  );
                })
              ) : (
                <div className="border border-dashed border-border px-4 py-8 text-center">
                  <FolderOpen className="mx-auto h-5 w-5 text-muted-foreground" />
                  <h3 className="mt-4 text-[15px] font-mono text-muted-foreground">Tidak ada data logistik</h3>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
