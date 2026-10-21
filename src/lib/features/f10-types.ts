// F10 saved views: shared types (client, API route and tests). Structurally identical to DataTable's
// FilterValues / Sort so a ViewState can be applied to a DataTable without casts.

export type ViewDateRange = { from?: string; to?: string };
export type ViewFilterValue = string | string[] | boolean | ViewDateRange;
export type ViewFilters = Record<string, ViewFilterValue | undefined>;
export type ViewSort = { key: string; dir: "asc" | "desc" } | null;

/** What a view remembers about a DataTable. `sort` omitted (presets) = keep the table's current sort. */
export type ViewState = {
  search: string;
  filters: ViewFilters;
  sort?: ViewSort;
};

/** A row of saved_views as the API returns it. */
export type SavedViewDto = {
  id: string;
  tableKey: string;
  name: string;
  state: ViewState;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

/** A built-in, read-only view shipped with the app. */
export type ViewPreset = { id: string; name: string; state: ViewState };

export type SavedViewCreateBody = { table: string; name: string; state: ViewState; isDefault?: boolean };
export type SavedViewPatchBody = { name?: string; state?: ViewState; isDefault?: boolean };
