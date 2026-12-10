import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { parseRange, validateWidget, type DashboardVar } from "@/lib/dashboards";
import { evaluateWidget } from "@/lib/dashboards-server";

export const runtime = "nodejs";
const MAX_PARAM = 12_000;

function json(raw: string | null): unknown { if (!raw || raw.length > MAX_PARAM) return null; try { return JSON.parse(raw); } catch { return null; } }

/**
 * Data for ONE widget (also used for live previews while editing, before anything is saved).
 *   GET /api/dashboards/data?widget=<json>&vars=<json declared variables>&values=<json {name: value}>&range=1h|6h|24h|7d
 * The widget is validated against the same schema as stored ones; only fixed, parameterised queries run.
 */
export async function GET(request: NextRequest) {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return failFrom(authz.error);
  const p = request.nextUrl.searchParams;
  const vars = json(p.get("vars")) ?? [];
  const widget = validateWidget(json(p.get("widget")), Array.isArray(vars) ? vars as DashboardVar[] : []);
  if (!widget.ok) return fail(widget.error, 400);
  const rawValues = json(p.get("values"));
  const values: Record<string, string> = Object.create(null);
  if (rawValues && typeof rawValues === "object" && !Array.isArray(rawValues)) {
    for (const [k, v] of Object.entries(rawValues)) if (/^[A-Za-z0-9_.-]{1,64}$/.test(k) && typeof v === "string" && v.length <= 64 && /^[0-9a-zA-Z_. :/-]*$/.test(v)) values[k] = v;
  }
  return ok(await evaluateWidget(widget.value, values, parseRange(p.get("range"))));
}
