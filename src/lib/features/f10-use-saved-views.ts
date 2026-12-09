"use client";

// F10 saved views: the per-table controller DataTable owns (always mounted, unlike the toolbar, which unmounts
// while the table is collapsed — so the default view is applied exactly once per mount, never on re-expand).
import { useCallback, useEffect, useRef, useState } from "react";
import { savedViewsApi } from "./f10-api";
import type { SavedViewDto, SavedViewPatchBody, ViewPreset, ViewState } from "./f10-types";
import { compactFilters, presetsFor, resolveViewState, serializeViewState, sortSavedViews, type TableViewKeys, type TableViewState } from "./f10-views";

export type SavedViewsController = {
  /** undefined = saved views are off for this table (DataTable without `viewsKey`). */
  tableKey: string | undefined;
  /** The table's live search/filters/sort. */
  current: TableViewState;
  /** The table's state at mount (search/filters empty, the table's defaultSort) — "Reset" target. */
  initial: TableViewState;
  presets: ViewPreset[];
  /** null while loading (or when disabled). */
  views: SavedViewDto[] | null;
  error: string | null;
  apply: (state: ViewState) => void;
  reset: () => void;
  save: (name: string, isDefault: boolean) => Promise<SavedViewDto>;
  update: (id: string, patch: SavedViewPatchBody) => Promise<SavedViewDto>;
  remove: (id: string) => Promise<void>;
  reload: () => Promise<void>;
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Could not load saved views.");

/** The savable form of the live table state (sort always included, "off" filters dropped). */
export function toSavableState(current: TableViewState): ViewState {
  return { search: current.search, filters: compactFilters(current.filters), sort: current.sort };
}

/**
 * @param tableKey  DataTable `viewsKey`; undefined disables everything (no request is made).
 * @param current   the table's live state.
 * @param onApply   sets search, filters and sort on the table in one go.
 * @param keys      the table's filter keys / sortable column keys (stale saved keys are dropped on apply).
 */
export function useSavedViews(tableKey: string | undefined, current: TableViewState, onApply: (next: TableViewState) => void, keys: TableViewKeys): SavedViewsController {
  const [views, setViews] = useState<SavedViewDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [initial] = useState<TableViewState>(current);

  // Latest props for async callbacks (updated after every render, never read during render).
  const latest = useRef({ current, onApply, keys });
  useEffect(() => { latest.current = { current, onApply, keys }; });

  const apply = useCallback((state: ViewState) => {
    const l = latest.current;
    l.onApply(resolveViewState(state, l.current, l.keys));
  }, []);
  const reset = useCallback(() => { apply(initial); }, [apply, initial]);

  const reload = useCallback(async () => {
    if (!tableKey) return;
    try { setViews(sortSavedViews(await savedViewsApi.list(tableKey))); setError(null); }
    catch (e) { setError(errorText(e)); }
  }, [tableKey]);

  // Load on mount / table change and apply the user's default view once — unless the user already
  // changed the table while the list was loading.
  useEffect(() => {
    if (!tableKey) return;
    let cancelled = false;
    const atMount = serializeViewState(latest.current.current);
    savedViewsApi.list(tableKey).then((list) => {
      if (cancelled) return;
      setViews(sortSavedViews(list));
      setError(null);
      const def = list.find((v) => v.isDefault);
      if (def && serializeViewState(latest.current.current) === atMount) apply(def.state);
    }).catch((e: unknown) => { if (!cancelled) setError(errorText(e)); });
    return () => { cancelled = true; };
  }, [tableKey, apply]);

  const save = useCallback(async (name: string, isDefault: boolean) => {
    if (!tableKey) throw new Error("Saved views are not enabled for this table.");
    const view = await savedViewsApi.create({ table: tableKey, name, state: toSavableState(latest.current.current), isDefault });
    await reload();
    return view;
  }, [tableKey, reload]);

  const update = useCallback(async (id: string, patch: SavedViewPatchBody) => {
    const view = await savedViewsApi.update(id, patch);
    await reload();
    return view;
  }, [reload]);

  const remove = useCallback(async (id: string) => {
    await savedViewsApi.remove(id);
    await reload();
  }, [reload]);

  return { tableKey, current, initial, presets: presetsFor(tableKey), views, error, apply, reset, save, update, remove, reload };
}
