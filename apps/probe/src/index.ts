import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Check } from "../../worker/src/incidents.js";
import { dnsProbe, tcpProbe, type ProbeResult } from "../../worker/src/extra-probes.js";
import { sslProbe } from "../../worker/src/ssl-probe.js";
import { websiteProbe } from "./website.js";

// Remote probe location. Enrolls once with MONITOR_PROBE_TOKEN, then pulls its assigned checks, runs them on their
// intervals and posts results (tagged server-side with this probe's location). Every outbound probe goes through
// the same net-guard / safe-fetch SSRF protection as the central worker.

const PROBE_VERSION = "0.1.0";
const BASE_URL = (process.env.MONITOR_URL ?? "").replace(/\/+$/, "");
const ENROLL_TOKEN = process.env.MONITOR_PROBE_TOKEN ?? "";
const CREDENTIAL_PATH = process.env.MONITOR_CREDENTIAL_PATH ?? "/var/lib/monitor-probe/credential";
const CONCURRENCY = Math.max(1, Number(process.env.MONITOR_PROBE_CONCURRENCY ?? 4) || 4);
const REFRESH_MS = 60_000;
const FLUSH_MS = 5_000;
const MAX_QUEUE = 2_000;

type AssignedCheck = Pick<Check, "id" | "checkType" | "name" | "config" | "intervalSec">;
type QueuedResult = { checkId: string; status: string; latencyMs: number | null; detail: Record<string, unknown>; idempotencyKey: string };

let credential = "";
let checks: AssignedCheck[] = [];
const nextRunAt = new Map<string, number>();
let queue: QueuedResult[] = [];

const log = (event: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, at: new Date().toISOString(), ...extra }));

function loadCredential(): string {
  try { return readFileSync(CREDENTIAL_PATH, "utf8").trim(); } catch { return ""; }
}

async function api<T>(path: string, init: { method: string; body?: unknown; auth?: boolean }): Promise<{ status: number; body: T | null }> {
  const response = await fetch(`${BASE_URL}${path}`, {
    method: init.method,
    headers: { "content-type": "application/json", "x-probe-version": PROBE_VERSION, ...(init.auth === false ? {} : { authorization: `Bearer ${credential}` }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(20_000),
  });
  return { status: response.status, body: (await response.json().catch(() => null)) as T | null };
}

async function enroll(): Promise<boolean> {
  if (!ENROLL_TOKEN) return false;
  const res = await api<{ credential?: string; error?: string }>("/api/probe/enroll", { method: "POST", auth: false, body: { token: ENROLL_TOKEN, probeVersion: PROBE_VERSION } });
  if (res.status !== 201 || !res.body?.credential) { log("probe_enroll_failed", { status: res.status, error: res.body?.error ?? null }); return false; }
  credential = res.body.credential;
  mkdirSync(dirname(CREDENTIAL_PATH), { recursive: true });
  writeFileSync(CREDENTIAL_PATH, credential, { mode: 0o600 });
  log("probe_enrolled");
  return true;
}

/** A rejected credential triggers one re-enrollment if a fresh token is present in the environment. */
async function authenticated<T>(path: string, init: { method: string; body?: unknown }): Promise<{ status: number; body: T | null }> {
  let res = await api<T>(path, init);
  if (res.status === 401 && ENROLL_TOKEN && (await enroll())) res = await api<T>(path, init);
  return res;
}

async function refreshChecks() {
  const res = await authenticated<{ checks?: AssignedCheck[] }>("/api/probe/checks", { method: "GET" });
  if (res.status !== 200 || !res.body?.checks) { log("probe_checks_failed", { status: res.status }); return; }
  checks = res.body.checks;
  const live = new Set(checks.map((c) => c.id));
  for (const id of nextRunAt.keys()) if (!live.has(id)) nextRunAt.delete(id);
}

async function runOne(check: AssignedCheck) {
  const asCheck = check as unknown as Check;
  let result: ProbeResult;
  try {
    switch (check.checkType) {
      case "website": result = await websiteProbe(asCheck); break;
      case "ssl": result = await sslProbe(asCheck); break;
      case "dns": result = await dnsProbe(asCheck); break;
      case "tcp": result = await tcpProbe(asCheck); break;
      default: return;
    }
  } catch (error) {
    result = { status: "fail", detail: { error: error instanceof Error ? error.message : "Probe failed" } };
  }
  const interval = Math.max(15, check.intervalSec);
  // A failing check is re-probed sooner so a real outage is confirmed (or ruled out) quickly.
  nextRunAt.set(check.id, Date.now() + (result.status === "fail" ? Math.min(interval, 30) : interval) * 1000);
  if (queue.length >= MAX_QUEUE) queue.shift(); // bounded: drop the oldest rather than grow without limit
  queue.push({ checkId: check.id, status: result.status, latencyMs: result.latencyMs ?? null, detail: result.detail, idempotencyKey: `${check.id}:${Date.now()}` });
}

async function runDue() {
  const due = checks.filter((c) => (nextRunAt.get(c.id) ?? 0) <= Date.now());
  for (const c of due) nextRunAt.set(c.id, Date.now() + 60_000); // claim: a slow probe is not started twice
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, due.length) }, async () => { while (next < due.length) await runOne(due[next++]); }));
}

async function flush() {
  while (queue.length > 0) {
    const batch = queue.slice(0, 100);
    const res = await authenticated<{ accepted?: number }>("/api/probe/results", { method: "POST", body: { results: batch } }).catch((error) => {
      log("probe_flush_error", { error: error instanceof Error ? error.message : "Unknown error" });
      return null;
    });
    if (!res || res.status >= 500 || res.status === 401) { if (res) log("probe_flush_failed", { status: res.status }); return; } // keep the queue, retry next tick
    queue = queue.slice(batch.length); // accepted, or permanently rejected (4xx) - either way do not resend
  }
}

async function main() {
  if (!BASE_URL) { console.error("MONITOR_URL is required"); process.exit(1); }
  credential = loadCredential();
  if (!credential && !(await enroll())) { console.error("Not enrolled: set MONITOR_PROBE_TOKEN (single-use, 15 min) from Configuration > Probe locations."); process.exit(1); }
  log("probe_started", { version: PROBE_VERSION, url: BASE_URL });
  await refreshChecks().catch((error) => log("probe_checks_error", { error: error instanceof Error ? error.message : "Unknown error" }));
  setInterval(() => { void refreshChecks().catch((error) => log("probe_checks_error", { error: error instanceof Error ? error.message : "Unknown error" })); }, REFRESH_MS);
  setInterval(() => { void flush().catch((error) => log("probe_flush_error", { error: error instanceof Error ? error.message : "Unknown error" })); }, FLUSH_MS);
  let running = false;
  setInterval(() => {
    if (running) return;
    running = true;
    void runDue().catch((error) => log("probe_run_error", { error: error instanceof Error ? error.message : "Unknown error" })).finally(() => { running = false; });
  }, 2_000);
}

void main();
