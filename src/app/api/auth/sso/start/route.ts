import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { encryptSecret } from "@/lib/secrets";
import { authorizationUrl, discover, getActiveSso, redirectUri } from "@/lib/oidc";
import { pkceChallenge, randomUrlToken, sha256Hex, SSO_BROWSER_COOKIE } from "@/lib/oidc-core";

export const runtime = "nodejs";

const fail = (request: NextRequest, code: string) => NextResponse.redirect(new URL(`/login?sso_error=${code}`, request.url), 302);

/** Step 1: store state/nonce/PKCE verifier (state hashed, verifier encrypted, bound to this browser), then redirect to the IdP. */
export async function GET(request: NextRequest) {
  const ip = clientIp(request);
  if (!rateLimit(`sso-start:${ip}`, 20, 60_000).ok) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  const cfg = await getActiveSso();
  if (!cfg) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const callback = redirectUri();
  if (!callback) {
    console.error("[sso] NEXT_PUBLIC_APP_URL is not set; cannot build the redirect URI");
    await logAudit({ actorId: null, action: "auth.sso_failed", targetType: "sso", detail: { reason: "app_url_not_configured" } }).catch(() => undefined);
    return fail(request, "not_configured");
  }
  let discovery;
  try { discovery = await discover(cfg.issuerUrl); } catch (e) {
    console.error("[sso] discovery failed", e instanceof Error ? e.message : e);
    await logAudit({ actorId: null, action: "auth.sso_failed", targetType: "sso", detail: { reason: "idp_unreachable", message: e instanceof Error ? e.message.slice(0, 200) : "error" } }).catch(() => undefined);
    return fail(request, "idp_unreachable");
  }
  const state = randomUrlToken(); const nonce = randomUrlToken(); const verifier = randomUrlToken(48); const browser = randomUrlToken();
  await db.query("DELETE FROM sso_auth_requests WHERE expires_at < now()");
  await db.query(
    `INSERT INTO sso_auth_requests (state_hash, nonce, code_verifier_ciphertext, browser_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`,
    [sha256Hex(state), nonce, encryptSecret(verifier), sha256Hex(browser)],
  );
  const response = NextResponse.redirect(authorizationUrl(discovery, { clientId: cfg.clientId, redirectUri: callback, state, nonce, challenge: pkceChallenge(verifier) }), 302);
  response.cookies.set(SSO_BROWSER_COOKIE, browser, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/auth/sso", maxAge: 600 });
  return response;
}
