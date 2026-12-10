// Pure OpenID Connect helpers (no network, no database): PKCE, strict ID-token verification with node:crypto, provider presets,
// SSO configuration validation. Kept dependency-free on purpose: the only algorithms accepted are RS256 and ES256, so the usual
// JWT pitfalls (alg=none, HS256 with the public key as secret) are structurally impossible.
import { createHash, createPublicKey, randomBytes, verify as cryptoVerify } from "node:crypto";
import { validateTargetUrl } from "../../apps/worker/src/net-guard";

export type SsoProvider = "google" | "microsoft" | "okta" | "keycloak" | "custom";
export const SSO_PROVIDERS: readonly SsoProvider[] = ["google", "microsoft", "okta", "keycloak", "custom"];

export const PROVIDER_PRESETS: Record<SsoProvider, { label: string; issuerHint: string }> = {
  google: { label: "Google", issuerHint: "https://accounts.google.com" },
  microsoft: { label: "Microsoft Entra ID", issuerHint: "https://login.microsoftonline.com/<tenant-id>/v2.0" },
  okta: { label: "Okta", issuerHint: "https://<your-org>.okta.com (or .../oauth2/default)" },
  keycloak: { label: "Keycloak", issuerHint: "https://<host>/realms/<realm>" },
  custom: { label: "OpenID Connect", issuerHint: "https://idp.example.com" },
};

export const randomUrlToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

// ---- ID token verification -------------------------------------------------------------------------------------------

export type Jwk = { kty?: string; kid?: string; use?: string; alg?: string; crv?: string; n?: string; e?: string; x?: string; y?: string };
export type IdTokenClaims = {
  iss: string; sub: string; aud: string | string[]; exp: number; iat?: number; nbf?: number; nonce?: string; azp?: string;
  email?: string; email_verified?: boolean | string; name?: string; [claim: string]: unknown;
};
export type VerifyResult = { ok: true; claims: IdTokenClaims } | { ok: false; error: string };

const ALGS = new Set(["RS256", "ES256"]);
const decodeJson = (part: string): Record<string, unknown> | null => {
  try { const v = JSON.parse(Buffer.from(part, "base64url").toString("utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
};

/** Reads the unverified header so the caller can pick/refresh the right JWKS key. Never trust anything else before verification. */
export function peekKid(token: string): string | null {
  const header = decodeJson(token.split(".")[0] ?? "");
  return typeof header?.kid === "string" ? header.kid : null;
}

export function verifyIdToken(
  token: string,
  opts: { keys: Jwk[]; issuer: string; clientId: string; nonce: string; now?: number; leewaySeconds?: number },
): VerifyResult {
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const leeway = opts.leewaySeconds ?? 60;
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 16_384) return { ok: false, error: "malformed_token" };
  const header = decodeJson(parts[0]);
  const payload = decodeJson(parts[1]);
  if (!header || !payload) return { ok: false, error: "malformed_token" };
  const alg = header.alg;
  if (typeof alg !== "string" || !ALGS.has(alg)) return { ok: false, error: "unsupported_alg" };

  const kid = typeof header.kid === "string" ? header.kid : null;
  const wantKty = alg === "RS256" ? "RSA" : "EC";
  const candidates = opts.keys.filter((k) => k.kty === wantKty && (k.use === undefined || k.use === "sig") && (k.alg === undefined || k.alg === alg) && (kid ? k.kid === kid : true));
  if (candidates.length === 0 || (!kid && candidates.length > 1)) return { ok: false, error: "no_matching_key" };
  const jwk = candidates[0];
  if (alg === "RS256" && (!jwk.n || Buffer.from(jwk.n, "base64url").length < 256)) return { ok: false, error: "weak_key" }; // < 2048 bits
  if (alg === "ES256" && jwk.crv !== "P-256") return { ok: false, error: "unsupported_curve" };

  let valid = false;
  try {
    const key = createPublicKey({ key: jwk as never, format: "jwk" });
    valid = cryptoVerify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key, Buffer.from(parts[2], "base64url"));
  } catch { return { ok: false, error: "bad_key" }; }
  if (!valid) return { ok: false, error: "bad_signature" };

  const c = payload as IdTokenClaims;
  if (c.iss !== opts.issuer) return { ok: false, error: "bad_issuer" };
  const aud = Array.isArray(c.aud) ? c.aud : typeof c.aud === "string" ? [c.aud] : [];
  if (!aud.includes(opts.clientId)) return { ok: false, error: "bad_audience" };
  if (aud.length > 1 && c.azp !== opts.clientId) return { ok: false, error: "bad_authorized_party" };
  if (c.azp !== undefined && c.azp !== opts.clientId) return { ok: false, error: "bad_authorized_party" };
  if (typeof c.exp !== "number" || c.exp + leeway <= now) return { ok: false, error: "expired" };
  if (c.nbf !== undefined && (typeof c.nbf !== "number" || c.nbf - leeway > now)) return { ok: false, error: "not_yet_valid" };
  if (c.iat !== undefined && (typeof c.iat !== "number" || c.iat - leeway > now)) return { ok: false, error: "issued_in_future" };
  if (typeof c.nonce !== "string" || c.nonce !== opts.nonce) return { ok: false, error: "bad_nonce" };
  if (typeof c.sub !== "string" || !c.sub || c.sub.length > 255) return { ok: false, error: "missing_subject" };
  return { ok: true, claims: c };
}

// ---- Account rules -----------------------------------------------------------------------------------------------------

/** `email_verified` from the IdP: true / false / absent (Entra omits it). Some IdPs send the string "true". */
export function emailVerifiedState(claim: unknown): "yes" | "no" | "unknown" {
  if (claim === true || claim === "true") return "yes";
  if (claim === false || claim === "false") return "no";
  return "unknown";
}

export const emailDomain = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/** Exact-match domain allow list (empty list = any domain; the MONITOR_ALLOWED_EMAIL_DOMAIN restriction is enforced separately). */
export function domainAllowed(email: string, allowed: readonly string[]): boolean {
  return allowed.length === 0 || allowed.includes(emailDomain(email));
}

// ---- Configuration validation ------------------------------------------------------------------------------------------

export type SsoConfigInput = {
  enabled: boolean; provider: SsoProvider; issuerUrl: string; clientId: string; clientSecret: string | null;
  allowedDomains: string[]; defaultRole: "viewer" | "admin"; enforceSso: boolean;
};

export function validateSsoConfig(body: unknown): { ok: true; value: SsoConfigInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!SSO_PROVIDERS.includes(b.provider as SsoProvider)) return { ok: false, error: "Choose a provider." };
  const issuerUrl = typeof b.issuerUrl === "string" ? b.issuerUrl.trim() : "";
  const issuerCheck = validateTargetUrl(issuerUrl, { httpsOnly: true });
  if (!issuerCheck.ok) return { ok: false, error: `Issuer URL: ${issuerCheck.error}` };
  if (issuerCheck.url.search || issuerCheck.url.hash) return { ok: false, error: "Issuer URL must not contain a query string or fragment." };
  if (/[<>{}]/.test(issuerUrl)) return { ok: false, error: "Replace the placeholder in the issuer URL (for Entra use your tenant ID, not 'common')." };
  if (/\/(common|organizations|consumers)(\/|$)/.test(issuerCheck.url.pathname)) return { ok: false, error: "Use your specific tenant ID in the issuer URL; multi-tenant endpoints cannot be validated safely." };
  const clientId = typeof b.clientId === "string" ? b.clientId.trim() : "";
  if (!clientId || clientId.length > 512) return { ok: false, error: "Client ID is required." };
  let clientSecret: string | null = null;
  if (typeof b.clientSecret === "string" && b.clientSecret.trim()) {
    clientSecret = b.clientSecret.trim();
    if (clientSecret.length > 2048) return { ok: false, error: "Client secret is too long." };
  }
  const rawDomains = Array.isArray(b.allowedDomains) ? b.allowedDomains : typeof b.allowedDomains === "string" ? b.allowedDomains.split(/[\s,;]+/) : [];
  const allowedDomains = [...new Set(rawDomains.filter((d): d is string => typeof d === "string").map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean))];
  for (const d of allowedDomains) if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) return { ok: false, error: `"${d}" is not a valid domain.` };
  if (allowedDomains.length > 20) return { ok: false, error: "At most 20 domains." };
  if (b.defaultRole !== "viewer" && b.defaultRole !== "admin") return { ok: false, error: "Default role must be viewer or admin." };
  return {
    ok: true,
    value: {
      enabled: b.enabled === true, provider: b.provider as SsoProvider, issuerUrl, clientId, clientSecret,
      allowedDomains, defaultRole: b.defaultRole, enforceSso: b.enforceSso === true,
    },
  };
}

/** Name of the httpOnly cookie that binds an authorization request to the browser that started it. */
export const SSO_BROWSER_COOKIE = "sutra_sso_browser";

/**
 * "Enforce SSO" policy: password login is refused for viewers and for any account already linked to the IdP. Administrators that have
 * NOT linked an identity keep password login as a break-glass path, so a broken IdP or a wrong configuration can never lock everyone out.
 */
export function passwordLoginBlocked(enforceSso: boolean, role: string, hasSsoIdentity: boolean): boolean {
  if (!enforceSso) return false;
  if (hasSsoIdentity) return true;
  return role === "viewer";
}
