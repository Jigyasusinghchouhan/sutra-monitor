import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * CSRF defence for the cookie-authenticated API. A state-changing request (POST/PUT/PATCH/DELETE) must
 * come from this app's own origin: browsers always attach an honest Origin (or Sec-Fetch-Site) header
 * to cross-site requests and scripts cannot forge it. SameSite=Lax is the second line of defence.
 *
 * Exempt: /api/agent/* and /api/probe/* (bearer-token machine API, no cookies involved, so there is nothing to forge)
 * and /api/status (public, read-only).
 */
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function allowedHosts(request: NextRequest): Set<string> {
  const hosts = new Set<string>();
  const app = process.env.NEXT_PUBLIC_APP_URL;
  if (app) { try { hosts.add(new URL(app).host); } catch { /* ignore malformed */ } }
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (host) hosts.add(host);
  return hosts;
}

export function proxy(request: NextRequest) {
  if (!UNSAFE.has(request.method)) return NextResponse.next();
  const path = request.nextUrl.pathname;
  if (path.startsWith("/api/agent/") || path.startsWith("/api/probe/") || path.startsWith("/api/inbound/")) return NextResponse.next(); // inbound/* = token-in-URL webhooks, no cookies

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "same-origin") return NextResponse.next();
  if (fetchSite === "cross-site" || fetchSite === "same-site") return forbidden("cross-site request");

  const origin = request.headers.get("origin");
  if (origin) {
    try { if (allowedHosts(request).has(new URL(origin).host)) return NextResponse.next(); } catch { /* fall through */ }
    return forbidden("origin not allowed");
  }
  // No Origin and no Sec-Fetch-Site: not a browser form/fetch (curl, scripts). Fine without a session cookie
  // (the route will 401); with a session cookie it could be a stripped-header forgery, so refuse.
  if (request.cookies.has("monitor_session")) return forbidden("missing origin");
  return NextResponse.next();
}

function forbidden(reason: string) {
  return NextResponse.json({ error: "Forbidden", reason }, { status: 403 });
}

export const config = { matcher: "/api/:path*" };
