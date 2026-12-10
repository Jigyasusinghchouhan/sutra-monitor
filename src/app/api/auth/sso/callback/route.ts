import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { sessionCookie, sessionCookieOptions, startSession } from "@/lib/auth";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { decryptSecret } from "@/lib/secrets";
import { clientSecretOf, discover, exchangeCode, getActiveSso, getJwks, redirectUri } from "@/lib/oidc";
import { peekKid, sha256Hex, SSO_BROWSER_COOKIE, verifyIdToken, type VerifyResult } from "@/lib/oidc-core";
import { provisionSsoUser } from "@/lib/sso-provision";

export const runtime = "nodejs";
const BROWSER_COOKIE = SSO_BROWSER_COOKIE;

/** Step 2: validate state + browser binding, exchange the code (PKCE), verify the ID token strictly, provision, start a session. */
export async function GET(request: NextRequest) {
  const base = redirectUri() ? new URL(redirectUri() as string).origin : request.nextUrl.origin;
  const done = (path: string) => {
    const r = NextResponse.redirect(new URL(path, base), 302);
    r.cookies.set(BROWSER_COOKIE, "", { path: "/api/auth/sso", maxAge: 0 });
    return r;
  };
  const failed = async (reason: string, code: string, detail: Record<string, unknown> = {}) => {
    await logAudit({ actorId: null, action: "auth.sso_failed", targetType: "sso", detail: { reason, ...detail } }).catch((e) => console.error("[sso] audit failed", e));
    return done(`/login?sso_error=${code}`);
  };

  if (!rateLimit(`sso-cb:${clientIp(request)}`, 20, 60_000).ok) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  const cfg = await getActiveSso();
  if (!cfg) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const params = request.nextUrl.searchParams;
  const state = params.get("state") ?? "";
  const code = params.get("code") ?? "";
  const browser = request.cookies.get(BROWSER_COOKIE)?.value ?? "";
  if (!state || state.length > 200 || !browser) return failed("missing_state_or_cookie", "failed");

  // Single use: the row is consumed whether or not the rest succeeds, so a state can never be replayed.
  const row = (await db.query(
    `DELETE FROM sso_auth_requests WHERE state_hash = $1 AND expires_at > now() RETURNING nonce, code_verifier_ciphertext, browser_hash`,
    [sha256Hex(state)],
  )).rows[0];
  if (!row) return failed("unknown_or_expired_state", "expired");
  if (row.browser_hash !== sha256Hex(browser)) return failed("browser_mismatch", "failed");

  const idpError = params.get("error");
  if (idpError) return failed("idp_error", "denied", { idpError: idpError.slice(0, 60) });
  if (!code || code.length > 2048) return failed("missing_code", "failed");

  const callback = redirectUri();
  if (!callback) return failed("app_url_not_configured", "not_configured");
  try {
    const discovery = await discover(cfg.issuerUrl);
    const verifier = decryptSecret(row.code_verifier_ciphertext) ?? "";
    const idToken = await exchangeCode(discovery, { clientId: cfg.clientId, clientSecret: clientSecretOf(cfg), redirectUri: callback, code, verifier });
    const check = async (refresh: boolean): Promise<VerifyResult> =>
      verifyIdToken(idToken, { keys: await getJwks(discovery.jwksUri, refresh), issuer: cfg.issuerUrl, clientId: cfg.clientId, nonce: row.nonce });
    let result = await check(false);
    if (!result.ok && result.error === "no_matching_key" && peekKid(idToken)) result = await check(true); // key rotation
    if (!result.ok) return failed("token_invalid", "failed", { error: result.error });

    const user = await provisionSsoUser(result.claims, cfg);
    if (!user.ok) return failed(user.reason, user.reason === "domain_not_allowed" ? "domain" : user.reason === "account_disabled" ? "disabled" : user.reason === "link_needs_verified_email" ? "link" : "failed", { email: typeof result.claims.email === "string" ? result.claims.email.slice(0, 120) : null });

    const session = await startSession(user.adminId);
    await logAudit({ actorId: user.adminId, action: "auth.sso_login", targetType: "admin", targetId: user.adminId, detail: { issuer: cfg.issuerUrl, provider: cfg.provider, created: user.created, linked: user.linked } });
    const response = done("/");
    response.cookies.set(sessionCookie, session.token, sessionCookieOptions(session.maxAgeSeconds));
    return response;
  } catch (e) {
    console.error("[sso] callback error", e instanceof Error ? e.message : e);
    return failed("exception", "failed", { message: e instanceof Error ? e.message.slice(0, 200) : "error" });
  }
}
