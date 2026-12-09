import dns from "node:dns";
import net from "node:net";
import type { PoolClient } from "pg";
import type { Check } from "./incidents.js";
import { guardedLookup, validateTargetHost } from "./net-guard.js";
import { safeFetch } from "./safe-fetch.js";

// Probes for the non-HTTP check types: domain (RDAP) expiry, DNS resolution, TCP port and cron heartbeat.
// Every outbound probe goes through net-guard (validateTargetHost + guardedLookup) or safeFetch, exactly like website/ssl.

export type ProbeResult = { status: "ok" | "fail" | "unknown"; latencyMs?: number; detail: Record<string, unknown> };

const BLOCKED = "Target blocked by network policy (private/internal destination)";
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- domain (RDAP)

/** Extracts the registration expiry from an RDAP domain response (RFC 9083 `events[eventAction=expiration]`). */
export function parseRdapExpiry(body: unknown): Date | null {
  if (!body || typeof body !== "object") return null;
  const events = (body as { events?: unknown }).events;
  if (!Array.isArray(events)) return null;
  for (const event of events) {
    if (event && typeof event === "object" && (event as { eventAction?: unknown }).eventAction === "expiration") {
      const date = new Date(String((event as { eventDate?: unknown }).eventDate));
      if (!Number.isNaN(date.getTime())) return date;
    }
  }
  return null;
}

export function domainVerdict(expiry: Date, warnDays: number, now = Date.now()): { status: "ok" | "fail"; daysRemaining: number } {
  const daysRemaining = Math.floor((expiry.getTime() - now) / DAY_MS);
  return { status: daysRemaining <= warnDays ? "fail" : "ok", daysRemaining };
}

export async function domainProbe(check: Check): Promise<ProbeResult> {
  const domain = typeof check.config.domain === "string" ? check.config.domain : "";
  const warnDays = Math.min(Math.max(Number(check.config.warnDays ?? 30) || 30, 1), 365);
  if (!domain || !validateTargetHost(domain).ok) return { status: "fail", detail: { error: domain ? BLOCKED : "Domain is missing" } };
  const started = Date.now();
  try {
    // rdap.org is the public IANA-bootstrap redirector; safeFetch validates every redirect hop.
    const response = await safeFetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
      followRedirects: true, timeoutMs: 15_000, readBody: true, headers: { Accept: "application/rdap+json, application/json" },
    });
    if (response.status === 404) return { status: "fail", latencyMs: Date.now() - started, detail: { error: "No RDAP registration record found for this domain (is the TLD supported?)" } };
    if (response.status >= 400) return { status: "fail", latencyMs: Date.now() - started, detail: { error: `RDAP lookup failed with HTTP ${response.status}` } };
    let parsed: unknown;
    try { parsed = JSON.parse(response.bodyText); } catch { return { status: "fail", latencyMs: Date.now() - started, detail: { error: "RDAP response was not valid JSON" } }; }
    const expiry = parseRdapExpiry(parsed);
    if (!expiry) return { status: "fail", latencyMs: Date.now() - started, detail: { error: "RDAP response has no expiration date" } };
    const verdict = domainVerdict(expiry, warnDays);
    return { status: verdict.status, latencyMs: Date.now() - started, detail: { expiresAt: expiry.toISOString(), daysRemaining: verdict.daysRemaining, warnDays, ...(verdict.daysRemaining <= 0 ? { error: "Domain registration has expired" } : verdict.status === "fail" ? { error: `Domain expires in ${verdict.daysRemaining} day(s)` } : {}) } };
  } catch (error) {
    return { status: "fail", latencyMs: Date.now() - started, detail: { error: error instanceof Error ? error.message : "RDAP lookup failed" } };
  }
}

// ---------------------------------------------------------------- DNS

export const DNS_RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "TXT"] as const;
export type DnsRecordType = (typeof DNS_RECORD_TYPES)[number];

const normalize = (value: string) => value.trim().toLowerCase().replace(/\.$/, "");

/** Flattens a resolver answer to comparable strings. */
export function flattenDnsRecords(type: DnsRecordType, answer: unknown): string[] {
  if (!Array.isArray(answer)) return [];
  if (type === "MX") return (answer as Array<{ exchange: string }>).map((r) => normalize(r.exchange));
  if (type === "TXT") return (answer as string[][]).map((parts) => parts.join(""));
  return (answer as string[]).map(normalize);
}

/** True when no expectation is set, or any record matches it (TXT: substring; everything else: exact, case/trailing-dot insensitive). */
export function dnsMatchesExpected(type: DnsRecordType, records: string[], expected: string | undefined): boolean {
  if (!expected) return records.length > 0;
  const want = normalize(expected);
  return records.some((r) => (type === "TXT" ? r.toLowerCase().includes(want) : normalize(r) === want));
}

export async function dnsProbe(check: Check, resolver: Pick<dns.promises.Resolver, "resolve"> = new dns.promises.Resolver()): Promise<ProbeResult> {
  const hostname = typeof check.config.hostname === "string" ? check.config.hostname : "";
  const type = (DNS_RECORD_TYPES as readonly string[]).includes(String(check.config.recordType)) ? (check.config.recordType as DnsRecordType) : "A";
  const expected = typeof check.config.expected === "string" && check.config.expected ? check.config.expected : undefined;
  if (!hostname) return { status: "fail", detail: { error: "Hostname is missing" } };
  if (!validateTargetHost(hostname).ok) return { status: "fail", detail: { error: BLOCKED } };
  const started = Date.now();
  try {
    const answer = await Promise.race([
      resolver.resolve(hostname, type),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("DNS query timed out")), 10_000).unref()),
    ]);
    const records = flattenDnsRecords(type, answer);
    const matches = dnsMatchesExpected(type, records, expected);
    return {
      status: matches ? "ok" : "fail", latencyMs: Date.now() - started,
      detail: { recordType: type, records: records.slice(0, 20), ...(expected ? { expected } : {}), ...(matches ? {} : { error: records.length === 0 ? `No ${type} records returned` : `No ${type} record matches the expected value "${expected}"` }) },
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return { status: "fail", latencyMs: Date.now() - started, detail: { recordType: type, error: code ? `DNS ${code}` : error instanceof Error ? error.message : "DNS lookup failed" } };
  }
}

// ---------------------------------------------------------------- TCP

export async function tcpProbe(check: Check): Promise<ProbeResult> {
  const hostname = typeof check.config.hostname === "string" ? check.config.hostname : "";
  const port = Number(check.config.port);
  if (!hostname) return { status: "fail", detail: { error: "Hostname is missing" } };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { status: "fail", detail: { error: "Invalid port" } };
  if (!validateTargetHost(hostname).ok) return { status: "fail", detail: { error: BLOCKED } };
  const timeoutMs = Math.min(Math.max(Number(check.config.timeoutMs ?? 10_000) || 10_000, 1_000), 30_000);
  const started = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (result: ProbeResult) => { if (!done) { done = true; socket.destroy(); resolve(result); } };
    const socket = net.connect({ host: hostname, port, lookup: guardedLookup as never });
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish({ status: "ok", latencyMs: Date.now() - started, detail: { port } }));
    socket.once("timeout", () => finish({ status: "fail", latencyMs: Date.now() - started, detail: { port, error: `Connection timed out after ${timeoutMs} ms` } }));
    socket.once("error", (error: NodeJS.ErrnoException) => finish({
      status: "fail", latencyMs: Date.now() - started,
      detail: { port, error: error.code === "EBLOCKEDTARGET" ? BLOCKED : error.code ? `${error.code}: ${error.message}` : error.message },
    }));
  });
}

// ---------------------------------------------------------------- cron / heartbeat

/** How often the worker re-evaluates a heartbeat check, independent of its expected ping period. */
export const HEARTBEAT_EVAL_SEC = 30;

export function heartbeatVerdict(ageSec: number, periodSec: number, graceSec: number, hasPinged: boolean): { status: "ok" | "fail" | "unknown"; overdueSec: number } {
  const overdueSec = Math.round(ageSec - periodSec - graceSec);
  if (overdueSec > 0) return { status: "fail", overdueSec };
  return { status: hasPinged ? "ok" : "unknown", overdueSec };
}

/** Fails when no ping arrived within period + grace. Age is computed by the database clock (no worker/DB skew). */
export async function heartbeatProbe(client: PoolClient, check: Check): Promise<ProbeResult> {
  const graceSec = Math.min(Math.max(Number(check.config.graceSec ?? 60) || 0, 0), 86_400);
  const r = await client.query(
    "SELECT last_ping_at, EXTRACT(EPOCH FROM (now() - COALESCE(last_ping_at, created_at))) AS age_sec FROM checks WHERE id = $1", [check.id]);
  const row = r.rows[0];
  if (!row) return { status: "unknown", detail: { reason: "check not found" } };
  const hasPinged = Boolean(row.last_ping_at);
  const ageSec = Number(row.age_sec);
  const verdict = heartbeatVerdict(ageSec, check.intervalSec, graceSec, hasPinged);
  return {
    status: verdict.status,
    detail: {
      lastPingAt: row.last_ping_at, ageSec: Math.round(ageSec), expectedEverySec: check.intervalSec, graceSec,
      ...(verdict.status === "fail" ? { error: hasPinged ? `No check-in for ${Math.round(ageSec)}s (expected every ${check.intervalSec}s + ${graceSec}s grace)` : `Never checked in (expected within ${check.intervalSec + graceSec}s of creation)` } : {}),
      ...(verdict.status === "unknown" ? { reason: "waiting for the first check-in" } : {}),
    },
  };
}

// ---------------------------------------------------------------- confirmation re-probes

/** If a probe fails and the check asks for `confirmations` extra probes, re-run it (spaced `spacingMs`) and only keep
 * the failure if every re-probe also fails. A re-probe that succeeds wins: a one-off blip never gets recorded as a failure. */
export async function probeWithConfirmation(probe: () => Promise<ProbeResult>, confirmations: number, spacingMs = 2_000, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<ProbeResult> {
  let result = await probe();
  const extra = Math.min(Math.max(Math.trunc(confirmations) || 0, 0), 3);
  if (result.status !== "fail" || extra === 0) return result;
  for (let i = 1; i <= extra; i += 1) {
    await sleep(spacingMs);
    const again = await probe();
    if (again.status !== "fail") return { ...again, detail: { ...again.detail, confirmationRecovered: true, failedAttempts: i } };
    result = again;
  }
  return { ...result, detail: { ...result.detail, confirmedBy: extra + 1 } };
}

/** Seconds until a check is due again: heartbeat checks are re-evaluated often; a failing check that has not yet
 * opened an incident is retried at its (shorter) retry interval so a real outage is confirmed quickly. */
export function effectiveIntervalSec(check: { checkType: string; intervalSec: number; retryIntervalSec?: number | null }, lastStatus: string | null | undefined, hasActiveIncident: boolean): number {
  if (check.checkType === "heartbeat") return Math.min(check.intervalSec, HEARTBEAT_EVAL_SEC);
  if (check.retryIntervalSec && lastStatus === "fail" && !hasActiveIncident) return Math.min(check.retryIntervalSec, check.intervalSec);
  return check.intervalSec;
}
