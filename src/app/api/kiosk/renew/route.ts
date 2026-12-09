import { NextRequest, NextResponse } from "next/server";
import { adminForKioskKey, KIOSK_COOKIE, KIOSK_SESSION_HOURS } from "@/lib/kiosk";
import { sessionCookie, sessionCookieOptions, startSession } from "@/lib/auth";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * GET /api/kiosk/renew — used by /tv when the wall's session has ended. If this browser holds a live kiosk key
 * (httpOnly cookie set by /api/kiosk/enter) it gets a fresh read-only session and goes back to /tv; otherwise (no
 * cookie, or the key was revoked) it goes to the login page and the stale cookie is cleared.
 */
export async function GET(request: NextRequest) {
  const base = process.env.NEXT_PUBLIC_APP_URL ?? request.nextUrl.origin;
  const key = request.cookies.get(KIOSK_COOKIE)?.value;
  const limited = rateLimit(`kiosk-renew:${clientIp(request)}`, 30, 5 * 60_000);
  const adminId = key && limited.ok ? await adminForKioskKey(key) : null;
  if (!adminId) {
    const response = NextResponse.redirect(new URL("/login", base));
    if (key) response.cookies.set(KIOSK_COOKIE, "", { ...sessionCookieOptions(0), maxAge: 0 });
    return response;
  }
  const session = await startSession(adminId, KIOSK_SESSION_HOURS);
  const response = NextResponse.redirect(new URL("/tv", base));
  response.cookies.set(sessionCookie, session.token, sessionCookieOptions(session.maxAgeSeconds));
  return response;
}
