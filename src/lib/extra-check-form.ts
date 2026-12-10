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
    config = { hostname: f.hostname.trim(), port: f.port ? Number(f.port) : 161, ...(f.community ? { community: f.community } : {}), ...(f.oid.trim() ? { oid: f.oid.trim() } : {}), ...(f.snmpMin !== "" ? { min: Number(f.snmpMin) } : {}), ...(f.snmpMax !== "" ? { max: Number(f.snmpMax) } : {}) };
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

export const NETWORK_PRESETS = ["router", "firewall", "printer", "ups"] as const;
export type NetworkPreset = (typeof NETWORK_PRESETS)[number];

export const SYS_UPTIME_OID = "1.3.6.1.2.1.1.3.0";
export const PRINTER_LIFE_COUNT_OID = "1.3.6.1.2.1.43.10.2.1.4.1.1";
export const UPS_BATTERY_STATUS_OID = "1.3.6.1.2.1.33.1.2.1.0";

export const NETWORK_PRESET_INFO: Record<NetworkPreset, { label: string; detail: string }> = {
  router: { label: "Router/Switch: ping + sysUpTime", detail: "Reachability plus uptime (a reboot shows as a counter reset)." },
  firewall: { label: "Firewall: ping + sysUpTime", detail: "Reachability plus uptime." },
  printer: { label: "Printer: ping + SNMP (prtMarkerLifeCount)", detail: "Reachability plus the page counter (1.3.6.1.2.1.43.10.2.1.4.1.1)." },
  ups: { label: "UPS: ping + SNMP battery status", detail: "Reachability plus upsBatteryStatus (1.3.6.1.2.1.33.1.2.1.0)." },
};

const PRESET_SNMP: Record<NetworkPreset, { oid: string; suffix: string }> = {
  router: { oid: SYS_UPTIME_OID, suffix: "sysUpTime" },
  firewall: { oid: SYS_UPTIME_OID, suffix: "sysUpTime" },
  printer: { oid: PRINTER_LIFE_COUNT_OID, suffix: "prtMarkerLifeCount" },
  ups: { oid: UPS_BATTERY_STATUS_OID, suffix: "battery status" },
};

/** The POST /api/checks bodies (one ping + one SNMP) a network-device preset creates for `hostname`. Pure. */
export function buildNetworkPresetBodies(preset: NetworkPreset, hostname: string, community = "public"): { bodies?: Record<string, unknown>[]; error?: string } {
  const host = hostname.trim();
  if (!host) return { error: "Enter the device's hostname or IP address." };
  const snmp = PRESET_SNMP[preset];
  const base = { ...EMPTY_EXTRA_FORM, hostname: host, community };
  const forms: ExtraCheckForm[] = [
    { ...base, type: "ping", name: `${host} ping` },
    { ...base, type: "snmp", name: `${host} ${snmp.suffix}`, oid: snmp.oid },
  ];
  const bodies: Record<string, unknown>[] = [];
  for (const f of forms) {
    const built = buildExtraCheckBody(f);
    if (!built.body) return { error: built.error };
    bodies.push(built.body);
  }
  return { bodies };
}
