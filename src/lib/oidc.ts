// OIDC relying-party plumbing: configuration, discovery, JWKS and the code->token exchange. Every outbound request goes through
// the SSRF-guarded safeFetch (https only, no redirects, DNS pinned to public addresses, body cap, timeout).
import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/secrets";
import { safeFetch } from "../../apps/worker/src/safe-fetch";
import { validateResolvedTarget, validateTargetUrl } from "../../apps/worker/src/net-guard";
import type { Jwk, SsoProvider } from "@/lib/oidc-core";

export type SsoConfig = {
  enabled: boolean; provider: SsoProvider; issuerUrl: string; clientId: string; clientSecretCiphertext: string;
  allowedDomains: string[]; defaultRole: "viewer" | "admin"; enforceSso: boolean; updatedAt: string; updatedBy: string | null;
};

export async function getSsoConfig(): Promise<SsoConfig | null> {
  const r = await db.query(
    `SELECT c.enabled, c.provider, c.issuer_url AS "issuerUrl", c.client_id AS "clientId", c.client_secret_ciphertext AS "clientSecretCiphertext",
            c.allowed_domains AS "allowedDomains", c.default_role AS "defaultRole", c.enforce_sso AS "enforceSso", c.updated_at AS "updatedAt", a.email AS "updatedBy"
     FROM sso_config c LEFT JOIN admins a ON a.id = c.updated_by WHERE c.id = 1`,
  );
  return r.rows[0] ?? null;
}

/** The enabled configuration or null. Used by the public login endpoints. */
export async function getActiveSso(): Promise<SsoConfig | null> {
  const c = await getSsoConfig();
  return c?.enabled ? c : null;
}

export const clientSecretOf = (c: SsoConfig) => decryptSecret(c.clientSecretCiphertext) ?? "";

/** The callback URL registered at the IdP. Built from NEXT_PUBLIC_APP_URL, never from request headers (open-redirect / host-header safe). */
export function redirectUri(): string | null {
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!base) return null;
  try { const u = new URL(base); return `${u.origin}/api/auth/sso/callback`; } catch { return null; }
}

export type Discovery = { issuer: string; authorizationEndpoint: string; tokenEndpoint: string; jwksUri: string; tokenAuth: "basic" | "post" };

const TTL_MS = 10 * 60_000;
const discoveryCache = new Map<string, { at: number; value: Discovery }>();
const jwksCache = new Map<string, { at: number; keys: Jwk[]; refreshedAt: number }>();

async function guardedUrl(raw: unknown, what: string): Promise<string> {
  const check = validateTargetUrl(raw, { httpsOnly: true });
  if (!check.ok) throw new Error(`IdP ${what} rejected: ${check.error}`);
  const resolved = await validateResolvedTarget(check.url.hostname);
  if (!resolved.ok) throw new Error(`IdP ${what} rejected: ${resolved.error}`);
  return check.url.toString();
}

async function getJson(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const res = await safeFetch(url, { ...init, followRedirects: false, timeoutMs: 8000, readBody: true, maxBodyBytes: 512 * 1024 });
  let json: Record<string, unknown> | null = null;
  try { const v = JSON.parse(res.bodyText); json = v && typeof v === "object" ? v : null; } catch { /* non-JSON body */ }
  return { status: res.status, json };
}

export async function discover(issuer: string): Promise<Discovery> {
  const hit = discoveryCache.get(issuer);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const url = await guardedUrl(`${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`, "discovery URL");
  const { status, json } = await getJson(url);
  if (status !== 200 || !json) throw new Error(`IdP discovery failed (HTTP ${status}).`);
  if (json.issuer !== issuer) throw new Error("IdP discovery document issuer does not match the configured issuer.");
  const methods = Array.isArray(json.token_endpoint_auth_methods_supported) ? json.token_endpoint_auth_methods_supported : ["client_secret_basic"];
  const value: Discovery = {
    issuer,
    authorizationEndpoint: await guardedUrl(json.authorization_endpoint, "authorization endpoint"),
    tokenEndpoint: await guardedUrl(json.token_endpoint, "token endpoint"),
    jwksUri: await guardedUrl(json.jwks_uri, "JWKS URI"),
    tokenAuth: methods.includes("client_secret_basic") ? "basic" : "post",
  };
  discoveryCache.set(issuer, { at: Date.now(), value });
  return value;
}

/** JWKS keys; pass `refresh` once when a token names an unknown `kid` (key rotation), at most once a minute. */
export async function getJwks(jwksUri: string, refresh = false): Promise<Jwk[]> {
  const hit = jwksCache.get(jwksUri);
  if (hit && Date.now() - hit.at < TTL_MS && !(refresh && Date.now() - hit.refreshedAt > 60_000)) return hit.keys;
  const url = await guardedUrl(jwksUri, "JWKS URI");
  const { status, json } = await getJson(url);
  if (status !== 200 || !json || !Array.isArray(json.keys)) throw new Error(`IdP JWKS fetch failed (HTTP ${status}).`);
  const keys = (json.keys as unknown[]).filter((k): k is Jwk => Boolean(k) && typeof k === "object");
  jwksCache.set(jwksUri, { at: Date.now(), keys, refreshedAt: Date.now() });
  return keys;
}

export function authorizationUrl(d: Discovery, p: { clientId: string; redirectUri: string; state: string; nonce: string; challenge: string }): string {
  const u = new URL(d.authorizationEndpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("scope", "openid email profile");
  u.searchParams.set("state", p.state);
  u.searchParams.set("nonce", p.nonce);
  u.searchParams.set("code_challenge", p.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.toString();
}

export async function exchangeCode(d: Discovery, p: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string }): Promise<string> {
  const form = new URLSearchParams({ grant_type: "authorization_code", code: p.code, redirect_uri: p.redirectUri, code_verifier: p.verifier });
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  if (d.tokenAuth === "basic") headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(p.clientSecret)}`).toString("base64")}`;
  else { form.set("client_id", p.clientId); form.set("client_secret", p.clientSecret); }
  const { status, json } = await getJson(d.tokenEndpoint, { method: "POST", headers, body: form.toString() });
  if (status !== 200 || typeof json?.id_token !== "string") throw new Error(`Token exchange failed (HTTP ${status}${typeof json?.error === "string" ? `, ${json.error.slice(0, 60)}` : ""}).`);
  return json.id_token;
}
