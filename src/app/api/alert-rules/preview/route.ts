import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { loadSeries, replayRule, resolveTargets, validateRuleInput, lookbackMinutes } from "@/lib/alert-rules";

export const runtime = "nodejs";
const MAX_SERVERS = 25;
const DAY_MS = 24 * 60 * 60_000;

/** Replays a (possibly unsaved) rule against the last 24 hours and returns the windows in which it would have fired. Read-only. */
export async function POST(request: NextRequest) {
  const authz = await authorize("checks:write"); if ("error" in authz) return authz.error;
  const parsed = validateRuleInput(await request.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const r = parsed.value;
  const spec = { condition: r.condition, durationMinutes: r.durationMinutes };
  const now = Date.now(), from = now - DAY_MS;
  const targets = await resolveTargets(db, { scopeKind: r.scope.kind, scopeTag: r.scope.kind === "tag" ? r.scope.tag : null, scopeServerId: r.scope.kind === "server" ? r.scope.serverId : null });
  const used = targets.slice(0, MAX_SERVERS);
  const servers = [];
  for (const server of used) {
    const { points } = await loadSeries(db, r.metric, server.id, from - (lookbackMinutes(spec) + 2) * 60_000, now + 60_000);
    const windows = replayRule(spec, points, from, now).map((w) => ({ start: new Date(w.startMs).toISOString(), end: new Date(w.endMs).toISOString(), peak: w.peak, ongoing: w.ongoing, minutes: Math.round((w.endMs - w.startMs) / 60_000) + 1 }));
    servers.push({ serverId: server.id, serverName: server.displayName, samples: points.length, windows });
  }
  return NextResponse.json({ from: new Date(from).toISOString(), to: new Date(now).toISOString(), targets: targets.length, truncated: targets.length > used.length, servers });
}
