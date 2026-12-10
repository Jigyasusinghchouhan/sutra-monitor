import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { hashSecret } from "@/lib/agent-crypto";
import { isUuid } from "@/lib/notification-channels";
import { getSchedule, loadOverrides } from "@/lib/on-call-store";
import { buildIcal } from "@/lib/on-call-ical";
import { onCallTimeline } from "../../../../../../apps/worker/src/on-call-rotation";

export const runtime = "nodejs";
const DAY = 86_400_000;

// Intentionally not session-authorized: calendar apps cannot log in, so the unguessable per-schedule token (?token=, only its SHA-256 is
// stored) is the credential. Per-IP rate limited; a wrong or missing token and an unknown schedule look identical (404).
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const limited = rateLimit(`oncall-ical:${clientIp(request)}`, 60, 60_000);
  if (!limited.ok) return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } });
  const { id } = await params;
  const token = request.nextUrl.searchParams.get("token") ?? "";
  const notFound = () => NextResponse.json({ error: "Unknown schedule." }, { status: 404 });
  if (!isUuid(id) || !/^[A-Za-z0-9_-]{20,128}$/.test(token)) return notFound();
  const schedule = await getSchedule(id);
  if (!schedule?.icalTokenHash) return notFound();
  const a = Buffer.from(schedule.icalTokenHash);
  const b = Buffer.from(hashSecret(token));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return notFound();
  const now = new Date();
  const from = new Date(now.getTime() - 7 * DAY);
  const to = new Date(now.getTime() + 90 * DAY);
  const overrides = await loadOverrides(id, from, to);
  const people = await db.query("SELECT id, email FROM admins WHERE id = ANY($1::uuid[])", [[...new Set([...schedule.participants, ...overrides.map((o) => o.userId)])]]);
  const emailOf = new Map(people.rows.map((p) => [String(p.id), String(p.email)]));
  const segments = onCallTimeline(schedule, overrides, from, to).map((s) => ({ ...s, userName: emailOf.get(s.userId) ?? "Unknown user" }));
  return new NextResponse(buildIcal(schedule, segments, now), {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="on-call.ics"', "Cache-Control": "private, no-store" },
  });
}
