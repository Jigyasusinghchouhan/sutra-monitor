/** Form state -> POST /api/checks body for the non-HTTP check types (ssl, domain, dns, tcp, heartbeat). Pure, unit-tested. */
export const EXTRA_CHECK_TYPES = ["ssl", "domain", "dns", "tcp", "ping", "snmp", "heartbeat"] as const;
export type ExtraCheckType = (typeof EXTRA_CHECK_TYPES)[number];

export const EXTRA_CHECK_LABELS: Record<ExtraCheckType, string> = {
  ssl: "SSL certificate expiry", domain: "Domain expiry (RDAP)", dns: "DNS resolution", tcp: "TCP port", ping: "Ping (ICMP)", snmp: "SNMP (network device)", heartbeat: "Cron / heartbeat",
};

export type ExtraCheckForm = {
  type: ExtraCheckType; name: string; hostname: string; port: string; domain: string; recordType: string; expected: string;
  warnDays: string; graceSec: string; periodMin: string; community: string; oid: string; snmpMin: string; snmpMax: string;
  failureThreshold: string; retryIntervalSec: string; confirmations: string; flapCooldownMinutes: string;
};

export const EMPTY_EXTRA_FORM: ExtraCheckForm = {
  type: "tcp", name: "", hostname: "", port: "", domain: "", recordType: "A", expected: "", warnDays: "", graceSec: "60", periodMin: "60", community: "", oid: "", snmpMin: "", snmpMax: "",
  failureThreshold: "2", retryIntervalSec: "", confirmations: "0", flapCooldownMinutes: "",
};

/** Sensible probe interval per type: SSL/domain change slowly, the rest are cheap. */
const DEFAULT_INTERVAL_SEC: Record<ExtraCheckType, number> = { ssl: 21_600, domain: 43_200, dns: 300, tcp: 60, ping: 60, snmp: 60, heartbeat: 3_600 };

export function buildExtraCheckBody(f: ExtraCheckForm): { body?: Record<string, unknown>; error?: string } {
  const name = f.name.trim();
  if (!name) return { error: "Give the check a name." };
  let config: Record<string, unknown>;
  let intervalSec = DEFAULT_INTERVAL_SEC[f.type];
  if (f.type === "ssl") {
    if (!f.hostname.trim()) return { error: "Enter a hostname." };
    config = { hostname: f.hostname.trim(), port: f.port ? Number(f.port) : 443, ...(f.warnDays ? { warnDays: Number(f.warnDays) } : {}) };
  } else if (f.type === "domain") {
    if (!f.domain.trim()) return { error: "Enter a domain such as example.com." };
    config = { domain: f.domain.trim(), ...(f.warnDays ? { warnDays: Number(f.warnDays) } : {}) };
  } else if (f.type === "dns") {
    if (!f.hostname.trim()) return { error: "Enter a hostname to resolve." };
    config = { hostname: f.hostname.trim(), recordType: f.recordType, ...(f.expected.trim() ? { expected: f.expected.trim() } : {}) };
  } else if (f.type === "tcp") {
    if (!f.hostname.trim()) return { error: "Enter a hostname or IP address." };
    if (!f.port) return { error: "Enter a port." };
    config = { hostname: f.hostname.trim(), port: Number(f.port) };
  } else if (f.type === "ping") {
    if (!f.hostname.trim()) return { error: "Enter a hostname or IP address." };
    config = { hostname: f.hostname.trim() };
  } else if (f.type === "snmp") {
    if (!f.hostname.trim()) return { error: "Enter the device hostname or IP address." };
    config = { hostname: f.hostname.trim(), ...(f.port ? { port: Number(f.port) } : {}), ...(f.community ? { community: f.community } : {}), ...(f.oid.trim() ? { oid: f.oid.trim() } : {}), ...(f.snmpMin !== "" ? { min: Number(f.snmpMin) } : {}), ...(f.snmpMax !== "" ? { max: Number(f.snmpMax) } : {}) };
  } else {
    const minutes = Number(f.periodMin);
    if (!Number.isFinite(minutes) || minutes < 0.5) return { error: "Expected check-in period must be at least 0.5 minutes." };
    intervalSec = Math.round(minutes * 60);
    config = { graceSec: f.graceSec === "" ? 60 : Number(f.graceSec) };
  }
  const body: Record<string, unknown> = {
    name, checkType: f.type, serverId: null, config, intervalSec,
    failureThreshold: f.failureThreshold ? Number(f.failureThreshold) : f.type === "heartbeat" ? 1 : 2,
    confirmations: f.confirmations ? Number(f.confirmations) : 0,
    retryIntervalSec: f.retryIntervalSec ? Number(f.retryIntervalSec) : null,
    flapCooldownMinutes: f.flapCooldownMinutes === "" ? null : Number(f.flapCooldownMinutes),
  };
  return { body };
}

/** The URL a cron job should call. `origin` is the dashboard origin (window.location.origin in the browser). */
export function heartbeatPingUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, "")}/api/heartbeat/${token}`;
}
