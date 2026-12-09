import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { hashSecret } from "@/lib/agent-crypto";

export const runtime = "nodejs";

// Intentionally unauthenticated by session: the unguessable per-check token IS the credential (cron jobs cannot log in).
// Only the token's SHA-256 is stored. Per-IP rate limited so a wrong-token spray is cheap to reject; an unknown token is 404.
// Accepts GET or POST so `curl -fsS https://.../api/heartbeat/<token>` works from any crontab.
async function ping(request: NextRequest, params: Promise<{ token: string }>) {
  const { token } = await params;
  const limited = rateLimit(`heartbeat:${clientIp(request)}`, 120, 60_000);
  if (!limited.ok) return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } });
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(token)) return NextResponse.json({ error: "Unknown heartbeat." }, { status: 404 });

  const result = await db.query(
    `UPDATE checks SET last_ping_at = now()
     WHERE heartbeat_token_hash = $1 AND check_type = 'heartbeat' AND archived_at IS NULL AND enabled = true
     RETURNING id`,
    [hashSecret(token)],
  );
  if (result.rowCount !== 1) return NextResponse.json({ error: "Unknown heartbeat." }, { status: 404 });
  return NextResponse.json({ ok: true });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) { return ping(request, params); }
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) { return ping(request, params); }
