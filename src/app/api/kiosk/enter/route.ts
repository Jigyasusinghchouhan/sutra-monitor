import { NextRequest, NextResponse } from "next/server";
import { adminForKioskKey, KIOSK_COOKIE, KIOSK_COOKIE_DAYS, KIOSK_SESSION_HOURS } from "@/lib/kiosk";
import { sessionCookie, sessionCookieOptions, startSession } from "@/lib/auth";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * GET /api/kiosk/enter?key=… — signs a wall display in as its read-only kiosk account and redirects to /tv.
 * The key travels in the URL so it can be a bookmark; it is a bearer secret for READ-ONLY monitoring data and is
 * revocable (Configuration → Users → TV kiosk). It is also kept in an httpOnly cookie so /tv can renew its own session
 * (see /api/kiosk/renew). A wrong key gets the same answer as a missing one.
 */
export async function GET(request: NextRequest) {
  const limited = rateLimit(`kiosk:${clientIp(request)}`, 20, 5 * 60_000);
  if (!limited.ok) return NextResponse.json({ error: "Too many attempts." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } });

  const key = request.nextUrl.searchParams.get("key") ?? "";
  const adminId = await adminForKioskKey(key);
  if (!adminId) return NextResponse.json({ error: "Invalid or revoked kiosk key." }, { status: 401 });

  const session = await startSession(adminId, KIOSK_SESSION_HOURS);
  const base = process.env.NEXT_PUBLIC_APP_URL ?? request.nextUrl.origin;
  const response = NextResponse.redirect(new URL("/tv", base));
  response.cookies.set(sessionCookie, session.token, sessionCookieOptions(session.maxAgeSeconds));
  response.cookies.set(KIOSK_COOKIE, key, sessionCookieOptions(KIOSK_COOKIE_DAYS * 86400));
  return response;
}
