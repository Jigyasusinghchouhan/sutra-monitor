// Signed read-only share links. Token = "<dashboardId>.<signature>" where signature = HMAC-SHA256(key, id:nonce).
// The nonce lives on the dashboard row, so revoking (or rotating) the link is one UPDATE; no token table is needed.
import { createHmac, timingSafeEqual } from "node:crypto";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function signShareToken(id: string, nonce: string, key: string): string {
  return `${id}.${createHmac("sha256", key).update(`dashboard-share:${id}:${nonce}`).digest("base64url")}`;
}

export function parseShareToken(token: string): { id: string; sig: string } | null {
  const dot = token.indexOf(".");
  if (dot !== 36) return null;
  const id = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  return UUID_RE.test(id) && /^[A-Za-z0-9_-]{43}$/.test(sig) ? { id, sig } : null;
}

export function verifyShareToken(token: string, nonce: string | null, key: string): boolean {
  const parsed = parseShareToken(token);
  if (!parsed || !nonce) return false;
  const expected = Buffer.from(signShareToken(parsed.id, nonce, key));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function shareKey(): string {
  const key = process.env.MONITOR_ENCRYPTION_KEY;
  if (!key || key.length !== 64) throw new Error("MONITOR_ENCRYPTION_KEY must be a 64-character hex key");
  return key;
}
