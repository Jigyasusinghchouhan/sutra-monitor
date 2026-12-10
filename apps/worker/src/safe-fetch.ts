import { Agent } from "undici";
import { guardedLookup, validateTargetUrl } from "./net-guard.js";

// One Agent per TLS mode, shared across probes (each owns a connection pool). The DNS lookup is
// guarded in both, so the "ignore TLS errors" option never relaxes the network-destination rules.
const lookup = guardedLookup as never;
const verifyingAgent = new Agent({ connect: { lookup } });
const insecureTlsAgent = new Agent({ connect: { lookup, rejectUnauthorized: false } });

export type SafeFetchOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  followRedirects: boolean;
  maxRedirects?: number;
  ignoreTlsErrors?: boolean;
  timeoutMs: number;
  /** Only read (and cap) the body when the caller will inspect it. */
  readBody?: boolean;
  maxBodyBytes?: number;
};

export type SafeFetchResult = { status: number; finalUrl: string; redirects: number; bodyText: string; bodyTruncated: boolean; /** Lower-cased response header names. */ headers: Record<string, string> };

export class TargetBlockedError extends Error {}

/**
 * fetch() for monitoring targets: protocol allowlist, per-hop URL validation, connect-time DNS
 * guard (see net-guard.ts), bounded redirects (manually followed so each hop is validated before
 * any request is sent), one overall deadline, and a hard cap on bytes read.
 */
export async function safeFetch(rawUrl: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  const maxBodyBytes = options.maxBodyBytes ?? 1_048_576;
  const deadline = AbortSignal.timeout(options.timeoutMs);
  let method = (options.method ?? "GET").toUpperCase();
  let body = options.body;
  let current = rawUrl;
  let headers = options.headers;
  const originOf = (u: string) => new URL(u).origin;

  for (let hop = 0; ; hop += 1) {
    const check = validateTargetUrl(current);
    if (!check.ok) throw new TargetBlockedError(check.error);

    const response = await fetch(check.url, {
      method,
      headers,
      body: body && method !== "GET" && method !== "HEAD" ? body : undefined,
      redirect: "manual",
      signal: deadline,
      dispatcher: options.ignoreTlsErrors ? insecureTlsAgent : verifyingAgent,
    } as RequestInit);

    const location = response.headers.get("location");
    if (options.followRedirects && response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => undefined);
      if (hop >= maxRedirects) throw new Error(`Too many redirects (more than ${maxRedirects})`);
      const next = new URL(location, check.url).toString();
      if (originOf(next) !== originOf(current)) {
        // Cross-origin hop: never forward credentials or custom headers (API keys, basic auth, cookies) to a host
        // the operator did not configure, and never carry them over an https -> http downgrade.
        headers = undefined;
      }
      current = next;
      // Per fetch spec: 303, and 301/302 for POST, downgrade to GET and drop the body.
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) { method = "GET"; body = undefined; }
      continue;
    }

    let bodyText = "";
    let bodyTruncated = false;
    if (options.readBody && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > maxBodyBytes) { bodyTruncated = true; await reader.cancel().catch(() => undefined); break; }
        bodyText += decoder.decode(value, { stream: true });
      }
    } else {
      await response.body?.cancel().catch(() => undefined);
    }
    return { status: response.status, finalUrl: check.url.toString(), redirects: hop, bodyText, bodyTruncated, headers: Object.fromEntries(response.headers.entries()) };
  }
}
