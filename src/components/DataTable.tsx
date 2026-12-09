"use client";

import { ReactNode, useEffect, useId, useMemo, useState } from "react";
import { IconChevronDown, IconSearch, IconX } from "./icons";
import { Pagination } from "./Pagination";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState, ErrorState, TableSkeleton } from "./ui";
import { usePagination } from "@/lib/usePagination";
import { SavedViewsMenu, useSavedViews } from "@/components/features/f10-views/SavedViewsMenu";

export type Column<T> = {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Provide to make the column sortable. */
  sortValue?: (row: T) => string | number | null | undefined;
  align?: "left" | "right";
  width?: string | number;
  /** Let long text wrap instead of forcing one line (default: nowrap, the table scrolls inside its container). */
  wrap?: boolean;
};

type Option = { value: string; label: string };
export type FilterDef<T> =
  | { type: "select"; key: string; label: string; options: Option[]; match: (row: T, value: string) => boolean; allLabel?: string }
  | { type: "multi"; key: string; label: string; options: Option[]; match: (row: T, values: string[]) => boolean }
  | { type: "toggle"; key: string; label: string; match: (row: T) => boolean }
  | { type: "dateRange"; key: string; label: string; getDate: (row: T) => string | null | undefined };

export type FilterValues = Record<string, string | string[] | boolean | { from?: string; to?: string } | undefined>;
type Sort = { key: string; dir: "asc" | "desc" } | null;

type Props<T> = {
  title: string;
  rows: T[] | null;                 // null = still loading
  error?: string | null;
  onRetry?: () => void;
  rowKey: (row: T) => string;
  columns: Column<T>[];
  filters?: FilterDef<T>[];
  /** Controlled filters (e.g. a stat card above toggles one). Uncontrolled when omitted. */
  filterValues?: FilterValues;
  onFilterValuesChange?: (next: FilterValues) => void;
  searchText?: (row: T) => string;
  searchPlaceholder?: string;
  defaultSort?: Sort;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string | undefined;
  headerActions?: ReactNode;
  toolbarExtras?: ReactNode;
  emptyIcon?: ReactNode;
  emptyTitle?: string;
  emptyBody?: string;
  initialPageSize?: number;
  /** Remember collapsed/expanded across visits. */
  storageKey?: string;
  defaultCollapsed?: boolean;
  /** Optional card layout: when `view === "cards"` each visible row is drawn with `renderCard` in a responsive grid. Search, filters, sort, pagination and collapse all still apply. */
  view?: "table" | "cards";
  renderCard?: (row: T) => ReactNode;
  /** Replaces the panel title row chrome (used by pages that want a toolbar-only look). */
  hideTitle?: boolean;
  /** F10: enables the toolbar "View" menu (presets + the user's saved search/filters/sort, default applied on mount). Stable per table, e.g. "servers". */
  viewsKey?: string;
};

function compare(a: string | number | null | undefined, b: string | number | null | undefined): number {
  const an = a === null || a === undefined, bn = b === null || b === undefined;
  if (an || bn) return an === bn ? 0 : an ? 1 : -1;     // empty values always sort last
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

export function DataTable<T>(props: Props<T>) {
  const {
    title, rows, error, onRetry, rowKey, columns, filters = [], searchText, searchPlaceholder = "Search…", defaultSort = null, onRowClick, rowClassName,
    headerActions, toolbarExtras, emptyIcon, emptyTitle = "Nothing to show", emptyBody = "No rows yet.", initialPageSize, storageKey, defaultCollapsed = false, view = "table", renderCard, viewsKey,
  } = props;
  const cards = view === "cards" && Boolean(renderCard);
  const uid = useId();
  const [search, setSearch] = useState("");
  const [innerFilters, setInnerFilters] = useState<FilterValues>({});
  const filterValues = props.filterValues ?? innerFilters;
  const setFilterValues = props.onFilterValuesChange ?? setInnerFilters;
  const [sort, setSort] = useState<Sort>(defaultSort);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  // F10: saved views read the live search/filters/sort and apply a view by setting all three (no-op without viewsKey).
  const views = useSavedViews(viewsKey, { search, filters: filterValues, sort }, (v) => { setSearch(v.search); setFilterValues(v.filters); setSort(v.sort); },
    { filterKeys: filters.map((f) => f.key), sortKeys: columns.filter((c) => c.sortValue).map((c) => c.key) });

  useEffect(() => {
    if (!storageKey) return;
    try { const v = localStorage.getItem(`dt:${storageKey}`); if (v !== null) setCollapsed(v === "1"); } catch { /* ignore */ }
  }, [storageKey]);
  function toggleCollapsed() {
    setCollapsed((c) => {
      if (storageKey) { try { localStorage.setItem(`dt:${storageKey}`, c ? "0" : "1"); } catch { /* ignore */ } }
      return !c;
    });
  }

  const setFilter = (key: string, value: FilterValues[string]) => setFilterValues({ ...filterValues, [key]: value });
  const activeFilterCount = filters.filter((f) => {
    const v = filterValues[f.key];
    if (f.type === "select") return typeof v === "string" && v !== "" && v !== "all";
    if (f.type === "multi") return Array.isArray(v) && v.length > 0;
    if (f.type === "toggle") return v === true;
    const r = v as { from?: string; to?: string } | undefined;
    return Boolean(r?.from || r?.to);
  }).length;

  const processed = useMemo(() => {
    if (!rows) return [];
    const q = search.trim().toLowerCase();
    let out = rows.filter((row) => {
      if (q && searchText && !searchText(row).toLowerCase().includes(q)) return false;
      for (const f of filters) {
        const v = filterValues[f.key];
        if (f.type === "select") { if (typeof v === "string" && v !== "" && v !== "all" && !f.match(row, v)) return false; }
        else if (f.type === "multi") { if (Array.isArray(v) && v.length > 0 && !f.match(row, v)) return false; }
        else if (f.type === "toggle") { if (v === true && !f.match(row)) return false; }
        else {
          const r = v as { from?: string; to?: string } | undefined;
          if (r?.from || r?.to) {
            const d = f.getDate(row);
            const t = d ? new Date(d).getTime() : NaN;
            if (Number.isNaN(t)) return false;
            if (r.from && t < new Date(`${r.from}T00:00:00`).getTime()) return false;
            if (r.to && t > new Date(`${r.to}T23:59:59.999`).getTime()) return false;
          }
        }
      }
      return true;
    });
    const col = sort ? columns.find((c) => c.key === sort.key) : undefined;
    if (col?.sortValue && sort) {
      const get = col.sortValue;
      out = [...out].sort((a, b) => compare(get(a), get(b)) * (sort.dir === "asc" ? 1 : -1));
    }
    return out;
  }, [rows, search, filters, filterValues, sort, columns, searchText]);

  const pagination = usePagination(processed, initialPageSize);
  const { setPage } = pagination;
  useEffect(() => { setPage(1); }, [search, filterValues, sort, setPage]);

  const loading = rows === null && !error;
  const hasToolbar = Boolean(searchText) || filters.length > 0 || Boolean(toolbarExtras) || Boolean(viewsKey);
  const clear = () => { setSearch(""); setFilterValues({}); };

  function cycleSort(key: string) {
    setSort((s) => (!s || s.key !== key ? { key, dir: "asc" } : s.dir === "asc" ? { key, dir: "desc" } : null));
  }

  return (
    <section className={`dt-card ${collapsed ? "" : "open"} ${cards ? "as-cards" : ""}`} aria-label={title}>
      <div className="dt-head">
        <div className="dt-title">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="unstyled" className="dt-collapse" aria-expanded={!collapsed} aria-controls={`${uid}-body`} aria-label={`${collapsed ? "Expand" : "Collapse"} ${title}`} onClick={toggleCollapsed}>
                <IconChevronDown className="icon-svg" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{collapsed ? "Expand" : "Collapse"}</TooltipContent>
          </Tooltip>
          <h2>{title}</h2>
          {rows && <Badge variant="plain" className="dt-count tabular">{processed.length === rows.length ? rows.length : `${processed.length} / ${rows.length}`}</Badge>}
        </div>
        {headerActions && <div className="row-wrap">{headerActions}</div>}
      </div>

      <div id={`${uid}-body`} hidden={collapsed}>
        {hasToolbar && !collapsed && (
          <div className="dt-toolbar" role="search">
            {searchText && (
              <Label className="dt-search">
                <IconSearch className="icon-svg" />
                <span className="sr-only">Search {title}</span>
                <Input variant="bare" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={searchPlaceholder} />
              </Label>
            )}
            {filters.map((f) => {
              const id = `${uid}-${f.key}`;
              if (f.type === "select") {
                const v = typeof filterValues[f.key] === "string" ? (filterValues[f.key] as string) : "all";
                return (
                  <div className="dt-filter" key={f.key}>
                    <Label htmlFor={id}>{f.label}</Label>
                    <NativeSelect id={id} value={v} onChange={(e) => setFilter(f.key, e.target.value)}>
                      <NativeSelectOption value="all">{f.allLabel ?? "All"}</NativeSelectOption>
                      {f.options.map((o) => <NativeSelectOption key={o.value} value={o.value}>{o.label}</NativeSelectOption>)}
                    </NativeSelect>
                  </div>
                );
              }
              if (f.type === "multi") {
                const selected = Array.isArray(filterValues[f.key]) ? (filterValues[f.key] as string[]) : [];
                return (
                  <div className="dt-filter" key={f.key} role="group" aria-label={f.label}>
                    <span className="dt-filter-label">{f.label}</span>
                    <ToggleGroup type="multiple" variant="Sutra" className="dt-multi" value={selected} onValueChange={(next) => setFilter(f.key, f.options.map((o) => o.value).filter((v) => next.includes(v)))}>
                      {f.options.map((o) => <ToggleGroupItem key={o.value} value={o.value} className="dt-pill">{o.label}</ToggleGroupItem>)}
                    </ToggleGroup>
                  </div>
                );
              }
              if (f.type === "toggle") {
                const on = filterValues[f.key] === true;
                return <Toggle key={f.key} variant="Sutra" className="dt-pill" pressed={on} onPressedChange={(next) => setFilter(f.key, next)}>{f.label}</Toggle>;
              }
              const r = (filterValues[f.key] as { from?: string; to?: string } | undefined) ?? {};
              return (
                <div className="dt-filter" key={f.key} role="group" aria-label={f.label}>
                  <Label htmlFor={`${id}-from`}>{f.label}</Label>
                  <Input id={`${id}-from`} type="date" value={r.from ?? ""} max={r.to || undefined} onChange={(e) => setFilter(f.key, { ...r, from: e.target.value })} />
                  <Label htmlFor={`${id}-to`}>to</Label>
                  <Input id={`${id}-to`} type="date" value={r.to ?? ""} min={r.from || undefined} onChange={(e) => setFilter(f.key, { ...r, to: e.target.value })} />
                </div>
              );
            })}
            {cards && (
              <div className="dt-filter">
                <Label htmlFor={`${uid}-sort`}>Sort</Label>
                <NativeSelect id={`${uid}-sort`} value={sort ? `${sort.key}:${sort.dir}` : ""} onChange={(e) => { const [key, dir] = e.target.value.split(":"); setSort(key ? { key, dir: dir as "asc" | "desc" } : null); }}>
                  <NativeSelectOption value="">Default</NativeSelectOption>
                  {columns.filter((c) => c.sortValue).flatMap((c) => [<NativeSelectOption key={`${c.key}a`} value={`${c.key}:asc`}>{c.header} ↑</NativeSelectOption>, <NativeSelectOption key={`${c.key}d`} value={`${c.key}:desc`}>{c.header} ↓</NativeSelectOption>])}
                </NativeSelect>
              </div>
            )}
            {viewsKey && <SavedViewsMenu views={views} title={title} />}
            {toolbarExtras}
            {(search || activeFilterCount > 0) && <Button type="button" variant="unstyled" className="dt-clear" onClick={clear}><IconX className="icon-svg" style={{ height: 11, width: 11, marginRight: 3 }} />Clear filters</Button>}
          </div>
        )}

        {loading ? (
          <div className="dt-state" aria-busy="true" aria-live="polite"><TableSkeleton rows={5} cols={Math.min(columns.length, 6)} /></div>
        ) : error && rows === null ? (
          <div className="dt-state"><ErrorState message={error} onRetry={onRetry ?? (() => undefined)} /></div>
        ) : processed.length === 0 ? (
          <div className="dt-state">
            {rows && rows.length > 0 ? (
              <EmptyState icon={emptyIcon ?? <IconSearch className="icon-svg" />} title="No matches" body="Nothing matches the current search and filters." action={<Button variant="secondary" size="sm" onClick={clear}>Clear filters</Button>} />
            ) : (
              <EmptyState icon={emptyIcon ?? <IconSearch className="icon-svg" />} title={emptyTitle} body={emptyBody} />
            )}
          </div>
        ) : (
          <>
            {cards ? (
              <div className="card-grid">{pagination.pageItems.map((row) => <div key={rowKey(row)} className="card-cell">{renderCard!(row)}</div>)}</div>
            ) : (
              <Table variant="Sutra" containerClassName="table-wrap dt-wrap" className="dt-table">
                <TableHeader>
                  <TableRow>
                    {columns.map((c) => {
                      const sorted = sort?.key === c.key ? sort.dir : null;
                      return (
                        <TableHead key={c.key} data-col={c.key} scope="col" className={c.align === "right" ? "num" : undefined} style={c.width ? { width: c.width } : undefined} aria-sort={sorted ? (sorted === "asc" ? "ascending" : "descending") : undefined}>
                          {c.sortValue ? (
                            <Button type="button" variant="unstyled" className="dt-sort" onClick={() => cycleSort(c.key)} title={`Sort by ${c.header}`}>
                              {c.header}<span className="arrow" aria-hidden="true">{sorted === "asc" ? "▲" : sorted === "desc" ? "▼" : "↕"}</span>
                            </Button>
                          ) : c.header}
                        </TableHead>
                      );
                    })}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagination.pageItems.map((row) => (
                    <TableRow
                      key={rowKey(row)}
                      className={`${onRowClick ? "clickable" : ""} ${rowClassName?.(row) ?? ""}`}
                      onClick={onRowClick ? (e) => { if (!(e.target as HTMLElement).closest("a,button,input,select,[role='switch']")) onRowClick(row); } : undefined}
                    >
                      {columns.map((c) => <TableCell key={c.key} data-col={c.key} className={`${c.align === "right" ? "num" : ""} ${c.wrap ? "wrap" : ""}`.trim() || undefined}>{c.render(row)}</TableCell>)}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <div className="dt-foot"><Pagination {...pagination} /></div>
          </>
        )}
      </div>
    </section>
  );
}
