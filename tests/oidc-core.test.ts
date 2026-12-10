import { generateKeyPairSync, createSign, sign as cryptoSign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { domainAllowed, emailVerifiedState, passwordLoginBlocked, pkceChallenge, validateSsoConfig, verifyIdToken, type Jwk } from "../src/lib/oidc-core";

const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const rsaJwk = { ...(rsa.publicKey.export({ format: "jwk" }) as Jwk), kid: "r1", use: "sig", alg: "RS256" };
const ecJwk = { ...(ec.publicKey.export({ format: "jwk" }) as Jwk), kid: "e1", use: "sig", alg: "ES256" };

const NOW = 1_800_000_000_000;
const base = { iss: "https://idp.example.com", aud: "client-1", sub: "user-1", exp: NOW / 1000 + 600, iat: NOW / 1000 - 5, nonce: "n-1", email: "a@example.com" };
function rs256(claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const h = b64({ alg: "RS256", kid: "r1", ...header }); const p = b64(claims);
  const sig = createSign("RSA-SHA256").update(`${h}.${p}`).sign(rsa.privateKey).toString("base64url");
  return `${h}.${p}.${sig}`;
}
function es256(claims: Record<string, unknown>) {
  const h = b64({ alg: "ES256", kid: "e1" }); const p = b64(claims);
  const sig = cryptoSign("sha256", Buffer.from(`${h}.${p}`), { key: ec.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${h}.${p}.${sig}`;
}
const opts = { keys: [rsaJwk, ecJwk], issuer: base.iss, clientId: "client-1", nonce: "n-1", now: NOW };
const err = (t: string, o = opts) => { const r = verifyIdToken(t, o); return r.ok ? "ok" : r.error; };

describe("verifyIdToken", () => {
  it("accepts valid RS256 and ES256 tokens", () => {
    expect(err(rs256(base))).toBe("ok");
    expect(err(es256(base))).toBe("ok");
  });
  it("rejects alg none and HS256", () => {
    expect(err(`${b64({ alg: "none" })}.${b64(base)}.`)).toBe("unsupported_alg");
    expect(err(`${b64({ alg: "HS256", kid: "r1" })}.${b64(base)}.${b64("x")}`)).toBe("unsupported_alg");
  });
  it("rejects tampered payloads and wrong keys", () => {
    const t = rs256(base).split(".");
    expect(err(`${t[0]}.${b64({ ...base, sub: "evil" })}.${t[2]}`)).toBe("bad_signature");
    expect(err(rs256(base, { kid: "zzz" }))).toBe("no_matching_key");
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const h = b64({ alg: "RS256", kid: "r1" }); const p = b64(base);
    const forged = `${h}.${p}.${createSign("RSA-SHA256").update(`${h}.${p}`).sign(other.privateKey).toString("base64url")}`;
    expect(err(forged)).toBe("bad_signature");
  });
  it("rejects wrong issuer, audience, nonce, expired, future and missing subject", () => {
    expect(err(rs256({ ...base, iss: "https://evil.example.com" }))).toBe("bad_issuer");
    expect(err(rs256({ ...base, aud: "other" }))).toBe("bad_audience");
    expect(err(rs256({ ...base, aud: ["client-1", "other"] }))).toBe("bad_authorized_party");
    expect(err(rs256({ ...base, aud: ["client-1", "other"], azp: "client-1" }))).toBe("ok");
    expect(err(rs256({ ...base, nonce: "x" }))).toBe("bad_nonce");
    expect(err(rs256({ ...base, nonce: undefined }))).toBe("bad_nonce");
    expect(err(rs256({ ...base, exp: NOW / 1000 - 3600 }))).toBe("expired");
    expect(err(rs256({ ...base, iat: NOW / 1000 + 3600 }))).toBe("issued_in_future");
    expect(err(rs256({ ...base, sub: "" }))).toBe("missing_subject");
  });
  it("ignores a key of the wrong type for the algorithm", () => {
    expect(err(rs256(base), { ...opts, keys: [ecJwk] })).toBe("no_matching_key");
  });
  it("rejects malformed tokens", () => { expect(err("abc")).toBe("malformed_token"); expect(err("a.b.c")).toBe("malformed_token"); });
});

describe("account rules", () => {
  it("domain allow list is an exact match", () => {
    expect(domainAllowed("a@example.com", ["example.com"])).toBe(true);
    expect(domainAllowed("a@evil-example.com", ["example.com"])).toBe(false);
    expect(domainAllowed("a@sub.example.com", ["example.com"])).toBe(false);
    expect(domainAllowed("a@anything.org", [])).toBe(true);
  });
  it("email_verified states", () => {
    expect(emailVerifiedState(true)).toBe("yes"); expect(emailVerifiedState("true")).toBe("yes");
    expect(emailVerifiedState(false)).toBe("no"); expect(emailVerifiedState(undefined)).toBe("unknown");
  });
  it("enforce SSO keeps a break-glass path for unlinked admins", () => {
    expect(passwordLoginBlocked(false, "viewer", true)).toBe(false);
    expect(passwordLoginBlocked(true, "viewer", false)).toBe(true);
    expect(passwordLoginBlocked(true, "admin", true)).toBe(true);
    expect(passwordLoginBlocked(true, "admin", false)).toBe(false);
  });
  it("PKCE S256 matches the RFC 7636 example", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
});

describe("validateSsoConfig", () => {
  const good = { provider: "keycloak", issuerUrl: "https://idp.example.com/realms/x", clientId: "c", clientSecret: "s", allowedDomains: "Example.com, @corp.example.org", defaultRole: "viewer", enforceSso: false, enabled: true };
  it("accepts and normalises", () => {
    const r = validateSsoConfig(good);
    expect(r.ok && r.value.allowedDomains).toEqual(["example.com", "corp.example.org"]);
  });
  it("rejects http, private hosts, placeholders and multi-tenant Entra issuers", () => {
    for (const issuerUrl of ["http://idp.example.com", "https://127.0.0.1/x", "https://login.microsoftonline.com/common/v2.0", "https://idp.example.com/<tenant>"]) {
      expect(validateSsoConfig({ ...good, issuerUrl }).ok, issuerUrl).toBe(false);
    }
  });
  it("rejects bad role, domain and provider", () => {
    expect(validateSsoConfig({ ...good, defaultRole: "tv" }).ok).toBe(false);
    expect(validateSsoConfig({ ...good, allowedDomains: "not a domain!" }).ok).toBe(false);
    expect(validateSsoConfig({ ...good, provider: "x" }).ok).toBe(false);
  });
});
