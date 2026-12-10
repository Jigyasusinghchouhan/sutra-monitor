// Validation for a browser PushSubscription JSON ({ endpoint, keys: { p256dh, auth } }). Pure: no I/O.
import { createHash } from "node:crypto";

export type ParsedSubscription = { endpoint: string; p256dh: string; auth: string };
const B64URL = /^[A-Za-z0-9_-]+$/;

export function parseSubscription(body: unknown): { ok: true; value: ParsedSubscription } | { ok: false; error: string } {
  const b = (body ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof b.endpoint !== "string" || b.endpoint.length > 2048) return { ok: false, error: "A push subscription endpoint is required." };
  let url: URL;
  try { url = new URL(b.endpoint); } catch { return { ok: false, error: "The push endpoint is not a valid URL." }; }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false, error: "The push endpoint must be an https URL." };
  const p256dh = b.keys?.p256dh, auth = b.keys?.auth;
  if (typeof p256dh !== "string" || !B64URL.test(p256dh) || Buffer.from(p256dh, "base64url").length !== 65) return { ok: false, error: "Invalid p256dh key." };
  if (typeof auth !== "string" || !B64URL.test(auth) || Buffer.from(auth, "base64url").length !== 16) return { ok: false, error: "Invalid auth secret." };
  return { ok: true, value: { endpoint: b.endpoint, p256dh, auth } };
}

/** Stable, non-reversible identity of a subscription (the endpoint itself is stored encrypted). */
export const endpointHash = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex");

/** Short, harmless description of the browser/device for the device list. */
export function describeUserAgent(ua: string | null): string | null {
  if (!ua) return null;
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Unknown OS";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${browser} on ${os}`;
}
