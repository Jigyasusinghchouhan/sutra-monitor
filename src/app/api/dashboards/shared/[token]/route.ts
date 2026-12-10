import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { fail, ok } from "@/lib/api-response";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { parseRange } from "@/lib/dashboards";
import { evaluateWidget, loadOptions, type DashboardRow } from "@/lib/dashboards-server";
import { shareKey, verifyShareToken, parseShareToken } from "@/lib/dashboard-token";

export const runtime = "nodejs";

/**
 * Public, read-only view of a dashboard through its signed link (the HMAC token is the credential; revoking rotates the
 * stored nonce). Rate-limited per IP; an invalid or revoked token is a plain 404.
 *   GET /api/dashboards/shared/[token]                         → { dashboard, options } (definition only)
 *   GET /api/dashboards/shared/[token]?widget=<id>&range=&values=<json> → widget data (only widgets that are in the stored definition)
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const limited = rateLimit(`dash-share:${clientIp(request)}`, 240, 60_000);
  if (!limited.ok) return fail("Too many requests.", 429, { retryAfterSec: limited.retryAfterSec });
  const { token } = await params;
  const parsed = parseShareToken(token);
  if (!parsed) return fail("Dashboard not found.", 404);
  const r = await db.query(`SELECT d.id, d.name, d.description, d.definition, d.share_nonce AS nonce, d.updated_at AS "updatedAt" FROM dashboards d WHERE d.id = $1`, [parsed.id]);
  const row = r.rows[0] as (Pick<DashboardRow, "id" | "name" | "description" | "definition" | "updatedAt"> & { nonce: string | null }) | undefined;
  if (!row || !verifyShareToken(token, row.nonce, shareKey())) return fail("Dashboard not found.", 404);

  const p = request.nextUrl.searchParams;
  const widgetId = p.get("widget");
  if (widgetId) {
    const widget = row.definition.widgets.find((w) => w.id === widgetId);
    if (!widget) return fail("Widget not found.", 404);
    const values: Record<string, string> = Object.create(null);
    try {
      const raw = JSON.parse(p.get("values") ?? "{}");
      if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw)) if (/^[A-Za-z0-9_.-]{1,64}$/.test(k) && typeof v === "string" && v.length <= 64 && /^[0-9a-zA-Z_. :/-]*$/.test(v)) values[k] = v;
    } catch { return fail("values must be JSON.", 400); }
    return ok(await evaluateWidget(widget, values, parseRange(p.get("range"))));
  }
  const options = row.definition.vars.length ? await loadOptions(async () => []) : { servers: [], tags: [], checks: [], metricNames: [] };
  return ok({ dashboard: { id: row.id, name: row.name, description: row.description, definition: row.definition, updatedAt: row.updatedAt }, options });
}
