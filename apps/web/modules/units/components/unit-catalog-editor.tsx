/*
Tujuan: Grid catalog berbasis AG Grid Community untuk workspace panel.
Caller: UnitCatalogTab.
Dependensi: ag-grid-react/community, helper unit-catalog-sheet.
Main Functions: edit cell, pilih row, paste TSV custom, grid read-only/edit mode.
Side Effects: Tidak ada langsung.
*/

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CellMouseDownEvent, CellMouseOverEvent, ColDef } from "ag-grid-community";
import type { AgGridReact } from "ag-grid-react";
import { SmsAgGridCore } from "@/shared/datagrid/sms-ag-grid";
import {
  ActionButton,
  CompactInput,
} from "@/shared/ui/compact";
import {
  applyCatalogPaste,
  catalogCellsToClipboardTsv,
  catalogGridFields,
  catalogRowsToClipboardTsv,
  updateCatalogDraftCell,
  type CatalogDraftField,
  type CatalogGridField,
  type CatalogDraftRow,
} from "@/modules/units/helpers/unit-catalog-sheet";

interface UnitCatalogEditorProps {
  rows: CatalogDraftRow[];
  editMode: boolean;
  searchValue: string;
  selectedRowIds: string[];
  onSearchChange: (value: string) => void;
  onRowsChange: (rows: CatalogDraftRow[]) => void;
  onSelectedRowIdsChange: (rowIds: string[]) => void;
  onAddRow: () => void;
  onDeleteSelected: () => void;
  onOpenDetail: (row: CatalogDraftRow) => void;
  onMarkPosition: (row: CatalogDraftRow) => void;
  onSurvey: (row: CatalogDraftRow) => void;
}

type GridRef = AgGridReact<CatalogDraftRow>;
type CatalogCellRef = { rowIndex: number; field: CatalogGridField };
type CatalogCellRange = { start: CatalogCellRef; end: CatalogCellRef };

function qtyCellClass(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return "";
  const parsed = Number(value.replace(",", "."));
  return Number.isFinite(parsed) && parsed > 0 ? "" : "catalog-cell-invalid";
}

function surveyStatusLabel(row: CatalogDraftRow) {
  if (row.surveyStatus === "MASTER_PANEL_CREATED") return "Proses restore";
  if (row.surveyStatus === "SUDAH_DIDATA" || row.isRestoration) return "Pendataan Selesai";
  return "Belum Didata";
}

function surveyStatusTone(row: CatalogDraftRow) {
  if (row.surveyStatus === "MASTER_PANEL_CREATED") return "bg-success";
  if (row.surveyStatus === "SUDAH_DIDATA" || row.isRestoration) return "bg-success";
  return "bg-amber-500";
}

function availabilityLabel(value: CatalogDraftRow["availabilityStatus"]) {
  if (value === "INSTALLED") return "Terpasang";
  if (value === "REMOVED") return "Dilepas";
  if (value === "STORED") return "Tersimpan";
  if (value === "AVAILABLE") return "Ada";
  if (value === "NOT_AVAILABLE") return "Tidak Ada";
  if (value === "UNKNOWN") return "Tidak Ditemukan";
  return "-";
}

function conditionLabel(value: CatalogDraftRow["conditionStatus"]) {
  if (value === "GOOD") return "Layak";
  if (value === "RESTORE") return "Restorasi";
  if (value === "NOT_USABLE") return "Tidak Layak";
  return "-";
}

function isRowEditable(editMode: boolean, row?: CatalogDraftRow) {
  return editMode && !row?.promotedPanelId;
}

export function UnitCatalogEditor({
  rows,
  editMode,
  searchValue,
  selectedRowIds,
  onSearchChange,
  onRowsChange,
  onSelectedRowIdsChange,
  onAddRow,
  onDeleteSelected,
  onOpenDetail,
  onMarkPosition,
  onSurvey,
}: UnitCatalogEditorProps) {
  const gridRef = useRef<GridRef>(null);
  const draggingCellRange = useRef(false);
  const [cellRange, setCellRange] = useState<CatalogCellRange | null>(null);

  useEffect(() => {
    if (!editMode) return;
    const lastRow = rows.at(-1);
    if (!lastRow || lastRow.code || lastRow.partNumber || lastRow.itemName || lastRow.qtyNormal || lastRow.isRestoration) {
      onAddRow();
    }
  }, [editMode, onAddRow, rows]);

  useEffect(() => {
    function stopDragging() {
      draggingCellRange.current = false;
    }

    window.addEventListener("mouseup", stopDragging);
    return () => window.removeEventListener("mouseup", stopDragging);
  }, []);

  useEffect(() => {
    gridRef.current?.api?.refreshCells({ force: true });
  }, [cellRange]);

  function isCellInRange(rowIndex: number | null | undefined, field: string | undefined) {
    if (rowIndex == null || !field || !catalogGridFields.includes(field as CatalogGridField) || !cellRange) return false;
    const startColumn = catalogGridFields.indexOf(cellRange.start.field);
    const endColumn = catalogGridFields.indexOf(cellRange.end.field);
    const fieldColumn = catalogGridFields.indexOf(field as CatalogGridField);
    return rowIndex >= Math.min(cellRange.start.rowIndex, cellRange.end.rowIndex) &&
      rowIndex <= Math.max(cellRange.start.rowIndex, cellRange.end.rowIndex) &&
      fieldColumn >= Math.min(startColumn, endColumn) &&
      fieldColumn <= Math.max(startColumn, endColumn);
  }

  function getCellClass(field: CatalogDraftField, value: unknown, rowIndex: number | null | undefined) {
    return [
      field === "qtyNormal" ? qtyCellClass(value) : "",
      isCellInRange(rowIndex, field) ? "catalog-cell-range-selected" : "",
    ].filter(Boolean).join(" ");
  }

  const actions = useRef({ onOpenDetail, onMarkPosition, onSurvey });
  const defaultColDef = useMemo(() => ({ sortable: true, resizable: true, editable: editMode }), [editMode]);
  useEffect(() => { actions.current = { onOpenDetail, onMarkPosition, onSurvey }; }, [onOpenDetail, onMarkPosition, onSurvey]);
  const columnDefs = useMemo<ColDef<CatalogDraftRow>[]>(() => ([
    {
      colId: "rowNumber",
      headerName: "#",
      valueGetter: (params) => (params.node?.rowIndex ?? 0) + 1,
      width: 76,
      minWidth: 76,
      maxWidth: 76,
      checkboxSelection: true,
      headerCheckboxSelection: true,
      editable: false,
      sortable: false,
      resizable: false,
    },
    {
      field: "aliasName",
      headerName: "Alias Name",
      hide: !editMode,
      minWidth: 160,
      editable: false,
      valueGetter: (params) => params.data?.aliasName || "-",
    },
    {
      field: "itemName",
      headerName: "Nama part",
      minWidth: 220,
      editable: (params) => isRowEditable(editMode, params.data),
      flex: 1,
      wrapText: true,
      autoHeight: true,
      valueGetter: ({ data }) => data ? editMode ? data.itemName : [data.aliasName, data.itemName, data.partNumber, data.code].filter(Boolean).join(" · ") : "",
      cellRenderer: ({ data, value }: { data?: CatalogDraftRow; value: string }) => !editMode && data ? <div className="whitespace-normal break-words py-1 text-sm leading-5"><button id={`catalog-detail-${data.rowId}`} type="button" onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); actions.current.onOpenDetail(data); }} className="min-h-11 text-left font-medium hover:text-primary focus-visible:outline-2 focus-visible:outline-primary">{data.aliasName || data.itemName || "Item belum bernama"}</button>{data.aliasName && data.itemName && data.aliasName !== data.itemName ? <p className="text-muted-foreground">{data.itemName}</p> : null}</div> : value,
      cellClass: (params) => getCellClass("itemName", params.value, params.node.rowIndex),
    },
    {
      field: "partNumber",
      headerName: "Nomor part",
      minWidth: 125,
      width: 135,
      editable: (params) => isRowEditable(editMode, params.data),
      cellClass: (params) => getCellClass("partNumber", params.value, params.node.rowIndex),
    },
    {
      field: "code",
      headerName: "Kode",
      minWidth: 85,
      width: 90,
      editable: (params) => isRowEditable(editMode, params.data),
      cellClass: (params) => getCellClass("code", params.value, params.node.rowIndex),
    },
    {
      field: "qtyNormal",
      headerName: "Jumlah",
      minWidth: 96,
      width: 96,
      editable: (params) => isRowEditable(editMode, params.data),
      cellClass: (params) => getCellClass("qtyNormal", params.value, params.node.rowIndex),
    },
    {
      colId: "availabilityStatus",
      headerName: "Ketersediaan",
      minWidth: 115,
      width: 125,
      editable: false,
      valueGetter: (params) => availabilityLabel(params.data?.availabilityStatus ?? null),
    },
    {
      colId: "conditionStatus",
      headerName: "Kondisi",
      minWidth: 100,
      width: 110,
      wrapHeaderText: true,
      autoHeaderHeight: true,
      wrapText: true,
      autoHeight: true,
      editable: false,
      valueGetter: ({ data }) => data ? conditionLabel(data.conditionStatus) : "",
    },
    {
      field: "isRestoration",
      headerName: "Progress Restorasi",
      hide: !editMode,
      minWidth: 150,
      editable: (params) => isRowEditable(editMode, params.data),
      cellEditor: "agCheckboxCellEditor",
      cellRenderer: (params: { value: boolean }) => (params.value ? "Ya" : "-"),
      valueFormatter: (params) => (params.value ? "Ya" : "-"),
      cellClass: (params) => getCellClass("isRestoration", params.value, params.node.rowIndex),
    },
    {
      colId: "surveyStatus",
      headerName: "Pendataan",
      minWidth: 140,
      width: 145,
      wrapText: true,
      autoHeight: true,
      editable: false,
      valueGetter: (params) => params.data ? surveyStatusLabel(params.data) : "",
      cellRenderer: (params: { data?: CatalogDraftRow }) => {
        if (!params.data) return null;
        return (
          <span className="inline-flex items-center gap-2 whitespace-normal break-words py-2 text-sm font-medium leading-5">
            <span className={`h-2 w-2 shrink-0 rounded-full ${surveyStatusTone(params.data)}`} />
            {surveyStatusLabel(params.data)}
          </span>
        );
      },
      cellClass: (params) => params.data?.surveyStatus === "MASTER_PANEL_CREATED"
        ? "text-success"
        : params.data?.isRestoration
          ? "text-app-accent-ink"
          : "text-muted-foreground",
    },
    {
      colId: "actions",
      headerName: "Aksi",
      width: 96,
      minWidth: 96,
      maxWidth: 96,
      pinned: "right",
      editable: false,
      sortable: false,
      resizable: false,
      cellRenderer: (params: { data?: CatalogDraftRow }) => {
        if (!params.data) return null;
        const row = params.data as CatalogDraftRow;
        return (
          <button type="button" aria-label={`Detail ${row.aliasName || row.itemName || row.partNumber || row.code || "item"}`} onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); actions.current.onOpenDetail(row); }} className="min-h-11 px-2 text-sm font-medium text-app-accent-ink focus-visible:outline-2 focus-visible:outline-primary">Detail</button>
        );
      },
    },
  ]), [editMode, cellRange]);

  function handlePaste(text: string) {
    const focused = gridRef.current?.api?.getFocusedCell();
    const rowIndex = focused?.rowIndex ?? 0;
    const column = focused?.column?.getColId() as CatalogGridField | undefined;
    const targetColumn = column && catalogGridFields.includes(column) ? column : "itemName";
    onRowsChange(applyCatalogPaste(rows, { rowIndex, column: targetColumn, text }));
  }

  function getRowsForCopy() {
    const visible: CatalogDraftRow[] = [];
    const selectedVisible: CatalogDraftRow[] = [];
    gridRef.current?.api?.forEachNodeAfterFilterAndSort((node) => {
      if (!node.data) return;
      visible.push(node.data);
      if (node.isSelected()) selectedVisible.push(node.data);
    });
    if (selectedVisible.length > 0) return selectedVisible;
    return visible.length > 0 ? visible : rows;
  }

  function getRangeForCopy() {
    if (!cellRange) return null;
    const visibleRows: CatalogDraftRow[] = [];
    gridRef.current?.api?.forEachNodeAfterFilterAndSort((node) => {
      if (node.data) visibleRows.push(node.data);
    });

    const rowStart = Math.min(cellRange.start.rowIndex, cellRange.end.rowIndex);
    const rowEnd = Math.max(cellRange.start.rowIndex, cellRange.end.rowIndex);
    const columnStart = Math.min(catalogGridFields.indexOf(cellRange.start.field), catalogGridFields.indexOf(cellRange.end.field));
    const columnEnd = Math.max(catalogGridFields.indexOf(cellRange.start.field), catalogGridFields.indexOf(cellRange.end.field));

    return {
      rows: visibleRows.slice(rowStart, rowEnd + 1),
      fields: catalogGridFields.slice(columnStart, columnEnd + 1),
    };
  }

  function getClipboardText() {
    const range = getRangeForCopy();
    if (range && range.rows.length > 0) return catalogCellsToClipboardTsv(range.rows, range.fields);
    return catalogRowsToClipboardTsv(getRowsForCopy());
  }

  function getEventCell(event: CellMouseDownEvent<CatalogDraftRow> | CellMouseOverEvent<CatalogDraftRow>): CatalogCellRef | null {
    const rowIndex = event.node.rowIndex;
    const field = event.column.getColId();
    if (rowIndex == null || !catalogGridFields.includes(field as CatalogGridField)) return null;
    return { rowIndex, field: field as CatalogGridField };
  }

  function startCellRange(event: CellMouseDownEvent<CatalogDraftRow>) {
    if (event.event instanceof MouseEvent && event.event.button !== 0) return;
    const cell = getEventCell(event);
    if (!cell) return;
    draggingCellRange.current = true;
    setCellRange({ start: cell, end: cell });
  }

  function extendCellRange(event: CellMouseOverEvent<CatalogDraftRow>) {
    if (!draggingCellRange.current) return;
    const cell = getEventCell(event);
    if (!cell) return;
    setCellRange((current) => current ? { ...current, end: cell } : { start: cell, end: cell });
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-3">
        <div className="min-w-0 flex-1 basis-56">
          <CompactInput
            id="catalog-item-search"
            aria-label="Cari item catalog"
            value={searchValue}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Cari nama, nomor part, atau kode"
          />
        </div>
        {editMode ? <>
          <ActionButton onClick={() => { for (let index = 0; index < 10; index++) onAddRow(); }}>+ 10 baris</ActionButton>
          <ActionButton disabled={selectedRowIds.length === 0} onClick={onDeleteSelected}>Hapus baris</ActionButton>
        </> : null}
      </div>
      {editMode ? <p className="border-b border-border px-3 pb-3 text-sm text-muted-foreground">Ketik langsung atau tempel dari Excel. Tab pindah kolom, Enter pindah baris.</p> : null}

      <div
        className="ag-theme-alpine sms-ag-grid min-h-0 w-full flex-1"
        onKeyDownCapture={(event) => {
          if (!editMode) return;
          const activeElement = document.activeElement;
          if (activeElement instanceof HTMLInputElement || activeElement instanceof HTMLTextAreaElement) return;
          if ((event.key === "Delete" || event.key === "Backspace") && selectedRowIds.length > 0) {
            event.preventDefault();
            onDeleteSelected();
          }
        }}
        onPasteCapture={(event) => {
          if (!editMode) return;
          const text = event.clipboardData.getData("text/plain");
          if (!text.trim()) return;
          event.preventDefault();
          handlePaste(text);
        }}
        onCopyCapture={(event) => {
          const activeElement = document.activeElement;
          if (activeElement instanceof HTMLInputElement || activeElement instanceof HTMLTextAreaElement) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", getClipboardText());
        }}
      >
        <SmsAgGridCore<CatalogDraftRow>
          ref={gridRef}
          rowData={rows}
          columnDefs={columnDefs}
          rowSelection="multiple"
          animateRows={false}
          rowHeight={60}
          headerHeight={48}
          suppressMovableColumns
          suppressClipboardPaste
          defaultColDef={defaultColDef}
          quickFilterText={searchValue}
          getRowId={(params) => params.data.rowId}
          onSelectionChanged={() => {
            const selected = gridRef.current?.api?.getSelectedRows() ?? [];
            onSelectedRowIdsChange(selected.map((row) => row.rowId));
          }}
          onCellMouseDown={startCellRange}
          onCellMouseOver={extendCellRange}
          onCellValueChanged={(event) => {
            const field = event.colDef.field;
            if (!field || !catalogGridFields.includes(field as CatalogGridField)) return;
            onRowsChange(updateCatalogDraftCell(rows, event.data.rowId, field as CatalogGridField, event.newValue as string | boolean));
          }}
        />
      </div>
    </div>
  );
}
