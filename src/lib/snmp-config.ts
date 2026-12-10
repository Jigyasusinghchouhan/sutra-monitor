/**
 * Config validation and form -> request mapping for the 'snmp_interfaces' check (SNMP v2c or v3). Pure and client-safe.
 * Plaintext secrets (`community`, `authPassword`, `privPassword`) only travel to POST /api/checks, which encrypts them into
 * `communityCiphertext` / `authPasswordCiphertext` / `privPasswordCiphertext` (src/lib/secrets.ts) and strips them from every response.
 */
export const SNMP_AUTH_PROTOCOLS = ["MD5", "SHA", "SHA256"] as const;
export const SNMP_PRIV_PROTOCOLS = ["DES", "AES"] as const;
export type SnmpSecurityLevel = "noAuthNoPriv" | "authNoPriv" | "authPriv";

type Result = { ok: true; config: Record<string, unknown> } | { ok: false; error: string };
const fail = (error: string): Result => ({ ok: false, error });
const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : null);

/** Validates everything except the host (the caller runs the SSRF guard on `hostname`). `hostname` must already be validated. */
export function validateSnmpInterfacesFields(c: Record<string, unknown>, hostname: string): Result {
  const port = c.port === undefined || c.port === "" ? 161 : Number(c.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fail("Port must be between 1 and 65535.");
  const timeoutMs = c.timeoutMs === undefined || c.timeoutMs === "" ? 5_000 : Number(c.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 15_000) return fail("SNMP timeout must be between 1000 and 15000 ms.");
  const version = c.version === undefined || c.version === "" ? "2c" : String(c.version);
  if (version !== "2c" && version !== "3") return fail("SNMP version must be 2c or 3.");
  const config: Record<string, unknown> = { hostname, port, version, timeoutMs };

  if (version === "2c") {
    const community = text(c.community, 255);
    if (!community) return fail("Enter the SNMP community string.");
    config.community = community;
  } else {
    const username = text(c.username, 32);
    if (!username || !username.trim()) return fail("Enter the SNMPv3 user name (1 to 32 characters).");
    config.username = username;
    const level: SnmpSecurityLevel = c.securityLevel === "noAuthNoPriv" || c.securityLevel === "authNoPriv" || c.securityLevel === "authPriv" ? c.securityLevel : c.privProtocol ? "authPriv" : c.authProtocol ? "authNoPriv" : "noAuthNoPriv";
    if (level !== "noAuthNoPriv") {
      if (!(SNMP_AUTH_PROTOCOLS as readonly string[]).includes(String(c.authProtocol))) return fail("Authentication protocol must be MD5, SHA or SHA256.");
      const authPassword = text(c.authPassword, 256);
      if (!authPassword || authPassword.length < 8) return fail("The SNMPv3 authentication password must be 8 to 256 characters.");
      config.authProtocol = c.authProtocol;
      config.authPassword = authPassword;
    }
    if (level === "authPriv") {
      if (!(SNMP_PRIV_PROTOCOLS as readonly string[]).includes(String(c.privProtocol))) return fail("Privacy protocol must be DES or AES.");
      const privPassword = text(c.privPassword, 256);
      if (!privPassword || privPassword.length < 8) return fail("The SNMPv3 privacy password must be 8 to 256 characters.");
      config.privProtocol = c.privProtocol;
      config.privPassword = privPassword;
    }
    if (c.contextName !== undefined && c.contextName !== "") {
      const contextName = text(c.contextName, 255);
      if (contextName === null) return fail("Invalid SNMPv3 context name.");
      config.contextName = contextName;
    }
  }

  if (c.watch !== undefined && c.watch !== "") {
    const raw = Array.isArray(c.watch) ? c.watch : typeof c.watch === "string" ? c.watch.split(",") : null;
    if (!raw) return fail("Watched interfaces must be a list of interface names.");
    const names = raw.map((w) => (typeof w === "string" ? w.trim() : "")).filter(Boolean);
    if (names.length > 50 || names.some((n) => n.length > 120 || /[\u0000-\u001f\u007f]/.test(n))) return fail("Watch at most 50 interfaces (names up to 120 characters).");
    if (names.length > 0) config.watch = [...new Set(names)];
  }
  if (c.useBulk === false) config.useBulk = false;
  return { ok: true, config };
}

export type SnmpInterfacesForm = {
  name: string; hostname: string; port: string; version: "2c" | "3"; community: string; username: string; securityLevel: SnmpSecurityLevel;
  authProtocol: string; authPassword: string; privProtocol: string; privPassword: string; watch: string; intervalSec: string;
};
export const EMPTY_SNMP_INTERFACES_FORM: SnmpInterfacesForm = {
  name: "", hostname: "", port: "", version: "2c", community: "", username: "", securityLevel: "authPriv",
  authProtocol: "SHA", authPassword: "", privProtocol: "AES", privPassword: "", watch: "", intervalSec: "60",
};

/** Form -> POST /api/checks body for one device (`serverId` is the network-device server). */
export function buildSnmpInterfacesBody(f: SnmpInterfacesForm, serverId: string): { body?: Record<string, unknown>; error?: string } {
  const name = f.name.trim() || `${f.hostname.trim()} interfaces`;
  if (!f.hostname.trim()) return { error: "Enter the device's hostname or IP address." };
  const intervalSec = Number(f.intervalSec);
  if (!Number.isInteger(intervalSec) || intervalSec < 15 || intervalSec > 3600) return { error: "Poll interval must be between 15 and 3600 seconds." };
  const raw: Record<string, unknown> = {
    hostname: f.hostname.trim(), port: f.port ? Number(f.port) : undefined, version: f.version, watch: f.watch,
    ...(f.version === "2c" ? { community: f.community } : {
      username: f.username.trim(), securityLevel: f.securityLevel,
      ...(f.securityLevel !== "noAuthNoPriv" ? { authProtocol: f.authProtocol, authPassword: f.authPassword } : {}),
      ...(f.securityLevel === "authPriv" ? { privProtocol: f.privProtocol, privPassword: f.privPassword } : {}),
    }),
  };
  const checked = validateSnmpInterfacesFields(raw, f.hostname.trim());
  if (!checked.ok) return { error: checked.error };
  return { body: { checkType: "snmp_interfaces", name, serverId, intervalSec, config: checked.config } };
}

export const SNMP_SECRET_FIELDS = ["community", "authPassword", "privPassword"] as const;
