// Pure helpers for personal API tokens (no I/O, unit-tested). A token is `sutra_pat_` + 43 base64url chars (256 random bits);
// only its SHA-256 is stored. Scopes limit what the OWNER's role may do through the token: a token can never exceed its owner's role.
import { createHash, randomBytes } from "node:crypto";
import type { Permission } from "@/lib/authz";

export const TOKEN_PREFIX = "sutra_pat_";
export type TokenScope = "read" | "write";
export const TOKEN_SCOPES: readonly TokenScope[] = ["read", "write"];

const READ_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>(["monitoring:read", "audit:read", "tv:read"]);
const WRITE_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  ...READ_PERMISSIONS, "servers:write", "checks:write", "incidents:manage", "maintenance:write",
]);
// Deliberately never grantable to a token: "session" (own password/MFA/token management), "users:manage", "settings:manage"
// (notification secrets), "commands:execute" (restart services), "logs:read" (raw logs may hold secrets).

export function scopeAllows(scope: string, permission: Permission): boolean {
  if (scope === "read") return READ_PERMISSIONS.has(permission);
  if (scope === "write") return WRITE_PERMISSIONS.has(permission);
  return false; // unknown scope: deny
}

export function generateToken(): { token: string; hash: string; prefix: string } {
  const secret = randomBytes(32).toString("base64url");
  const token = `${TOKEN_PREFIX}${secret}`;
  return { token, hash: hashToken(token), prefix: `${TOKEN_PREFIX}${secret.slice(0, 6)}` };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Extracts a well-formed personal token from an Authorization header value, else null. */
export function parseBearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(sutra_pat_[A-Za-z0-9_-]{43})$/.exec(header.trim());
  return m ? m[1] : null;
}

/** True when the header looks like an attempt to use a personal token (used to choose the token path over cookies). */
export function looksLikePersonalToken(header: string | null | undefined): boolean {
  return Boolean(header && /^Bearer\s+sutra_pat_/i.test(header.trim()));
}

export const MAX_TOKENS_PER_ADMIN = 20;
export const MAX_EXPIRY_DAYS = 365;

export type TokenInput = { name: string; scope: TokenScope; expiresInDays: number | null };

export function validateTokenInput(body: unknown): { ok: true; value: TokenInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name || name.length > 80) return { ok: false, error: "Name is required (max 80 characters)." };
  if (!TOKEN_SCOPES.includes(b.scope as TokenScope)) return { ok: false, error: "Scope must be 'read' or 'write'." };
  let expiresInDays: number | null = null;
  if (b.expiresInDays !== null && b.expiresInDays !== undefined) {
    const n = b.expiresInDays;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_EXPIRY_DAYS) return { ok: false, error: `Expiry must be 1-${MAX_EXPIRY_DAYS} days, or empty for no expiry.` };
    expiresInDays = n;
  }
  return { ok: true, value: { name, scope: b.scope as TokenScope, expiresInDays } };
}
