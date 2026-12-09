import { db } from "@/lib/db";

/** Public status pages. Everything returned by getPublicStatusPage() is safe for anonymous visitors:
 * only admin-chosen display names, state, uptime percentages and admin-flagged public incident updates. */

export const SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$/;
const RESERVED_SLUGS = new Set(["api", "admin", "login"]);

export type PublicItem = { name: string; status: "operational" | "down" | "unknown"; uptimePct30d: number | null; uptimePct90d: number | null };
export type PublicIncident = { name: string; state: "ongoing" | "resolved"; openedAt: string; resolvedAt: string | null; updates: Array<{ at: string; body: string }> };
export type PublicStatusPage = {
  title: string; description: string | null; overall: "operational" | "down" | "unknown" | "empty";
  items: PublicItem[]; incidents: PublicIncident[]; generatedAt: string;
};

export type PageInput = { slug: string; title: string; description: string | null; published: boolean; items: Array<{ checkId: string; displayName: string }> };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validates admin input for create/update. Returns a clean value or a user-facing error string. */
export function parsePageInput(body: unknown, opts: { requireSlug: boolean }): { value: Partial<PageInput> } | { error: string } {
  if (!body || typeof body !== "object") return { error: "Invalid request body." };
  const b = body as Record<string, unknown>;
  const out: Partial<PageInput> = {};
  if (b.slug !== undefined || opts.requireSlug) {
    const slug = typeof b.slug === "string" ? b.slug.trim().toLowerCase() : "";
    if (!SLUG_RE.test(slug)) return { error: "Slug must be 1-50 characters: lowercase letters, digits and hyphens, not starting or ending with a hyphen." };
    if (RESERVED_SLUGS.has(slug)) return { error: "That slug is reserved." };
    out.slug = slug;
  }
  if (b.title !== undefined || opts.requireSlug) {
    const title = typeof b.title === "string" ? b.title.trim() : "";
    if (title.length < 1 || title.length > 120) return { error: "Title must be 1-120 characters." };
    out.title = title;
  }
  if (b.description !== undefined) {
    if (b.description !== null && typeof b.description !== "string") return { error: "Description must be text." };
    const d = (b.description ?? "").toString().trim();
    if (d.length > 500) return { error: "Description must be at most 500 characters." };
    out.description = d || null;
  }
  if (b.published !== undefined) {
    if (typeof b.published !== "boolean") return { error: "Published must be true or false." };
    out.published = b.published;
  }
  if (b.items !== undefined || opts.requireSlug) {
    if (!Array.isArray(b.items) || b.items.length > 100) return { error: "Items must be a list of at most 100 checks." };
    const seen = new Set<string>();
    const items: PageInput["items"] = [];
    for (const raw of b.items) {
      const checkId = typeof raw?.checkId === "string" ? raw.checkId : "";
      const displayName = typeof raw?.displayName === "string" ? raw.displayName.trim() : "";
      if (!UUID_RE.test(checkId)) return { error: "Each item needs a valid check." };
      if (displayName.length < 1 || displayName.length > 120) return { error: "Each item needs a public display name (1-120 characters)." };
      if (seen.has(checkId)) return { error: "A check can only appear once on a page." };
      seen.add(checkId);
      items.push({ checkId, displayName });
    }
    out.items = items;
  }
  return { value: out };
}

export function overallOf(items: Array<{ status: string }>): PublicStatusPage["overall"] {
  if (items.length === 0) return "empty";
  if (items.some((i) => i.status === "down")) return "down";
  if (items.some((i) => i.status === "unknown")) return "unknown";
  return "operational";
}

const CACHE_MS = 30_000;
const MAX_CACHE = 200;
const cache = new Map<string, { at: number; page: PublicStatusPage | null }>();
const inflight = new Map<string, Promise<PublicStatusPage | null>>();

async function build(slug: string): Promise<PublicStatusPage | null> {
  const page = await db.query(`SELECT id, title, description FROM status_pages WHERE slug = $1 AND published = true`, [slug]);
  if (page.rowCount !== 1) return null;
  const { id, title, description } = page.rows[0] as { id: string; title: string; description: string | null };

  const items = await db.query(
    `WITH it AS (
       SELECT i.check_id, i.display_name, i.position FROM status_page_items i
       JOIN checks c ON c.id = i.check_id AND c.archived_at IS NULL AND c.enabled = true
       WHERE i.page_id = $1
     ),
     up AS (
       SELECT h.check_id,
         sum(h.ok_count) FILTER (WHERE h.bucket > now() - interval '30 days')::float8 * 100
           / NULLIF(sum(h.ok_count + h.fail_count + h.unknown_count) FILTER (WHERE h.bucket > now() - interval '30 days'), 0)::float8 AS p30,
         sum(h.ok_count)::float8 * 100 / NULLIF(sum(h.ok_count + h.fail_count + h.unknown_count), 0)::float8 AS p90
       FROM check_result_hourly h JOIN it ON it.check_id = h.check_id
       WHERE h.bucket > now() - interval '90 days'
       GROUP BY h.check_id
     )
     SELECT it.display_name AS name, up.p30, up.p90,
            (SELECT status FROM check_results r WHERE r.check_id = it.check_id ORDER BY received_at DESC LIMIT 1) AS latest
     FROM it LEFT JOIN up ON up.check_id = it.check_id
     ORDER BY it.position ASC, it.display_name ASC`,
    [id],
  );
  const publicItems: PublicItem[] = (items.rows as Array<{ name: string; p30: number | null; p90: number | null; latest: string | null }>).map((r) => ({
    name: r.name,
    status: r.latest === "ok" ? "operational" : r.latest === "fail" ? "down" : "unknown",
    uptimePct30d: r.p30, uptimePct90d: r.p90,
  }));

  const inc = await db.query(
    `SELECT i.id, pi.display_name AS name, i.status, i.opened_at AS "openedAt", i.resolved_at AS "resolvedAt"
     FROM incidents i JOIN status_page_items pi ON pi.check_id = i.check_id AND pi.page_id = $1
     WHERE i.opened_at > now() - interval '14 days' OR i.status <> 'resolved'
     ORDER BY i.opened_at DESC LIMIT 20`,
    [id],
  );
  const ids = (inc.rows as Array<{ id: string }>).map((r) => r.id);
  const upd = ids.length
    ? await db.query(`SELECT incident_id AS "incidentId", body, created_at AS "at" FROM incident_updates WHERE is_public = true AND incident_id = ANY($1::uuid[]) ORDER BY created_at ASC`, [ids])
    : { rows: [] as Array<{ incidentId: string; body: string; at: Date }> };
  const incidents: PublicIncident[] = (inc.rows as Array<{ id: string; name: string; status: string; openedAt: Date; resolvedAt: Date | null }>).map((r) => ({
    name: r.name,
    state: r.status === "resolved" ? "resolved" : "ongoing",
    openedAt: new Date(r.openedAt).toISOString(),
    resolvedAt: r.resolvedAt ? new Date(r.resolvedAt).toISOString() : null,
    updates: (upd.rows as Array<{ incidentId: string; body: string; at: Date }>).filter((u) => u.incidentId === r.id).map((u) => ({ at: new Date(u.at).toISOString(), body: u.body })),
  }));

  return { title, description, overall: overallOf(publicItems), items: publicItems, incidents, generatedAt: new Date().toISOString() };
}

/** Cached (30 s) with single-flight per slug, so DB load is bounded however much anonymous traffic arrives. Throws on DB failure
 * only when there is nothing stale to serve. null = no such published page. */
export async function getPublicStatusPage(slug: string): Promise<PublicStatusPage | null> {
  if (!SLUG_RE.test(slug)) return null;
  const hit = cache.get(slug);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.page;
  let p = inflight.get(slug);
  if (!p) { p = build(slug).finally(() => inflight.delete(slug)); inflight.set(slug, p); }
  try {
    const page = await p;
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
    cache.set(slug, { at: Date.now(), page });
    return page;
  } catch (error) {
    console.error("status page query failed", error instanceof Error ? error.message : error);
    if (hit) return hit.page; // stale beats an error page (generatedAt dates it)
    throw error;
  }
}

/** Admin edits take effect immediately for this web instance. */
export function invalidateStatusPageCache(slug?: string) { if (slug) cache.delete(slug); else cache.clear(); }

/** Inserts items in order; false if any check id does not exist. */
export async function insertItems(client: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> }, pageId: string, items: Array<{ checkId: string; displayName: string }>): Promise<boolean> {
  for (const [position, item] of items.entries()) {
    const r = await client.query(
      `INSERT INTO status_page_items (page_id, check_id, display_name, position) SELECT $1, c.id, $3, $4 FROM checks c WHERE c.id = $2`,
      [pageId, item.checkId, item.displayName, position],
    );
    if (r.rowCount !== 1) return false;
  }
  return true;
}
