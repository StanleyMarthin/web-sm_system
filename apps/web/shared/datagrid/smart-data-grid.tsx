"use client";

import { GRID_LIMIT_OPTIONS, validateBulkGridInput } from "@smsystem/contracts/grid";
import type { GridQueryState } from "@smsystem/contracts/grid";
import { Database, Download, Filter, Search, Table2 } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useDeferredValue, useState, useEffect } from "react";
import { DataGridStatusBadge } from "@/shared/datagrid/status-badge";
import type {
  SmartDataGridBulkInsertConfig,
  SmartDataGridCellValue,
  SmartDataGridColumn,
  SmartDataGridFilterDefinition,
  SmartDataGridRow,
  SmartDataGridSavedView,
  SmartDataGridSortOption,
} from "@/shared/datagrid/types";
import { SearchableSelect } from "@/shared/ui/compact";
import { useDataGridState } from "@/shared/datagrid/use-data-grid-state";
import { SmsAgGrid } from "@/shared/datagrid/sms-ag-grid";

interface SmartDataGridProps {
  title: string;
  description: string;
  columns: SmartDataGridColumn[];
  rows: Array<Record<string, SmartDataGridCellValue>>;
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
  state: GridQueryState;
  searchPlaceholder?: string;
  searchMinLength?: number;
  searchSuggestionFields?: string[];
  searchSuggestionFormatter?: (row: SmartDataGridRow) => {
    value: string;
    title: string;
    meta?: string | null;
  } | null;
  filters?: SmartDataGridFilterDefinition[];
  headerFilterFields?: string[];
  sortOptions?: SmartDataGridSortOption[];
  savedViews?: SmartDataGridSavedView[];
  exportHref?: string;
  bulkInsert?: SmartDataGridBulkInsertConfig;
  onBulkSubmit?: (input: string, rows: Array<Record<string, string>>) => void | Promise<void>;
  isBulkSubmitting?: boolean;
  bulkSubmitLabel?: string;
  emptyMessage?: string;
  headerActions?: ReactNode;
  selectionEnabled?: boolean;
  selectedKeys?: Set<string>;
  onSelectionChange?: (keys: Set<string>) => void;
  rowKeyField?: string;
  prependRow?: ReactNode;
  topContent?: ReactNode;
  viewportClassName?: string;
  onRowClick?: (row: SmartDataGridRow) => void;
  getRowAriaLabel?: (row: SmartDataGridRow) => string;
  showControls?: boolean;
  showHeader?: boolean;
  renderMode?: "table" | "ag-grid";
}

const inputCls =
  "h-9 rounded-lg border border-border bg-white px-3 text-[13px] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/55 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-foreground dark:placeholder:text-foreground/35 dark:focus:border-primary/45 dark:[color-scheme:dark]";

function getCellAlignment(column: SmartDataGridColumn): string {
  if (column.align === "center") return "text-center";
  if (column.align === "right")  return "text-right";
  return "text-left";
}

function renderCellValue(column: SmartDataGridColumn, value: SmartDataGridCellValue) {
  if (column.kind === "status") return <DataGridStatusBadge value={value} />;
  if (value === null || value === "") return <span className="text-muted-foreground dark:text-foreground/35">-</span>;
  if (column.kind === "mono")   return <span className="font-mono text-[12px] text-app-accent-ink dark:text-app-accent-ink">{String(value)}</span>;
  if (column.kind === "number") return <span className="tabular-nums">{String(value)}</span>;
  return <span>{String(value)}</span>;
}

function isInteractiveTarget(target: EventTarget | null, currentTarget?: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }

  const closest = target.closest("button, a, input, select, textarea, [role='button']");
  if (!closest) {
    return false;
  }

  // If the interactive element found is the row itself (currentTarget), allow the click
  if (currentTarget && closest === currentTarget) {
    return false;
  }

  return true;
}

interface TableFilterInputProps {
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  listId?: string;
}

function TableFilterInput({ value, onChange, placeholder, listId }: TableFilterInputProps) {
  const [localValue, setLocalValue] = useState(value);
  const [timeoutId, setTimeoutId] = useState<ReturnType<typeof setTimeout> | null>(null);

  // Sync when parent value changes
  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    };
  }, [timeoutId]);

  const triggerChange = (val: string) => {
    if (timeoutId) {
      clearTimeout(timeoutId);
      setTimeoutId(null);
    }
    onChange(val);
  };

  const handleInputChange = (val: string) => {
    setLocalValue(val);

    if (timeoutId) {
      clearTimeout(timeoutId);
    }

    const nextTimeout = setTimeout(() => {
      onChange(val);
      setTimeoutId(null);
    }, 300);

    setTimeoutId(nextTimeout);
  };

  return (
    <input
      type="text"
      list={listId}
      value={localValue}
      onChange={(e) => handleInputChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          triggerChange(localValue);
        }
      }}
      placeholder={placeholder}
      className="h-8 w-full rounded border border-border bg-white px-2.5 py-1 text-[12px] text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/55 dark:border-white/[0.08] dark:bg-muted dark:text-foreground dark:placeholder:text-foreground/35 dark:focus:border-primary/45"
    />
  );
}

export function SmartDataGrid({
  title, description, columns, rows, meta, state,
  searchPlaceholder = "Cari data...",
  searchMinLength = 0,
  searchSuggestionFields = [],
  searchSuggestionFormatter,
  filters = [], headerFilterFields = [], sortOptions = [], savedViews = [],
  exportHref, bulkInsert, onBulkSubmit,
  isBulkSubmitting = false, bulkSubmitLabel = "Simpan Bulk",
  emptyMessage = "Belum ada data untuk query saat ini.",
  headerActions,
  selectionEnabled,
  selectedKeys = new Set(),
  onSelectionChange,
  rowKeyField = "id",
  prependRow,
  topContent,
  viewportClassName,
  onRowClick,
  getRowAriaLabel,
  showControls = true,
  showHeader = true,
  renderMode = "table",
}: SmartDataGridProps) {
  const gridState = useDataGridState(state);
  const [bulkModeOpen, setBulkModeOpen] = useState(false);
  const [bulkInput, setBulkInput] = useState("");
  const [showFilterRow, setShowFilterRow] = useState(false);
  const [searchInput, setSearchInput] = useState(state.search);
  const [searchSuggestionsOpen, setSearchSuggestionsOpen] = useState(false);
  const [activeSearchSuggestionIndex, setActiveSearchSuggestionIndex] = useState(0);
  const deferredBulkInput = useDeferredValue(bulkInput);

  useEffect(() => {
    setSearchInput(state.search);
  }, [state.search]);

  useEffect(() => {
    const nextSearch = searchInput.trim();
    if (nextSearch === state.search) {
      return;
    }

    if (nextSearch.length === 0) {
      const timeoutId = setTimeout(() => {
        gridState.setSearch("");
      }, 200);
      return () => clearTimeout(timeoutId);
    }

    if (nextSearch.length < searchMinLength) {
      return;
    }

    const timeoutId = setTimeout(() => {
      gridState.setSearch(nextSearch);
    }, 250);

    return () => clearTimeout(timeoutId);
  }, [gridState, searchInput, searchMinLength, state.search]);

  const normalizedSearchInput = searchInput.trim().toLowerCase();
  const searchSuggestions =
    normalizedSearchInput.length >= Math.max(1, searchMinLength)
      ? rows.flatMap((row) => {
        const matchesSearch = searchSuggestionFields.some((field) => {
          const rawValue = row[field];
          if (rawValue === null || rawValue === undefined) {
            return false;
          }
          return String(rawValue).trim().toLowerCase().includes(normalizedSearchInput);
        });

        if (!matchesSearch) {
          return [];
        }

        if (searchSuggestionFormatter) {
          const formatted = searchSuggestionFormatter(row);
          return formatted ? [formatted] : [];
        }

        const primaryField = searchSuggestionFields[0];
        const primaryValue = primaryField ? row[primaryField] : null;
        if (primaryValue === null || primaryValue === undefined) {
          return [];
        }
        const text = String(primaryValue).trim();
        return text
          ? [{ value: text, title: text, meta: null }]
          : [];
      }).filter((item, index, array) => array.findIndex((entry) => entry.value === item.value) === index).slice(0, 8)
      : [];

  useEffect(() => {
    setActiveSearchSuggestionIndex(0);
  }, [normalizedSearchInput, searchSuggestions.length]);

  const bulkValidation =
    bulkInsert && deferredBulkInput
      ? validateBulkGridInput(deferredBulkInput, { requiredColumns: bulkInsert.requiredColumns })
      : null;

  return (
    <div className="rounded-[10px] border border-border bg-white shadow-sm dark:border-white/[0.08] dark:bg-card dark:shadow-none">

      {/* ── Grid header: title + view tabs ── */}
      {showHeader !== false ? <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 dark:border-white/[0.05]">
        <div className="flex items-center gap-2">
          <Table2 className="h-4 w-4 shrink-0 text-app-accent-ink/70 dark:text-app-accent-ink/70" />
          <p className="text-[14px] font-semibold text-foreground dark:text-foreground">{title}</p>
          {description.trim() ? <span className="text-[12px] text-muted-foreground dark:text-foreground/45">{description}</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {headerActions}
          {headerFilterFields.map((field) => {
            const filter = filters.find((item) => item.field === field);
            if (!filter) return null;
            return (
              <div key={filter.field} className="min-w-36">
                <SearchableSelect
                  value={state.filters.find((item) => item.field === filter.field)?.value ?? ""}
                  onChange={(value) => gridState.setFilter(filter.field, value)}
                  options={filter.options}
                  placeholder={filter.label}
                />
              </div>
            );
          })}
          {savedViews.map((view) => (
            <button key={view.id} type="button"
              onClick={() => gridState.applySavedView(view)}
              className={[
                "rounded-lg px-2.5 py-1.5 text-[11px] uppercase tracking-wider transition-colors",
                state.view === view.id
                  ? "bg-primary/15 text-app-accent-ink ring-1 ring-primary/25 dark:bg-primary/12 dark:text-app-accent-ink dark:ring-primary/30"
                  : "bg-muted text-muted-foreground ring-1 ring-border hover:text-foreground dark:bg-white/[0.03] dark:text-foreground/35 dark:ring-white/[0.05] dark:hover:text-foreground/60",
              ].join(" ")}
            >
              {view.label}
            </button>
          ))}
          {bulkInsert && (
            <button type="button"
              onClick={() => setBulkModeOpen((v) => !v)}
              className="rounded-lg bg-muted px-2.5 py-1.5 text-[11px] uppercase tracking-wider text-muted-foreground ring-1 ring-border hover:text-foreground dark:bg-white/[0.04] dark:text-foreground/55 dark:ring-white/[0.08] dark:hover:text-foreground/80"
            >
              Input Banyak
            </button>
          )}
          {exportHref && (
            <Link href={exportHref}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-foreground hover:bg-primary dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary"
            >
              <Download className="h-3 w-3" />CSV
            </Link>
          )}
        </div>
      </div> : null}

      {/* ── Filter + search row ── */}
      {showControls ? (
      <div className="border-b border-border px-3 py-2 dark:border-white/[0.05]">
        <div className="flex flex-wrap items-center gap-2">
          {/* Search */}
          <form className="relative"
            onSubmit={(e) => {
              e.preventDefault();
              const nextSearch = searchInput.trim();
              if (nextSearch && nextSearch.length < searchMinLength) {
                return;
              }
              setSearchSuggestionsOpen(false);
              gridState.setSearch(nextSearch);
            }}
          >
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground dark:text-foreground/35" />
            <input
              name="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              onFocus={() => {
                if (searchSuggestions.length > 0) {
                  setSearchSuggestionsOpen(true);
                }
              }}
              onBlur={() => {
                window.setTimeout(() => setSearchSuggestionsOpen(false), 120);
              }}
              onKeyDown={(event) => {
                if (!searchSuggestionsOpen || searchSuggestions.length === 0) {
                  if (event.key === "ArrowDown" && searchSuggestions.length > 0) {
                    event.preventDefault();
                    setSearchSuggestionsOpen(true);
                    setActiveSearchSuggestionIndex(0);
                  }
                  return;
                }

                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActiveSearchSuggestionIndex((current) => (current + 1) % searchSuggestions.length);
                  return;
                }

                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActiveSearchSuggestionIndex((current) => (current - 1 + searchSuggestions.length) % searchSuggestions.length);
                  return;
                }

                if (event.key === "Escape") {
                  setSearchSuggestionsOpen(false);
                  return;
                }

                if (event.key === "Enter") {
                  const activeSuggestion = searchSuggestions[activeSearchSuggestionIndex];
                  if (activeSuggestion) {
                    event.preventDefault();
                    setSearchInput(activeSuggestion.value);
                    setSearchSuggestionsOpen(false);
                    gridState.setSearch(activeSuggestion.value);
                  }
                }
              }}
              placeholder={searchPlaceholder}
              className={`${inputCls} w-64 pl-8 pr-3`}
            />
            {searchSuggestionsOpen && searchSuggestions.length > 0 ? (
              <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-40 overflow-hidden rounded-lg border border-border bg-white shadow-lg dark:border-white/[0.08] dark:bg-card">
                {searchSuggestions.map((suggestion, index) => (
                  <button
                    key={`${suggestion.value}-${suggestion.title}`}
                    type="button"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      setSearchInput(suggestion.value);
                      setSearchSuggestionsOpen(false);
                      gridState.setSearch(suggestion.value);
                    }}
                    onMouseEnter={() => setActiveSearchSuggestionIndex(index)}
                    className={[
                      "flex w-full flex-col items-start gap-0.5 border-b border-border px-3 py-2 text-left transition-colors last:border-b-0 dark:border-white/[0.06]",
                      activeSearchSuggestionIndex === index
                        ? "bg-primary/10 dark:bg-primary/[0.08]"
                        : "hover:bg-primary/10 dark:hover:bg-primary/[0.08]",
                    ].join(" ")}
                  >
                    <span className="text-[12px] font-medium text-foreground dark:text-foreground/85">{suggestion.title}</span>
                    {suggestion.meta ? (
                      <span className="text-[10px] font-mono text-muted-foreground dark:text-foreground/40">{suggestion.meta}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </form>

          <button
            type="button"
            onClick={() => setShowFilterRow(!showFilterRow)}
            className={`flex h-9 items-center gap-1.5 rounded-lg border px-3 text-[12px] transition-colors ${
              showFilterRow
                ? "border-primary/30 bg-primary/10 text-app-accent-ink dark:border-primary/30 dark:bg-primary/10 dark:text-app-accent-ink"
                : "border-border bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground dark:border-white/[0.08] dark:text-foreground/40 dark:hover:bg-white/[0.03] dark:hover:text-foreground/70"
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            <span>Filter Tabel</span>
          </button>
        </div>

        {renderMode === "ag-grid" ? <div className="mt-2 flex flex-wrap gap-2">
          {sortOptions.length ? <><SearchableSelect value={state.sortBy} onChange={value => gridState.setSort(value, state.sortDirection)} options={sortOptions} placeholder="Urutkan data" /><select aria-label="Arah urutan data" value={state.sortDirection} onChange={event => gridState.setSort(state.sortBy, event.target.value === "asc" ? "asc" : "desc")} className={inputCls}><option value="asc">Menaik</option><option value="desc">Menurun</option></select></> : null}
          {showFilterRow ? filters.map(filter => <div key={filter.field} className="min-w-36"><SearchableSelect value={state.filters.find(item => item.field === filter.field)?.value ?? ""} onChange={value => gridState.setFilter(filter.field, value)} options={filter.options} placeholder={filter.label} /></div>) : null}
        </div> : null}

        {/* Meta info */}
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground dark:text-foreground/45">
          <span>Total {meta.total} data</span>
          {meta.totalPages > 1 ? (
            <>
              <span>·</span>
              <span>Halaman {meta.page} / {meta.totalPages}</span>
            </>
          ) : null}
          {gridState.isPending ? (
            <>
              <span>·</span>
              <span>Memuat...</span>
            </>
          ) : null}
        </div>
      </div>
      ) : null}

      {/* ── Bulk insert panel ── */}
      {bulkModeOpen && bulkInsert ? (
        <div className="border-b border-border px-3 py-3 dark:border-white/[0.05]">
          <div className="grid gap-3 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,0.9fr)]">
            <div>
              <div className="mb-2 flex items-center gap-2">
                <Database className="h-3.5 w-3.5 text-muted-foreground dark:text-foreground/40" />
                <p className="text-[12px] font-semibold text-foreground dark:text-foreground">{bulkInsert.title}</p>
                <p className="text-[11px] text-muted-foreground dark:text-foreground/30">{bulkInsert.description}</p>
              </div>
              <textarea value={bulkInput} onChange={(e) => setBulkInput(e.target.value)}
                placeholder={bulkInsert.template}
                className="min-h-32 w-full rounded-lg border border-border bg-white px-3 py-2 font-mono text-[12px] leading-5 text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/55 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-foreground dark:placeholder:text-foreground/35 dark:focus:border-primary/45"
              />
            </div>

            <div className="rounded-lg border border-border bg-muted p-3 dark:border-white/[0.06] dark:bg-white/[0.02]">
              <p className="text-[11px] uppercase tracking-wider text-app-accent-ink dark:text-app-accent-ink/70">Pratinjau</p>
              <pre className="mt-2 overflow-x-auto rounded-lg bg-white p-2 text-[11px] leading-5 text-foreground ring-1 ring-border dark:bg-black/40 dark:text-foreground/65 dark:ring-0">
                {bulkInsert.template}
              </pre>

              {bulkValidation ? (
                <div className="mt-3 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border border-border bg-white px-2 py-1.5 dark:border-white/[0.05] dark:bg-black/30">
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground dark:text-foreground/45">Baris</p>
                      <p className="mt-1 text-[14px] text-foreground dark:text-foreground">{bulkValidation.rowCount}</p>
                    </div>
                    <div className="rounded-lg border border-border bg-white px-2 py-1.5 dark:border-white/[0.05] dark:bg-black/30">
                      <p className="text-[10px] uppercase tracking-wider text-muted-foreground dark:text-foreground/45">Status</p>
                      <p className={`mt-1 text-[14px] ${bulkValidation.isValid ? "text-success dark:text-success" : "text-destructive dark:text-destructive"}`}>
                        {bulkValidation.isValid ? "Siap" : "Cek"}
                      </p>
                    </div>
                  </div>

                  {bulkValidation.issues.length > 0 && (
                    <div className="space-y-1 rounded-lg border border-destructive/20 bg-destructive/10 p-2 text-[12px] text-destructive dark:border-destructive/15 dark:bg-destructive/6 dark:text-destructive/90">
                      {bulkValidation.issues.map((issue) => (
                        <p key={`${issue.rowNumber}-${issue.field}`}>
                          Baris {issue.rowNumber} · {issue.field} · {issue.message}
                        </p>
                      ))}
                    </div>
                  )}

                  {onBulkSubmit && (
                    <button type="button"
                      disabled={!bulkValidation.isValid || isBulkSubmitting}
                      onClick={() => { void onBulkSubmit(bulkInput, bulkValidation.rows); }}
                      className="w-full rounded-lg bg-primary px-3 py-2 text-[12px] font-semibold text-foreground hover:bg-primary disabled:cursor-not-allowed disabled:opacity-40 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary"
                    >
                      {isBulkSubmitting ? "Menyimpan..." : bulkSubmitLabel}
                    </button>
                  )}
                </div>
              ) : (
                <p className="mt-3 text-[12px] text-muted-foreground dark:text-foreground/45">Tempel data dari spreadsheet untuk melihat validasi.</p>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {topContent ? topContent : null}

      {/* ── Table ── */}
      {renderMode === "ag-grid" ? <SmsAgGrid<SmartDataGridRow>
        rowData={rows}
        columnDefs={columns.map(column => ({
          colId: column.key, headerName: column.hideHeader ? "" : column.label,
          valueGetter: params => params.data?.[column.key] ?? null,
          cellRenderer: (params: { data?: SmartDataGridRow; value: SmartDataGridCellValue }) => params.data ? column.renderCell ? column.renderCell(params.value, params.data) : renderCellValue(column, params.value) : null,
          pinned: column.sticky ? "left" : undefined,
          minWidth: column.key === "actions" ? 260 : 130, flex: 1, sortable: false, filter: false,
          wrapText: true, autoHeight: true,
          cellClass: column.align === "right" ? "text-right" : column.align === "center" ? "text-center" : undefined,
        }))}
        getRowId={params => String(params.data[rowKeyField])}
        onRowClicked={event => { if (event.data && !isInteractiveTarget(event.event?.target ?? null)) onRowClick?.(event.data); }}
        onCellKeyDown={event => {
          if (onRowClick && event.data && event.event instanceof KeyboardEvent && ["Enter", " "].includes(event.event.key) && !isInteractiveTarget(event.event.target)) {
            event.event.preventDefault(); onRowClick(event.data);
          }
        }}
        rowHeight={56}
        heightClassName="h-[32rem]"
        emptyMessage={emptyMessage}
      /> : <div className={["overflow-auto", viewportClassName ?? ""].join(" ").trim()}>
        <table className="min-w-full border-separate border-spacing-0">
          <thead>
            <tr>
              {selectionEnabled && (
                  <th className="sticky left-0 top-0 z-30 w-[44px] border-b border-border bg-white px-3 py-3 dark:border-white/[0.06] dark:bg-card">
                  <input type="checkbox"
                    checked={rows.length > 0 && selectedKeys.size === rows.length}
                    onChange={(e) => {
                      if (!onSelectionChange) return;
                      if (e.target.checked) {
                        const all = new Set(rows.map(r => String(r[rowKeyField])));
                        onSelectionChange(all);
                      } else {
                        onSelectionChange(new Set());
                      }
                    }}
                    className="h-3.5 w-3.5 rounded border-border bg-white accent-primary dark:border-white/20 dark:bg-white/5 dark:accent-primary"
                  />
                </th>
              )}
              {columns.map((column, index) => (
                <th key={column.key}
                  className={[
                    "sticky top-0 z-20 border-b border-border bg-white px-3 py-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground dark:border-white/[0.06] dark:bg-card dark:text-foreground/50",
                    getCellAlignment(column),
                    column.widthClassName ?? "",
                    (column.sticky || index === 0) && !selectionEnabled ? "left-0 z-30" : "",
                  ].join(" ")}
                >
                  <div className="flex flex-col gap-1.5">
                    <div className={`flex items-center gap-1.5 ${column.sortable ? "cursor-pointer transition-colors hover:text-foreground dark:hover:text-foreground/85" : ""}`}
                         onClick={() => {
                           if (column.sortable && column.sortKey) {
                             const newDir = state.sortBy === column.sortKey && state.sortDirection === "asc" ? "desc" : "asc";
                             gridState.setSort(column.sortKey, newDir);
                           }
                         }}>
                      <span>{column.hideHeader ? <span className="sr-only">{column.label}</span> : column.label}</span>
                      {column.sortable && (
                        <div className="flex text-[10px] leading-none opacity-50 ml-1">
                          <span className={state.sortBy === column.sortKey && state.sortDirection === "asc" ? "text-app-accent-ink font-bold dark:text-app-accent-ink" : ""}>↑</span>
                          <span className={state.sortBy === column.sortKey && state.sortDirection === "desc" ? "text-app-accent-ink font-bold dark:text-app-accent-ink" : ""}>↓</span>
                        </div>
                      )}
                    </div>
                  </div>
                </th>
              ))}
            </tr>
            {showFilterRow && (
              <tr className="bg-muted dark:bg-card">
                {selectionEnabled && (
                <th className="sticky left-0 z-30 border-b border-border bg-muted p-2 dark:border-white/[0.06] dark:bg-card" />
                )}
                 {columns.map((column, index) => (
                  <th key={`filter-${column.key}`}
                    className={[
                      "border-b border-border bg-muted p-2 dark:border-white/[0.06] dark:bg-card",
                      (column.sticky || index === 0) && !selectionEnabled ? "sticky left-0 z-30" : "",
                    ].join(" ")}
                  >
                    {column.filterKey ? (
                      column.filterOptions ? (
                        <SearchableSelect
                          value={state.filters.find(f => f.field === column.filterKey)?.value ?? ""}
                          onChange={(value) => gridState.setFilter(column.filterKey!, value)}
                          options={column.filterOptions}
                          placeholder={column.label}
                        />
                      ) : (
                        <TableFilterInput
                          value={state.filters.find(f => f.field === column.filterKey)?.value ?? ""}
                          onChange={(val) => gridState.setFilter(column.filterKey!, val)}
                          placeholder={column.label}
                        />
                      )
                    ) : null}
                  </th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {prependRow}
            {rows.length > 0 ? (
              rows.map((row, rowIndex) => {
                const rKey = String(row[rowKeyField] ?? rowIndex);
                const isSelected = selectedKeys.has(rKey);
                const rowClickable = typeof onRowClick === "function";
                return (
                  <tr
                    key={`${rowIndex}-${rKey}`}
                    className={[
                      isSelected ? "bg-primary/10 dark:bg-primary/5" : "",
                      rowClickable ? "cursor-pointer transition-colors hover:bg-muted dark:hover:bg-white/[0.03]" : "hover:bg-muted/70 dark:hover:bg-white/[0.02]",
                    ].join(" ").trim()}
                    onClick={(event) => {
                      if (!onRowClick || isInteractiveTarget(event.target, event.currentTarget)) {
                        return;
                      }

                      onRowClick(row);
                    }}
                    onKeyDown={(event) => {
                      if (!onRowClick || isInteractiveTarget(event.target, event.currentTarget)) {
                        return;
                      }

                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onRowClick(row);
                      }
                    }}
                    tabIndex={rowClickable ? 0 : undefined}
                    role={rowClickable ? "button" : undefined}
                    aria-label={rowClickable ? (getRowAriaLabel?.(row) ?? "Buka detail baris") : undefined}
                  >
                    {selectionEnabled && (
                      <td className="sticky left-0 border-b border-border bg-white px-3 py-3 dark:border-white/[0.05] dark:bg-card">
                        <input type="checkbox"
                          checked={isSelected}
                          onChange={(e) => {
                            if (!onSelectionChange) return;
                            const next = new Set(selectedKeys);
                            if (e.target.checked) next.add(rKey);
                            else next.delete(rKey);
                            onSelectionChange(next);
                          }}
                          className="h-3.5 w-3.5 rounded border-border bg-white accent-primary dark:border-white/20 dark:bg-white/5 dark:accent-primary"
                        />
                      </td>
                    )}
                    {columns.map((column, colIndex) => (
                      <td key={column.key}
                        className={[
                          "border-b border-border px-3 py-3 text-[13.5px] leading-5 text-foreground dark:border-white/[0.05] dark:text-foreground/82",
                          getCellAlignment(column),
                          (column.sticky || colIndex === 0) && !selectionEnabled
                            ? rowClickable
                              ? "sticky left-0 bg-muted dark:bg-muted"
                              : "sticky left-0 bg-white dark:bg-card"
                            : "",
                        ].join(" ")}
                      >
                        {column.renderCell
                          ? column.renderCell(row[column.key] ?? null, row)
                          : renderCellValue(column, row[column.key] ?? null)}
                      </td>
                    ))}
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={columns.length}
                  className="px-4 py-8 text-center text-[13px] text-muted-foreground dark:text-foreground/45"
                >
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>}

      {/* ── Pagination ── */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3 dark:border-white/[0.05]">
        <p className="text-[12px] text-muted-foreground dark:text-foreground/50">
          {rows.length > 0
            ? `${(meta.page - 1) * meta.limit + 1} – ${Math.min(meta.page * meta.limit, meta.total)} dari ${meta.total} baris`
            : "0 – 0 dari 0 baris"}
          {selectionEnabled && selectedKeys.size > 0 && ` (${selectedKeys.size} terpilih)`}
        </p>
        <div className="flex items-center gap-2">
          <SearchableSelect
            value={String(state.limit)}
            onChange={(v) => gridState.setLimit(Number(v))}
            options={GRID_LIMIT_OPTIONS.map((l) => ({ value: String(l), label: `${l} / page` }))}
            className="w-28"
          />
          <div className="flex items-center gap-1.5 rounded-lg border border-border bg-muted p-1 dark:border-white/[0.08] dark:bg-white/[0.03]">
            <button type="button" disabled={!meta.hasPrev || gridState.isPending}
              onClick={() => gridState.setPage(meta.page - 1)}
              className="rounded px-3 py-1.5 text-[12px] text-muted-foreground transition-colors hover:bg-white hover:text-foreground disabled:pointer-events-none disabled:opacity-30 dark:text-foreground/60 dark:hover:bg-white/[0.08] dark:hover:text-foreground"
            >
              ← Sebelumnya
            </button>
            <button type="button" disabled={!meta.hasNext || gridState.isPending}
              onClick={() => gridState.setPage(meta.page + 1)}
              className="rounded bg-primary/15 px-3 py-1.5 text-[12px] font-semibold text-app-accent-ink transition-colors hover:bg-primary/20 disabled:pointer-events-none disabled:opacity-30 dark:bg-primary/12 dark:text-app-accent-ink dark:hover:bg-primary/20"
            >
              Berikutnya →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
