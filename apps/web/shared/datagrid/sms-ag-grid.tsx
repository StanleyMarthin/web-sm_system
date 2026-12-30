"use client";

import { AllCommunityModule, ModuleRegistry, type ColDef, type GridApi } from "ag-grid-community";
import { AgGridReact, type AgGridReactProps } from "ag-grid-react";
import type { ReactNode, Ref } from "react";
import { useEffect, useMemo, useRef } from "react";
import { positionSpreadsheetFilterPopup, spreadsheetColumn, spreadsheetColumns, type SpreadsheetFilterValues } from "./spreadsheet-filter";
import { getAgGridClipboardData } from "./ag-grid-clipboard";
import type { SpreadsheetRowsController } from "./complete-grid-rows";

ModuleRegistry.registerModules([AllCommunityModule]);

export function SmsAgGridCore<TRow>({ onGridReady, defaultColDef, columnDefs, getFilterValues, filterRows, popupParent, ...props }: AgGridReactProps<TRow> & { ref?: Ref<AgGridReact<TRow>>; getFilterValues?: SpreadsheetFilterValues; filterRows?: SpreadsheetRowsController }) {
  const spreadsheetDefault = useMemo(() => defaultColDef ? spreadsheetColumn(defaultColDef, undefined, getFilterValues, filterRows) : undefined, [defaultColDef, getFilterValues, filterRows]);
  const spreadsheetDefs = useMemo(() => spreadsheetColumns(columnDefs, defaultColDef?.filter, getFilterValues, filterRows), [columnDefs, defaultColDef, getFilterValues, filterRows]);
  const api = useRef<GridApi<TRow> | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const copy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData || window.getSelection()?.toString()) return;
      const active = document.activeElement;
      if (!root.current?.contains(active) && !(event.target instanceof Node && root.current?.contains(event.target))) return;
      for (const target of [active, event.target]) {
        if (target instanceof Element && target.closest("input, textarea, select, [role='textbox']")) return;
        if (target instanceof HTMLElement && target.isContentEditable) return;
      }
      if (!api.current) return;
      const data = getAgGridClipboardData(api.current);
      if (!data) return;
      event.clipboardData.setData("text/plain", data.text);
      event.clipboardData.setData("text/html", data.html);
      event.preventDefault();
    };
    document.addEventListener("copy", copy);
    return () => document.removeEventListener("copy", copy);
  }, []);
  return <div ref={root} className="contents">
    <AgGridReact<TRow>
      {...props}
      defaultColDef={spreadsheetDefault}
      columnDefs={spreadsheetDefs}
      popupParent={popupParent ?? (typeof document === "undefined" ? undefined : document.body)}
      postProcessPopup={(params) => { positionSpreadsheetFilterPopup(params.ePopup); props.postProcessPopup?.(params); }}
      theme={props.theme ?? "legacy"}
      localeText={{ ariaFilterMenuOpen: "Buka filter", ariaLabelColumnFilter: "Filter kolom", ...props.localeText }}
      enableCellTextSelection={props.enableCellTextSelection ?? true}
      ensureDomOrder={props.ensureDomOrder ?? true}
      onGridReady={(event) => { api.current = event.api; onGridReady?.(event); }}
      onFilterChanged={(event) => { filterRows?.filterChanged(Object.keys(event.api.getFilterModel()).length > 0); props.onFilterChanged?.(event); }}
      onRowClicked={(event) => { if (!window.getSelection()?.toString()) props.onRowClicked?.(event); }}
    />
  </div>;
}

export const smsAgGridDefaultColDef = {
  resizable: true,
  sortable: true,
  filter: true,
  suppressHeaderMenuButton: true,
} satisfies ColDef;

export interface SmsAgGridProps<TRow> extends Omit<AgGridReactProps<TRow>, "defaultColDef" | "rowHeight" | "headerHeight" | "popupParent"> {
  heightClassName?: string;
  className?: string;
  defaultColDef?: ColDef<TRow>;
  rowHeight?: number;
  headerHeight?: number;
  popupParent?: HTMLElement;
  emptyMessage?: string;
  getFilterValues?: SpreadsheetFilterValues;
  filterRows?: SpreadsheetRowsController;
  children?: ReactNode;
}

export function SmsAgGrid<TRow>({
  heightClassName = "h-[24rem]",
  className = "",
  defaultColDef,
  rowHeight = 42,
  headerHeight = 40,
  popupParent,
  emptyMessage = "Belum ada data.",
  children,
  ...props
}: SmsAgGridProps<TRow>) {
  const resolvedDefaultColDef = useMemo<ColDef<TRow>>(
    () => ({
      resizable: true,
      sortable: true,
      filter: true,
      suppressHeaderMenuButton: true,
      ...defaultColDef,
    }),
    [defaultColDef],
  );

  return (
    <div className={["ag-theme-alpine sms-ag-grid w-full", heightClassName, className].filter(Boolean).join(" ")}>
      {children}
      <SmsAgGridCore<TRow>
        {...props}
        defaultColDef={resolvedDefaultColDef}
        rowHeight={rowHeight}
        headerHeight={headerHeight}
        popupParent={popupParent}
        suppressMovableColumns={props.suppressMovableColumns ?? true}
        stopEditingWhenCellsLoseFocus={props.stopEditingWhenCellsLoseFocus ?? true}
        overlayNoRowsTemplate={`<span class="text-muted-foreground">${emptyMessage}</span>`}
      />
    </div>
  );
}

interface SmsGridDraftActionsProps {
  canCreate: boolean;
  hasDrafts: boolean;
  isSaving: boolean;
  onAdd: () => void;
  onSave: () => void;
  onCancel: () => void;
}

export function SmsGridDraftActions({
  canCreate,
  hasDrafts,
  isSaving,
  onAdd,
  onSave,
  onCancel,
}: SmsGridDraftActionsProps) {
  if (!canCreate) return null;

  return (
    <div className="flex items-center gap-2">
      <button type="button" onClick={onAdd} disabled={isSaving} className="inline-flex items-center gap-1.5 border border-border px-2 py-1 text-[12px] font-mono uppercase text-foreground hover:bg-muted disabled:opacity-40">
        + Tambah Row
      </button>
      <button type="button" onClick={onSave} disabled={!hasDrafts || isSaving} className="inline-flex items-center gap-1.5 border border-primary/40 bg-primary/[0.06] px-2 py-1 text-[12px] font-mono uppercase text-app-accent-ink hover:bg-primary/10 disabled:opacity-40">
        {isSaving ? "Menyimpan..." : "Simpan"}
      </button>
      <button type="button" onClick={onCancel} disabled={!hasDrafts || isSaving} className="inline-flex items-center gap-1.5 border border-border px-2 py-1 text-[12px] font-mono uppercase text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40">
        Batal
      </button>
    </div>
  );
}
