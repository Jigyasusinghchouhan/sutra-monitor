import { createHmac, timingSafeEqual } from "node:crypto";

/** Signed, expiring, read-only report link. Stateless: the token carries the fixed range + expiry and an HMAC; nothing is stored,
 * so a link cannot be revoked early (rotate MONITOR_ENCRYPTION_KEY to kill all links) and always shows the same period. */
export type ReportShare = { from: string; to: string; exp: number };
export const MAX_SHARE_DAYS = 30;
export const DEFAULT_SHARE_DAYS = 7;

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const mac = (payload: string, secret: string) => createHmac("sha256", createHmac("sha256", secret).update("sutra-report-share-v1").digest()).update(payload).digest();

export function signReportToken(share: ReportShare, secret: string): string {
  const payload = b64(JSON.stringify(share));
  return `${payload}.${b64(mac(payload, secret))}`;
}

export function verifyReportToken(token: string, secret: string, now: number = Date.now()): ReportShare | null {
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const expected = mac(payload, secret);
  let given: Buffer;
  try { given = Buffer.from(sig, "base64url"); } catch { return null; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<ReportShare>;
    if (typeof v.from !== "string" || typeof v.to !== "string" || typeof v.exp !== "number") return null;
    if (!(v.exp > now)) return null;
    if (Number.isNaN(new Date(v.from).getTime()) || Number.isNaN(new Date(v.to).getTime())) return null;
    return { from: v.from, to: v.to, exp: v.exp };
  } catch { return null; }
}

export function reportSecret(): string {
  const key = process.env.MONITOR_ENCRYPTION_KEY;
  if (!key || key.length !== 64) throw new Error("MONITOR_ENCRYPTION_KEY must be a 64-character hex key");
  return key;
}
