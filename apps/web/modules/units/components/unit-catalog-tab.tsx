/*
Tujuan: Workspace catalog unit berbasis AG Grid Community.
Caller: unit workspace shell.
Dependensi: API unit-catalog, helper spreadsheet, sweet alert.
Main Functions: overview panel, pilih panel, edit batch item, upload media referensi, search.
Side Effects: HTTP fetch/update catalog dan upload file reference.
*/

"use client";

import type { CatalogOverview, CatalogWorkspace } from "@smsystem/contracts/unit-catalog";
import { AlertCircle, ArrowUpDown, ImagePlus, MapPin, Maximize2, Pencil, Printer, RotateCcw, Save, Search, Settings2, Trash2, X, ZoomIn, ZoomOut } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { CatalogPanelManager } from "@/modules/units/components/catalog-panel-manager";
import { UnitCatalogEditor } from "@/modules/units/components/unit-catalog-editor";
import { PartDialog } from "./part-dialog";
import { UnitCatalogSurveys } from "./unit-catalog-surveys";
import {
  appendEmptyCatalogDraftRow,
  catalogPositionFromPoint,
  catalogImageMaxBytes,
  clampCatalogImageZoom,
  createCatalogWorkspaceDraft,
  getCatalogImageFilesFromClipboardItems,
  getCatalogImageHoverPosition,
  isCatalogDraftDirty,
  isValidCatalogImageFile,
  parseCatalogPositionMarker,
  removeCatalogDraftImage,
  resolveCatalogPanelImagesForSave,
  serializeCatalogDraftRows,
  stageCatalogImageFiles,
  workspaceDraftFromWorkspace,
  type CatalogWorkspaceDraft,
} from "@/modules/units/helpers/unit-catalog-sheet";
import {
  confirmUnitCatalogSurvey,
  fetchUnitCatalog,
  fetchUnitCatalogPanelWorkspace,
  saveUnitCatalogSurvey,
  saveUnitCatalogPanelWorkspace,
  searchUnitCatalog,
} from "@/shared/api/units/unit-catalog";
import { getApiBaseUrl, getProxiedImageUrl } from "@/shared/api/config/config";
import { useSweetAlert } from "@/shared/ui/sweet-alert";
import { ActionButton, CompactInput, CompactTextarea, FieldLabel, PageHeader, SectionCard } from "@/shared/ui/compact";
import styles from "./catalog-workspace.module.css";

interface UnitCatalogTabProps {
  unitId: string;
  unitName: string;
  canManageCatalog: boolean;
  canCreateCatalog?: boolean;
}

type SurveyForm = {
  actualName: string;
  availabilityStatus: "AVAILABLE" | "NOT_AVAILABLE" | "UNKNOWN" | "INSTALLED" | "REMOVED" | "STORED";
  conditionStatus: "GOOD" | "RESTORE" | "NOT_USABLE";
  isRestoration: boolean;
  notes: string;
};

function groupPanelsByComponent(overview: CatalogOverview | null) {
  if (!overview) return [];
  return overview.components.map((component) => ({
    component,
    panels: overview.panels.filter((panel) => panel.componentId === component.id),
  }));
}

function formatItemCount(value: number) {
  return new Intl.NumberFormat("id-ID").format(value);
}

function formatBytes(value: number) {
  return `${Math.round(value / 1024 / 1024)} MB`;
}

function surveyStatusText(row: CatalogWorkspaceDraft["rows"][number]) {
  if (row.surveyStatus === "MASTER_PANEL_CREATED") return "Proses restore";
  if (row.surveyStatus === "SUDAH_DIDATA" || row.isRestoration) return "Pendataan selesai";
  return "Belum didata";
}

function availabilityText(value: CatalogWorkspaceDraft["rows"][number]["availabilityStatus"]) {
  if (value === "AVAILABLE") return "Ada";
  if (value === "NOT_AVAILABLE") return "Tidak Ada";
  if (value === "INSTALLED") return "Terpasang";
  if (value === "REMOVED") return "Dilepas";
  if (value === "STORED") return "Tersimpan";
  if (value === "UNKNOWN") return "Tidak Ditemukan";
  return "-";
}

function conditionText(value: CatalogWorkspaceDraft["rows"][number]["conditionStatus"]) {
  if (value === "GOOD") return "Layak";
  if (value === "RESTORE") return "Restorasi";
  if (value === "NOT_USABLE") return "Tidak Layak";
  return "-";
}

function humanizeCatalogLabel(value: string, options: { removeLeadingCode?: boolean } = {}) {
  let cleaned = value
    .replace(/[_-]+/gu, " ")
    .replace(/[`´’]/gu, "'")
    .replace(/\s+/gu, " ")
    .trim();

  if (options.removeLeadingCode) {
    cleaned = cleaned.replace(/^\d+[A-Z]?\s+/iu, "");
  }

  return cleaned
    .toLowerCase()
    .replace(/\b\p{L}/gu, (char) => char.toUpperCase());
}

function MediaThumb({
  src,
  alt,
  active,
  onClick,
}: {
  src: string;
  alt: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative aspect-[4/3] overflow-hidden border ${active ? "border-primary" : "border-border"}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={getProxiedImageUrl(src)} alt={alt} className="h-full w-full object-cover" />
    </button>
  );
}

export function UnitCatalogTab({ unitId, unitName, canManageCatalog, canCreateCatalog = false }: UnitCatalogTabProps) {
  const router = useRouter();
  const [mode, setMode] = useState<"catalog" | "survey">("catalog");
  const sweetAlert = useSweetAlert();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [overview, setOverview] = useState<CatalogOverview | null>(null);
  const [workspace, setWorkspace] = useState<CatalogWorkspace | null>(null);
  const [baseline, setBaseline] = useState<CatalogWorkspaceDraft | null>(null);
  const [draft, setDraft] = useState<CatalogWorkspaceDraft>(createCatalogWorkspaceDraft());
  const [selectedPanelId, setSelectedPanelId] = useState<number | null>(null);
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [selectedMediaIndex, setSelectedMediaIndex] = useState(0);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [componentFilter, setComponentFilter] = useState("");
  const [panelSearch, setPanelSearch] = useState("");
  const [gridSearch, setGridSearch] = useState("");
  const [searchHits, setSearchHits] = useState<Array<{
    itemId: number;
    panelId: number;
    panelName: string;
    componentName: string;
    code: string | null;
    partNumber: string | null;
    itemName: string | null;
  }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadingPanel, setLoadingPanel] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [managePanelMode, setManagePanelMode] = useState(false);
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [deletedItemIds, setDeletedItemIds] = useState<number[]>([]);
  const [deletedPanelImageIds, setDeletedPanelImageIds] = useState<number[]>([]);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [imageZoomOpen, setImageZoomOpen] = useState(false);
  const [imageZoom, setImageZoom] = useState(1);
  const [imageHoverPosition, setImageHoverPosition] = useState<{ x: number; y: number } | null>(null);
  const [drawerRowId, setDrawerRowId] = useState<string | null>(null);
  const [markerRowId, setMarkerRowId] = useState<string | null>(null);
  const [surveySaving, setSurveySaving] = useState(false);
  const [surveyForm, setSurveyForm] = useState<SurveyForm>({
    actualName: "",
    availabilityStatus: "AVAILABLE",
    conditionStatus: "RESTORE",
    isRestoration: false,
    notes: "",
  });

  const dirty = baseline ? isCatalogDraftDirty(baseline, draft) : false;
  const groupedPanels = useMemo(() => groupPanelsByComponent(overview), [overview]);
  const drawerRow = useMemo(() => draft.rows.find((row) => row.rowId === drawerRowId) ?? null, [draft.rows, drawerRowId]);
  const markerRow = useMemo(() => draft.rows.find((row) => row.rowId === markerRowId) ?? null, [draft.rows, markerRowId]);
  const markerPosition = useMemo(() => parseCatalogPositionMarker(markerRow?.position), [markerRow?.position]);
  const selectedComponentLabel = workspace ? humanizeCatalogLabel(workspace.panel.componentName) : "";
  const selectedPanelTitle = workspace ? humanizeCatalogLabel(workspace.panel.panelName, { removeLeadingCode: true }) : "";
  const activeMarkerRow = markerRowId ? draft.rows.find((row) => row.rowId === markerRowId) ?? null : null;
  const canWriteMarker = Boolean(activeMarkerRow && !activeMarkerRow.promotedPanelId);
  const filteredGroups = useMemo(() => {
    const keyword = panelSearch.trim().toLowerCase();
    return groupedPanels
      .filter((group) => !componentFilter || String(group.component.id) === componentFilter)
      .map((group) => ({
        ...group,
        panels: group.panels.filter((panel) => !keyword || panel.panelName.toLowerCase().includes(keyword)),
      }))
      .filter((group) => group.panels.length > 0);
  }, [componentFilter, groupedPanels, panelSearch]);

  useEffect(() => {
    void loadOverview();
  }, [unitId]);

  useEffect(() => {
    if (!editMode || !workspace) return;
    const handlePaste = (event: ClipboardEvent) => {
      const files = getCatalogImageFilesFromClipboardItems(Array.from(event.clipboardData?.items ?? []));
      if (files.length === 0) return;
      event.preventDefault();
      stageImages(files);
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [editMode, workspace]);

  useEffect(() => {
    if (!panelSearch.trim() || selectedPanelId) {
      setSearchHits([]);
      return;
    }

    const timeout = window.setTimeout(async () => {
      const result = await searchUnitCatalog(unitId, { q: panelSearch.trim(), limit: 20 });
      if (!result.success) return;
      setSearchHits(result.payload.data.items.map((item) => ({
        itemId: item.itemId,
        panelId: item.panelId,
        panelName: item.panelName,
        componentName: item.componentName,
        code: item.code,
        partNumber: item.partNumber,
        itemName: item.itemName,
      })));
    }, 300);

    return () => window.clearTimeout(timeout);
  }, [panelSearch, selectedPanelId, unitId]);

  async function loadOverview() {
    setLoading(true);
    const result = await fetchUnitCatalog(unitId);
    if (!result.success) {
      sweetAlert.notifyError("Catalog belum dapat dimuat", result.message);
      setLoading(false);
      return;
    }
    setOverview(result.payload.data.overview);
    setLoading(false);
  }

  async function openPanel(panelId: number) {
    if (dirty) {
      const confirmed = await sweetAlert.confirm({
        title: "Perubahan belum disimpan",
        description: "Perubahan di panel ini akan dibuang bila pindah sekarang.",
        confirmLabel: "Pindah panel",
        cancelLabel: "Tetap di sini",
      });
      if (!confirmed) return;
    }

    setLoadingPanel(true);
    const result = await fetchUnitCatalogPanelWorkspace(unitId, panelId);
    setLoadingPanel(false);
    if (!result.success) {
      sweetAlert.notifyError("Panel belum dapat dibuka", result.message);
      return;
    }

    const nextWorkspace = result.payload.data.workspace;
    const nextDraft = workspaceDraftFromWorkspace(nextWorkspace);
    setWorkspace(nextWorkspace);
    setBaseline(nextDraft);
    setDraft(nextDraft);
    setSelectedPanelId(panelId);
    setReferenceOpen(false);
    setSelectedRowIds([]);
    setSelectedMediaIndex(0);
    setEditMode(false);
    setGridSearch("");
    setImageUrlInput("");
    setDeletedItemIds([]);
    setDeletedPanelImageIds([]);
    setDrawerRowId(null);
    setMarkerRowId(null);
  }

  function closePanel() {
    setWorkspace(null);
    setSelectedPanelId(null);
    setBaseline(null);
    setDraft(createCatalogWorkspaceDraft());
    setSelectedRowIds([]);
    setSelectedMediaIndex(0);
    setEditMode(false);
    setGridSearch("");
    setImageUrlInput("");
    setDeletedItemIds([]);
    setDeletedPanelImageIds([]);
    setDrawerRowId(null);
    setMarkerRowId(null);
  }

  async function handleSave() {
    if (!workspace || !selectedPanelId) return;

    setSaving(true);
    let items;
    let panelImages;
    try {
      items = serializeCatalogDraftRows(draft.rows);
      panelImages = await resolveCatalogPanelImagesForSave(draft.panelImages, uploadImageFile);
    } catch (error) {
      sweetAlert.notifyError(
        error instanceof Error && error.message.startsWith("QTY_INVALID:") ? "Qty belum valid" : "Gambar belum tersimpan",
        error instanceof Error ? error.message.replace("QTY_INVALID:", "Isi qty tidak valid: ") : "Periksa kembali data.",
      );
      setSaving(false);
      return;
    }

    const result = await saveUnitCatalogPanelWorkspace(unitId, selectedPanelId, {
      items,
      deletedItemIds,
      panelImages,
      deletedPanelImageIds,
    });
    setSaving(false);

    if (!result.success) {
      sweetAlert.notifyError("Catalog belum tersimpan", result.message);
      return;
    }

    const nextWorkspace = result.payload.data.workspace;
    const nextDraft = workspaceDraftFromWorkspace(nextWorkspace);
    setWorkspace(nextWorkspace);
    setBaseline(nextDraft);
    setDraft(nextDraft);
    setEditMode(false);
    setSelectedRowIds([]);
    setSelectedMediaIndex(0);
    setDeletedItemIds([]);
    setDeletedPanelImageIds([]);
    sweetAlert.notifySuccess("Catalog tersimpan", "Perubahan panel ini sudah masuk ke database.");
    void loadOverview();
  }

  function handleCancelEdit() {
    if (!baseline) return;
    setDraft(baseline);
    setEditMode(false);
    setSelectedRowIds([]);
    setSelectedMediaIndex(0);
    setDeletedItemIds([]);
    setDeletedPanelImageIds([]);
  }

  async function uploadImageFile(file: File) {
    const form = new FormData();
    form.set("unitId", unitId);
    form.set("file", file);
    const response = await fetch(`${getApiBaseUrl()}/api/units/${encodeURIComponent(unitId)}/catalog/panel-images/upload`, {
      method: "POST",
      body: form,
      credentials: "include",
      cache: "no-store",
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.success || !payload?.data?.publicUrl) {
      throw new Error(typeof payload?.message === "string" ? payload.message : "Gambar belum berhasil diupload.");
    }
    return String(payload.data.publicUrl);
  }

  function stageImages(files: File[]) {
    const validFiles = files.filter((file) => isValidCatalogImageFile(file));
    if (validFiles.length !== files.length) {
      sweetAlert.notifyError("Gambar tidak valid", `Gunakan jpg, jpeg, png, atau webp maksimal ${formatBytes(catalogImageMaxBytes)}.`);
    }
    if (validFiles.length === 0) return;
    let nextIndex = 0;
    setDraft((current) => {
      nextIndex = current.panelImages.length;
      return {
        ...current,
        panelImages: stageCatalogImageFiles(current.panelImages, validFiles, (file) => URL.createObjectURL(file)),
      };
    });
    setSelectedMediaIndex(nextIndex);
    sweetAlert.notifySuccess("Gambar siap disimpan", `${validFiles.length} gambar masuk draft.`);
  }

  function addImageFromUrl() {
    const value = imageUrlInput.trim();
    if (!value) return;
    let nextIndex = 0;
    setDraft((current) => {
      nextIndex = current.panelImages.length;
      return {
        ...current,
        panelImages: [
          ...current.panelImages,
          {
            id: null,
            fileUrl: value,
            caption: "",
            sortOrder: current.panelImages.length,
          },
        ],
      };
    });
    setSelectedMediaIndex(nextIndex);
    setImageUrlInput("");
    sweetAlert.notifySuccess("Link gambar dimasukkan");
  }

  async function removeCurrentImage() {
    if (!currentMedia) return;
    const confirmed = await sweetAlert.confirm({
      title: "Hapus gambar referensi",
      description: "Gambar ini akan dihapus saat catalog disimpan.",
      confirmLabel: "Hapus",
      cancelLabel: "Batal",
    });
    if (!confirmed) return;

    setDraft((current) => {
      const result = removeCatalogDraftImage(current.panelImages, selectedMediaIndex);
      if (result.deletedId) {
        setDeletedPanelImageIds((existing) => (
          existing.includes(result.deletedId as number) ? existing : [...existing, result.deletedId as number]
        ));
      }
      return { ...current, panelImages: result.images };
    });
    if (currentMedia.file && currentMedia.fileUrl.startsWith("blob:")) {
      URL.revokeObjectURL(currentMedia.fileUrl);
    }
    setSelectedMediaIndex((current) => Math.max(0, current - 1));
  }

  function handleDeleteSelectedRows() {
    setDraft((current) => {
      const promotedRows = current.rows.filter((row) => selectedRowIds.includes(row.rowId) && row.promotedPanelId);
      if (promotedRows.length > 0) {
        sweetAlert.notifyError("Item terkunci", "Item yang sudah jadi Master Panel tidak bisa dihapus.");
      }
      const deletedIds = current.rows
        .filter((row) => selectedRowIds.includes(row.rowId) && !row.promotedPanelId && row.persistedId != null)
        .map((row) => row.persistedId as number);
      if (deletedIds.length > 0) {
        setDeletedItemIds((existing) => [...new Set([...existing, ...deletedIds])]);
      }
      const selectedMutableIds = new Set(
        current.rows
          .filter((row) => selectedRowIds.includes(row.rowId) && !row.promotedPanelId)
          .map((row) => row.rowId),
      );
      return {
        ...current,
        rows: current.rows.filter((row) => !selectedMutableIds.has(row.rowId)).length > 0
          ? current.rows.filter((row) => !selectedMutableIds.has(row.rowId))
          : appendEmptyCatalogDraftRow([]),
      };
    });
    setSelectedRowIds([]);
  }

  function itemLabel(row: CatalogWorkspaceDraft["rows"][number] | null) {
    if (!row) return "-";
    return row.aliasName || row.itemName || row.partNumber || row.code || "Item belum bernama";
  }

  function openItemDrawer(row: CatalogWorkspaceDraft["rows"][number]) {
    setDrawerRowId(row.rowId);
    setSurveyForm({
      actualName: row.aliasName,
      availabilityStatus: row.availabilityStatus ?? "AVAILABLE",
      conditionStatus: row.conditionStatus === "UNKNOWN" || row.conditionStatus == null ? "RESTORE" : row.conditionStatus,
      isRestoration: row.isRestoration,
      notes: "",
    });
  }

  function closeItemDetail() {
    setDrawerRowId(null);
    setMarkerRowId(null);
  }

  function openSurvey(row: CatalogWorkspaceDraft["rows"][number]) {
    if (row.promotedPanelId) {
      openItemDrawer(row);
      return;
    }
    if (!row.persistedId) {
      sweetAlert.notifyError("Simpan item dulu", "Item baru harus disimpan sebelum survey.");
      return;
    }
    if (dirty) {
      sweetAlert.notifyError("Simpan perubahan dulu", "Selesaikan perubahan catalog sebelum survey item.");
      return;
    }
    openItemDrawer(row);
  }

  function startMarkPosition(row: CatalogWorkspaceDraft["rows"][number]) {
    if (!currentMedia) {
      sweetAlert.notifyError("Gambar panel belum ada", "Tambahkan gambar referensi panel sebelum menandai lokasi item.");
      return;
    }
    setReferenceOpen(true);
    if (row.promotedPanelId) {
      setMarkerRowId(row.rowId);
      setDrawerRowId(null);
      if (!parseCatalogPositionMarker(row.position)) {
        sweetAlert.notifyError("Lokasi belum ditandai", "Item ini belum memiliki marker lokasi.");
      }
      return;
    }
    if (!editMode) setEditMode(true);
    setMarkerRowId(row.rowId);
    setDrawerRowId(null);
    sweetAlert.notifySuccess("Mode tandai", "Klik posisi item pada gambar panel, lalu Simpan perubahan.");
  }

  function printPanelCatalog() {
    document.body.classList.add("catalog-panel-printing");
    window.addEventListener("afterprint", () => {
      document.body.classList.remove("catalog-panel-printing");
    }, { once: true });
    window.setTimeout(() => window.print(), 50);
  }

  async function saveSurvey() {
    if (!drawerRow?.persistedId) return;
    if (drawerRow.promotedPanelId) {
      sweetAlert.notifyError("Item terkunci", "Item ini sudah jadi Master Panel.");
      return;
    }
    if (dirty) {
      sweetAlert.notifyError("Simpan perubahan dulu", "Selesaikan perubahan catalog sebelum survey item.");
      return;
    }
    setSurveySaving(true);
    const payload = {
      actualName: surveyForm.actualName.trim() || null,
      availabilityStatus: surveyForm.availabilityStatus,
      conditionStatus: surveyForm.conditionStatus,
      isRestoration: surveyForm.isRestoration,
      actionType: "NO_ACTION" as const,
      location: "UNIT",
      notes: surveyForm.notes.trim() || null,
      mapping: null,
      qtyOpname: null,
    };
    const result = surveyForm.isRestoration
      ? await confirmUnitCatalogSurvey(unitId, drawerRow.persistedId, payload)
      : await saveUnitCatalogSurvey(unitId, drawerRow.persistedId, payload);
    setSurveySaving(false);
    if (!result.success) {
      sweetAlert.notifyError("Pendataan belum tersimpan", result.message);
      return;
    }
    if (selectedPanelId) {
      const refreshed = await fetchUnitCatalogPanelWorkspace(unitId, selectedPanelId);
      if (refreshed.success) {
        const nextWorkspace = refreshed.payload.data.workspace;
        const nextDraft = workspaceDraftFromWorkspace(nextWorkspace);
        setWorkspace(nextWorkspace);
        setBaseline(nextDraft);
        setDraft(nextDraft);
      }
    }
    setDrawerRowId(null);
    setMarkerRowId(null);
    sweetAlert.notifySuccess("Pendataan tersimpan", surveyForm.isRestoration ? "Item sudah masuk Master Panel." : "Pendataan item tersimpan.");
    void loadOverview();
  }

  const currentMedia = draft.panelImages[selectedMediaIndex] ?? null;
  const currentMediaFileUrl = currentMedia?.fileUrl;
  const currentMediaSrc = currentMediaFileUrl ? getProxiedImageUrl(currentMediaFileUrl) : undefined;

  useEffect(() => {
    setImageZoom(1);
    if (!currentMediaFileUrl) setImageZoomOpen(false);
  }, [currentMediaFileUrl]);

  useEffect(() => {
    if (!imageZoomOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setImageZoomOpen(false);
      if (event.key === "+" || event.key === "=") setImageZoom((value) => clampCatalogImageZoom(value + 0.25));
      if (event.key === "-") setImageZoom((value) => clampCatalogImageZoom(value - 0.25));
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [imageZoomOpen]);

  const modeTabs = <div role="group" aria-label="Mode Catalog dan Pendataan" className="flex gap-1 border-b border-border">
    {([['catalog', 'Catalog'], ['survey', 'Pendataan']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={mode === value} disabled={editMode || managePanelMode || saving || surveySaving || markerRowId !== null} onClick={() => setMode(value)} className={`min-h-11 border-b-2 px-4 text-sm disabled:opacity-50 ${mode === value ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:bg-muted"}`}>{label}</button>)}
  </div>;
  if (mode === "survey") return <div className="min-w-0 space-y-4">{modeTabs}<UnitCatalogSurveys unitId={unitId} /></div>;

  return (
    <>
    {selectedPanelId && workspace ? (
      <CatalogPanelPrintView
        unitName={unitName}
        componentLabel={selectedComponentLabel}
        panelTitle={selectedPanelTitle}
        imageSrc={currentMediaSrc}
        rows={draft.rows}
      />
    ) : null}
    <div className={`${styles.page} space-y-5 print:hidden`}>
      {modeTabs}
      {sweetAlert.alertElement}

      {imageZoomOpen && currentMediaSrc ? (
        <div className="fixed inset-0 z-50 bg-black/90 p-4 text-white" role="dialog" aria-modal="true">
          <div className="flex h-full flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <p className="truncate text-sm font-medium">{selectedPanelTitle || "Gambar Panel"}</p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImageZoom((value) => clampCatalogImageZoom(value - 0.25))}
                  className="border border-white/30 px-3 py-2 text-xs hover:bg-white/10"
                  aria-label="Perkecil gambar"
                >
                  <ZoomOut className="h-4 w-4" />
                </button>
                <span className="w-14 text-center text-xs">{Math.round(imageZoom * 100)}%</span>
                <button
                  type="button"
                  onClick={() => setImageZoom((value) => clampCatalogImageZoom(value + 0.25))}
                  className="border border-white/30 px-3 py-2 text-xs hover:bg-white/10"
                  aria-label="Perbesar gambar"
                >
                  <ZoomIn className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setImageZoom(1)}
                  className="border border-white/30 px-3 py-2 text-xs hover:bg-white/10"
                  aria-label="Reset zoom"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setImageZoomOpen(false)}
                  className="border border-white/30 px-3 py-2 text-xs hover:bg-white/10"
                  aria-label="Tutup zoom"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-auto border border-white/20 bg-black">
              <div className="flex min-h-full min-w-full items-start justify-center p-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={currentMediaSrc}
                  alt={workspace?.panel.panelName ?? "Gambar Panel"}
                  className="h-auto max-w-none"
                  style={{ width: `${imageZoom * 100}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className={styles.pageHeader}>
      <PageHeader
        title={managePanelMode ? "Kelola Master Panel Catalog" : editMode ? "Edit Catalog" : selectedPanelId && workspace ? selectedPanelTitle : "Catalog Unit"}
        actions={selectedPanelId ? (
          editMode ? (
            <>
              <ActionButton disabled={saving} onClick={handleCancelEdit}>
                <X className="h-3.5 w-3.5" />
                Batal
              </ActionButton>
              <ActionButton variant="primary" className={styles.primaryAction} onClick={() => { void handleSave(); }} disabled={saving}>
                <Save className="h-3.5 w-3.5" />
                {saving ? "Menyimpan" : "Simpan perubahan"}
              </ActionButton>
            </>
          ) : (
            <>
              <ActionButton onClick={printPanelCatalog}>
                <Printer className="h-3.5 w-3.5" />
                Cetak/PDF
              </ActionButton>
              <ActionButton onClick={closePanel}>Kembali</ActionButton>
              {canManageCatalog ? (
                <ActionButton variant="primary" className={styles.primaryAction} onClick={() => setEditMode(true)}>
                  <Pencil className="h-3.5 w-3.5" />
                  Edit Catalog
                </ActionButton>
              ) : null}
            </>
          )
        ) : managePanelMode || !(canCreateCatalog || canManageCatalog) ? undefined : (
          <>
            {canCreateCatalog ? <Link className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-4 text-sm ${styles.primaryAction}`} href={`/units/${encodeURIComponent(unitId)}/catalog/new`}>
                <ImagePlus className="h-3.5 w-3.5" />
                Tambah Catalog
            </Link> : null}
            {canManageCatalog ? <ActionButton onClick={() => setManagePanelMode(true)}>
              <Settings2 className="h-3.5 w-3.5" />
              Kelola Panel
            </ActionButton> : null}
          </>
        )}
      />
      <p className="mt-2 text-sm text-muted-foreground">{unitName}</p>
      </div>

      {editMode && workspace ? <SectionCard label="1 · Panel tujuan" className={styles.section}>
        <dl className="grid gap-3 sm:grid-cols-[minmax(12rem,0.7fr)_minmax(0,1fr)]">
          <div><dt className="mb-1.5 text-sm text-muted-foreground">Komponen</dt><dd className="min-h-11 rounded-lg border border-border bg-background px-3 py-3">{workspace.panel.componentName}</dd></div>
          <div><dt className="mb-1.5 text-sm text-muted-foreground">Nama panel</dt><dd className="min-h-11 break-words rounded-lg border border-border bg-background px-3 py-3">{selectedPanelTitle}</dd></div>
        </dl>
      </SectionCard> : null}

      {!selectedPanelId && !managePanelMode ? <p className="text-sm text-muted-foreground">Catalog berisi referensi dari Divisi MIS. Untuk pendataan part tanpa referensi, tambahkan langsung melalui Part unit.</p> : null}
      {selectedPanelId && workspace && !managePanelMode && !editMode && draft.panelImages.length > 0 ? <ActionButton sentenceCase aria-expanded={referenceOpen} aria-controls="catalog-reference-panel" onClick={() => { setReferenceOpen(open => !open); setMarkerRowId(null); }}>{referenceOpen ? "Tutup referensi" : "Lihat referensi"} ({draft.panelImages.length} gambar)</ActionButton> : null}

      {managePanelMode ? (
        <CatalogPanelManager
          unitId={unitId}
          components={overview?.components ?? []}
          onClose={() => setManagePanelMode(false)}
          onSaved={() => { void loadOverview(); }}
        />
      ) : selectedPanelId && workspace ? (
        <div className={styles.formColumns}>
          <SectionCard
            label={editMode ? "2 · Daftar item" : "Daftar item"}
            count={countCatalogItems(draft.rows)}
            className={`${styles.section} ${!referenceOpen && !editMode ? "col-span-full" : ""}`}
          >
            <fieldset disabled={saving} className="min-w-0 border-0 p-0">
              <div className={styles.grid} style={{ height: editMode ? "clamp(22rem, 58dvh, 38rem)" : `clamp(12rem, ${draft.rows.length * 64 + 110}px, 65dvh)` }}>
                <UnitCatalogEditor
                  rows={draft.rows}
                  editMode={editMode}
                  searchValue={gridSearch}
                  selectedRowIds={selectedRowIds}
                  onSearchChange={setGridSearch}
                  onRowsChange={(rows) => setDraft((current) => ({ ...current, rows }))}
                  onSelectedRowIdsChange={setSelectedRowIds}
                  onAddRow={() => setDraft((current) => ({ ...current, rows: appendEmptyCatalogDraftRow(current.rows) }))}
                  onDeleteSelected={handleDeleteSelectedRows}
                  onOpenDetail={openItemDrawer}
                  onMarkPosition={startMarkPosition}
                  onSurvey={openSurvey}
                />
              </div>
            </fieldset>
          </SectionCard>
          {referenceOpen || editMode ? <div id="catalog-reference-panel" className="order-2 min-w-0"><SectionCard className={styles.section} label={editMode ? "3 · Gambar referensi" : "Gambar referensi"} count={draft.panelImages.length}>
            {currentMedia ? (
              <div className="space-y-3">
                <div
                  className={`relative h-[clamp(14rem,35vh,24rem)] overflow-hidden border border-border bg-muted ${canWriteMarker ? "cursor-crosshair" : ""}`}
                  onMouseMove={(event) => {
                    if (markerRowId) return;
                    const position = getCatalogImageHoverPosition(
                      event.clientX,
                      event.clientY,
                      event.currentTarget.getBoundingClientRect(),
                    );
                    setImageHoverPosition(position);
                  }}
                  onMouseLeave={() => setImageHoverPosition(null)}
                  onClick={(event) => {
                    if (!markerRowId) return;
                    if (!canWriteMarker) return;
                    const position = getCatalogImageHoverPosition(
                      event.clientX,
                      event.clientY,
                      event.currentTarget.getBoundingClientRect(),
                    );
                    setDraft((current) => ({
                      ...current,
                      rows: current.rows.map((row) => (
                        row.rowId === markerRowId
                          ? { ...row, position: catalogPositionFromPoint(position.x, position.y) }
                          : row
                      )),
                    }));
                    sweetAlert.notifySuccess("Lokasi item ditandai", "Klik Simpan perubahan untuk menyimpan lokasi.");
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={currentMediaSrc}
                    alt={selectedPanelTitle}
                    draggable={false}
                    className="h-full w-full object-contain transition-transform duration-150"
                    style={{
                      transform: imageHoverPosition && !markerRowId ? "scale(1.35)" : "scale(1)",
                      transformOrigin: imageHoverPosition
                        ? `${imageHoverPosition.x}% ${imageHoverPosition.y}%`
                        : "50% 50%",
                    }}
                  />
                  {!markerRowId ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setImageZoom(1);
                        setImageZoomOpen(true);
                      }}
                      className="absolute right-2 top-2 flex min-h-11 items-center gap-1 border border-border bg-background/90 px-3 text-sm font-medium text-foreground shadow-sm hover:border-primary"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                      Zoom
                    </button>
                  ) : null}
                  {markerPosition ? (
                    <div
                      className="pointer-events-none absolute -translate-x-1/2 -translate-y-full text-primary drop-shadow"
                      style={{ left: `${markerPosition.x}%`, top: `${markerPosition.y}%` }}
                      title="Lokasi item"
                    >
                      <MapPin className="h-7 w-7 fill-primary/20" />
                    </div>
                  ) : null}
                  {markerRowId ? (
                    <div className="absolute left-3 top-3 border border-primary/35 bg-background/90 px-3 py-2 text-xs font-medium text-foreground shadow-sm">
                      {canWriteMarker ? "Tandai: " : "Lokasi item: "}{itemLabel(markerRow)}
                    </div>
                  ) : null}
                </div>
                <CompactInput
                  value={currentMedia.caption}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    panelImages: current.panelImages.map((media, index) => (
                      index === selectedMediaIndex ? { ...media, caption: event.target.value } : media
                    )),
                  }))}
                  disabled={!editMode}
                  placeholder="Keterangan gambar"
                />
              </div>
            ) : (
              !editMode ? <div className="flex min-h-40 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
                Belum ada gambar referensi.
              </div> : null
            )}

            {draft.panelImages.length > 0 ? (
              <div className="grid grid-cols-3 gap-2">
                {draft.panelImages.map((media, index) => (
                  <MediaThumb
                    key={`${media.id ?? "new"}-${index}`}
                    src={media.fileUrl}
                    alt={`${selectedPanelTitle} ${index + 1}`}
                    active={selectedMediaIndex === index}
                    onClick={() => setSelectedMediaIndex(index)}
                  />
                ))}
              </div>
            ) : null}

            {editMode && !markerRowId ? (
              <div className="space-y-2 border-t border-border pt-3">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); fileInputRef.current?.click(); }
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setIsDraggingImage(true);
                  }}
                  onDragLeave={() => setIsDraggingImage(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setIsDraggingImage(false);
                    stageImages(Array.from(event.dataTransfer.files));
                  }}
                  className={`flex cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-4 py-6 text-center transition ${currentMedia ? "min-h-32" : "min-h-64"} ${
                    isDraggingImage ? "border-primary bg-primary/5" : "border-border bg-muted/20"
                  }`}
                >
                  <ImagePlus className="h-5 w-5 text-muted-foreground" />
                  <p className="text-sm font-semibold text-foreground">Tarik atau tempel gambar di sini</p>
                  <p className="text-sm text-muted-foreground">JPG, PNG, WEBP maksimal {formatBytes(catalogImageMaxBytes)}</p>
                  <span className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm">Pilih file</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      stageImages(Array.from(event.target.files ?? []));
                      event.currentTarget.value = "";
                    }}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <CompactInput
                    className="min-w-0 flex-1 basis-40"
                    aria-label="URL gambar referensi"
                    value={imageUrlInput}
                    onChange={(event) => setImageUrlInput(event.target.value)}
                    placeholder="Tempel URL gambar"
                  />
                  <ActionButton onClick={addImageFromUrl}>
                    <ImagePlus className="h-3.5 w-3.5" />
                    + URL
                  </ActionButton>
                  <ActionButton onClick={() => { void removeCurrentImage(); }} disabled={!currentMedia}>
                    <Trash2 className="h-3.5 w-3.5" />
                    Hapus
                  </ActionButton>
                </div>
              </div>
            ) : null}
          </SectionCard></div> : null}

        </div>
      ) : (
        <SectionCard label="Panel Catalog" count={overview?.panels.length ?? 0} className={styles.section}>
          <div className="flex flex-wrap gap-2">
            <select
              value={componentFilter}
              onChange={(event) => setComponentFilter(event.target.value)}
              aria-label="Komponen catalog"
              className="min-h-11 w-full min-w-0 border border-border bg-card px-3 text-sm sm:w-auto sm:min-w-48"
            >
              <option value="">Semua komponen</option>
              {overview?.components.map((component) => (
                <option key={component.id} value={component.id}>
                  {component.componentName}
                </option>
              ))}
            </select>
            <div className="min-w-0 flex-1 basis-56">
              <CompactInput
                value={panelSearch}
                onChange={(event) => setPanelSearch(event.target.value)}
                placeholder="Cari panel atau item"
              />
            </div>
          </div>

          {loading ? (
            <p className="text-sm text-muted-foreground">Memuat daftar panel...</p>
          ) : searchHits.length > 0 ? (
            <div className="space-y-2">
              {searchHits.map((item) => (
                <button
                  key={`${item.itemId}-${item.panelId}`}
                  type="button"
                  onClick={() => { void openPanel(item.panelId); }}
                  className="flex w-full items-center justify-between border border-border px-3 py-2 text-left hover:border-primary/40 hover:bg-primary/5"
                >
                  <div className="min-w-0">
                    <p className="whitespace-normal break-words font-medium text-foreground">{item.itemName ?? item.partNumber ?? item.code ?? item.panelName}</p>
                    <p className="text-xs text-muted-foreground">{item.componentName} · {item.panelName}</p>
                  </div>
                  <Search className="h-4 w-4 text-muted-foreground" />
                </button>
              ))}
            </div>
          ) : (overview?.panels.length ?? 0) === 0 ? (
            <div className="flex items-center gap-2 border border-dashed border-border px-3 py-6 text-sm text-muted-foreground">
              <AlertCircle className="h-4 w-4" />
              Belum ada panel catalog.
            </div>
          ) : filteredGroups.length > 0 ? (
            <div className="space-y-2">
              {filteredGroups.map((group) => (
                <details key={group.component.id} open={Boolean(componentFilter || panelSearch.trim())} className="border border-border">
                  <summary className="min-h-11 cursor-pointer bg-muted/40 px-3 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-primary">
                    {group.component.componentName} · {group.panels.length} bagian
                  </summary>
                  <div className="divide-y divide-border">
                    {group.panels.map((panel) => (
                      <button
                        key={panel.id}
                        type="button"
                        onClick={() => { void openPanel(panel.id); }}
                        className="flex w-full items-center justify-between px-3 py-3 text-left hover:bg-primary/5"
                      >
                        <div className="min-w-0">
                          <p className="whitespace-normal break-words font-medium text-foreground">{panel.panelName}</p>
                          <p className="text-xs text-muted-foreground">
                            {formatItemCount(panel.itemCount)} item · {formatItemCount(panel.restorationCount)} sudah didata
                          </p>
                        </div>
                        <div className="text-right text-xs text-muted-foreground">
                          {panel.itemCount > 0 ? "Sudah ada" : "Belum diisi"}
                        </div>
                      </button>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2 border border-dashed border-border px-3 py-6 text-sm text-muted-foreground">
              <AlertCircle className="h-4 w-4" />
              Tidak ada panel yang cocok dengan filter.
            </div>
          )}
        </SectionCard>
      )}

      {selectedPanelId && loadingPanel ? (
        <div className="border border-border px-3 py-4 text-sm text-muted-foreground">Memuat workspace panel...</div>
      ) : null}

      {drawerRow ? (
        <PartDialog title="Detail item Catalog" placement="right" pending={surveySaving} returnFocusId="catalog-item-search" onClose={closeItemDetail}
          footer={<div className={`${styles.drawer} flex flex-wrap gap-2`}>
            <ActionButton className="flex-1 justify-center" disabled={surveySaving} onClick={() => startMarkPosition(drawerRow)}>
              <MapPin className="h-4 w-4" aria-hidden="true" />
              {drawerRow.promotedPanelId ? "Lihat lokasi" : "Tandai lokasi"}
            </ActionButton>
            {drawerRow.promotedPanelId ? (
              <ActionButton className={`${styles.primaryAction} flex-1 justify-center`} onClick={() => router.push(`/units/${encodeURIComponent(unitId)}/panels/panel-${drawerRow.promotedPanelId}`)}>
                Detail part
              </ActionButton>
            ) : (
              <ActionButton className={`${styles.primaryAction} flex-1 justify-center`} onClick={() => { void saveSurvey(); }} disabled={!drawerRow.persistedId || surveySaving}>
                {surveySaving ? "Menyimpan" : "Simpan pendataan"}
              </ActionButton>
            )}
          </div>}
        >
          <div className={`${styles.drawer} space-y-6`}>
            <div className="space-y-3">
              <h3 className="break-words text-xl font-semibold leading-snug">{itemLabel(drawerRow)}</h3>
              <span className={`${styles.status} ${drawerRow.promotedPanelId ? styles.statusRestore : ""}`}>{surveyStatusText(drawerRow)}</span>
            </div>
            {drawerRow.promotedPanelId ? <p className="rounded-lg bg-background p-4 text-sm leading-relaxed">Hasil pendataan, foto, dan pekerjaan dilanjutkan dari detail part.</p> : null}
            <section aria-label="Informasi item" className="space-y-4">
              <h3 className="text-base font-semibold">Informasi item</h3>
              <dl className={styles.itemInformation}>
                {drawerRow.aliasName && drawerRow.aliasName !== drawerRow.itemName ? <div><dt>Nama referensi</dt><dd>{drawerRow.itemName || "Belum diisi"}</dd></div> : null}
                <div><dt>Nomor part</dt><dd>{drawerRow.partNumber || "Belum diisi"}</dd></div>
                <div><dt>Kode</dt><dd>{drawerRow.code || "Belum diisi"}</dd></div>
                <div><dt>Jumlah</dt><dd>{drawerRow.qtyNormal || "Belum diisi"}</dd></div>
                {drawerRow.promotedPanelId ? <>
                  <div><dt>Ketersediaan</dt><dd>{drawerRow.availabilityStatus ? availabilityText(drawerRow.availabilityStatus) : "Belum diisi"}</dd></div>
                  <div><dt>Kondisi</dt><dd>{drawerRow.conditionStatus ? conditionText(drawerRow.conditionStatus) : "Belum diisi"}</dd></div>
                </> : null}
              </dl>
            </section>

            {!drawerRow.promotedPanelId ? (
            <fieldset disabled={surveySaving} className="min-w-0 space-y-3 border-0 p-0">
              <FieldLabel>Pendataan</FieldLabel>
              <div className="space-y-3">
                <CompactInput
                  value={surveyForm.actualName}
                  onChange={(event) => setSurveyForm((current) => ({ ...current, actualName: event.target.value }))}
                  aria-label="Nama pendataan"
                  placeholder="Nama sesuai hasil pendataan"
                />
                <div>
                  <p className="mb-1.5 text-sm text-muted-foreground">Ketersediaan</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      ["AVAILABLE", "Ada"],
                      ["NOT_AVAILABLE", "Tidak Ada"],
                      ["INSTALLED", "Terpasang"],
                      ["REMOVED", "Dilepas"],
                      ["STORED", "Tersimpan"],
                    ].map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setSurveyForm((current) => ({ ...current, availabilityStatus: value as SurveyForm["availabilityStatus"] }))}
                        aria-pressed={surveyForm.availabilityStatus === value}
                        disabled={surveySaving}
                        className={`min-h-11 border px-2 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary ${surveyForm.availabilityStatus === value ? "border-primary bg-primary/10 text-app-accent-ink" : "border-border text-muted-foreground hover:bg-muted"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="mb-1.5 text-sm text-muted-foreground">Kondisi</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      ["GOOD", "Layak"],
                      ["RESTORE", "Restorasi"],
                      ["NOT_USABLE", "Tidak Layak"],
                    ].map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setSurveyForm((current) => ({ ...current, conditionStatus: value as SurveyForm["conditionStatus"] }))}
                        aria-pressed={surveyForm.conditionStatus === value}
                        disabled={surveySaving}
                        className={`min-h-11 border px-2 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary ${surveyForm.conditionStatus === value ? "border-primary bg-primary/10 text-app-accent-ink" : "border-border text-muted-foreground hover:bg-muted"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="flex items-center gap-2 border border-border px-3 py-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={surveyForm.isRestoration}
                    onChange={(event) => setSurveyForm((current) => ({ ...current, isRestoration: event.target.checked }))}
                  />
                  Masuk Progress Restorasi
                </label>
                <CompactTextarea
                  aria-label="Catatan pendataan"
                  value={surveyForm.notes}
                  onChange={(event) => setSurveyForm((current) => ({ ...current, notes: event.target.value }))}
                  placeholder="Catatan pendataan"
                  rows={3}
                />
              </div>
            </fieldset>
            ) : null}
          </div>
        </PartDialog>
      ) : null}

      {selectedPanelId && workspace ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-1 py-2 text-sm">
          <div className="flex items-center gap-2 text-muted-foreground">
            <ArrowUpDown className="h-4 w-4" />
            {dirty ? "Ada perubahan yang belum disimpan." : "Data panel sudah sinkron dengan server."}
          </div>
          <div className="font-mono text-xs text-muted-foreground">
            {formatItemCount(countCatalogItems(draft.rows))} item · {selectedRowIds.length} dipilih
          </div>
        </div>
      ) : null}
    </div>
    </>
  );
}

function printCheck(active: boolean) {
  return <span className={active ? "catalog-print-checkbox is-checked" : "catalog-print-checkbox"} />;
}

function CatalogPanelPrintView({
  unitName,
  componentLabel,
  panelTitle,
  imageSrc,
  rows,
}: {
  unitName: string;
  componentLabel: string;
  panelTitle: string;
  imageSrc?: string;
  rows: CatalogWorkspaceDraft["rows"];
}) {
  const printableRows = rows.filter((row) => (
    row.aliasName.trim() ||
    row.itemName.trim() ||
    row.partNumber.trim() ||
    row.code.trim() ||
    row.qtyNormal.trim()
  ));

  return (
    <div className="catalog-print-root hidden bg-white text-black">
      <section className="catalog-print-page catalog-print-image-page">
        <h1 className="catalog-print-title">{unitName}</h1>
        <div className="catalog-print-subtitle">{componentLabel} · {panelTitle}</div>
        <div className="catalog-print-image-frame">
          {imageSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={imageSrc} alt={panelTitle} />
          ) : (
            <div className="catalog-print-empty-image">Belum ada gambar referensi</div>
          )}
        </div>
      </section>

      <section className="catalog-print-page">
        <h1 className="catalog-print-title">{unitName}</h1>
        <div className="catalog-print-subtitle">{componentLabel} · {panelTitle}</div>
        <table className="catalog-print-table">
          <colgroup>
            <col className="w-[3%]" />
            <col className="w-[13%]" />
            <col className="w-[27%]" />
            <col className="w-[5%]" />
            <col className="w-[5%]" />
            <col className="w-[6%]" />
            <col className="w-[3%]" />
            <col className="w-[3%]" />
            <col className="w-[6%]" />
            <col className="w-[3%]" />
            <col className="w-[4%]" />
            <col className="w-[5%]" />
            <col className="w-[4%]" />
            <col className="w-[13%]" />
          </colgroup>
          <thead>
            <tr>
              <th rowSpan={2}>No.</th>
              <th rowSpan={2}>Parts Number</th>
              <th rowSpan={2}>Name</th>
              <th rowSpan={2}>Code</th>
              <th rowSpan={2}>Qty Normal</th>
              <th rowSpan={2}>Qty Opname</th>
              <th colSpan={3}>Status</th>
              <th colSpan={4}>Kondisi</th>
              <th rowSpan={2}>Keterangan</th>
            </tr>
            <tr>
              <th>Ada</th>
              <th>Tidak</th>
              <th>Tidak Ditemukan</th>
              <th>Layak</th>
              <th>Restore</th>
              <th>Tidak Layak</th>
              <th>Progress</th>
            </tr>
          </thead>
          <tbody>
            {printableRows.map((row, index) => (
              <tr key={row.rowId}>
                <td>{index + 1}</td>
                <td>{row.partNumber}</td>
                <td>{row.aliasName || row.itemName}</td>
                <td>{row.code}</td>
                <td>{row.qtyNormal}</td>
                <td />
                <td>{printCheck(row.availabilityStatus === "AVAILABLE")}</td>
                <td>{printCheck(row.availabilityStatus === "NOT_AVAILABLE")}</td>
                <td>{printCheck(row.availabilityStatus === "UNKNOWN")}</td>
                <td>{printCheck(row.conditionStatus === "GOOD")}</td>
                <td>{printCheck(row.conditionStatus === "RESTORE")}</td>
                <td>{printCheck(row.conditionStatus === "NOT_USABLE")}</td>
                <td>{printCheck(row.isRestoration)}</td>
                <td />
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function countCatalogItems(rows: CatalogWorkspaceDraft["rows"]) {
  return rows.filter(row => row.promotedPanelId || row.aliasName.trim() || row.itemName.trim() || row.partNumber.trim() || row.code.trim() || row.qtyNormal.trim()).length;
}
