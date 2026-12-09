import { NextResponse } from "next/server";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getPublicStatusPage } from "@/lib/status-pages";

export const runtime = "nodejs";

// Intentionally unauthenticated (public status page JSON). Same hardening as /api/status: per-IP rate limit,
// in-process 30 s cache with single-flight, admin-chosen display names only, never internal IDs or hostnames.
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const limited = rateLimit(`status-page:${clientIp(request)}`, 60, 60_000);
  if (!limited.ok) return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } });
  const { slug } = await params;
  try {
    const page = await getPublicStatusPage(slug);
    if (!page) return NextResponse.json({ error: "Not found." }, { status: 404, headers: { "Cache-Control": "public, max-age=30" } });
    return NextResponse.json(page, { headers: { "Cache-Control": "public, max-age=15, stale-while-revalidate=30" } });
  } catch {
    return NextResponse.json({ error: "Status temporarily unavailable." }, { status: 503 });
  }
}
