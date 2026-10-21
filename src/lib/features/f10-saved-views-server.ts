// F10 saved views: server-side helpers for /api/saved-views. Every query is scoped to the caller's admin_id,
// so another user's view is indistinguishable from a missing one (404).
import type { PoolClient } from "pg";
import { db } from "@/lib/db";
import type { SavedViewDto } from "./f10-types";
import { parseViewState } from "./f10-views";

export const SAVED_VIEW_COLUMNS = "id, table_key, name, state, is_default, created_at, updated_at";

export type SavedViewRow = { id: string; table_key: string; name: string; state: unknown; is_default: boolean; created_at: Date | string; updated_at: Date | string };

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

export function toSavedViewDto(row: SavedViewRow): SavedViewDto {
  const parsed = parseViewState(row.state);
  return {
    id: row.id,
    tableKey: row.table_key,
    name: row.name,
    // A row written by an older/foreign client that no longer parses degrades to "no filters" instead of failing the list.
    state: parsed.ok ? parsed.value : { search: "", filters: {} },
    isDefault: row.is_default,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** A request error carrying its HTTP status, thrown inside a transaction to roll it back. */
export class SavedViewError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.name = "SavedViewError"; this.status = status; }
}

export async function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Maps a unique violation on saved_views to a user-facing 409; null for anything else. */
export function uniqueViolationMessage(error: unknown): string | null {
  const e = error as { code?: string; constraint?: string } | null;
  if (!e || e.code !== "23505") return null;
  if (e.constraint === "saved_views_one_default_idx") return "Another default view was set at the same time. Try again.";
  return "You already have a view with this name.";
}

/** Clears every other default of this user's table (call inside the same transaction that sets the new one). */
export async function clearOtherDefaults(client: PoolClient, adminId: string, tableKey: string, exceptId: string | null) {
  await client.query(
    `UPDATE saved_views SET is_default = false, updated_at = now()
     WHERE admin_id = $1 AND table_key = $2 AND is_default AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [adminId, tableKey, exceptId],
  );
}
