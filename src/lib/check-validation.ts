import { validateSnmpInterfacesFields } from "./snmp-config";
import { encryptSecret } from "./secrets";
import { LAUNCHD_LABEL_RE, WINDOWS_SERVICE_NAME_RE } from "./host-inventory";
import { validateApiFlowConfig } from "./api-flow-config";
import { validateResolvedTarget, validateTargetHost, validateTargetUrl } from "../../apps/worker/src/net-guard";

/**
 * Strict, allow-list validation + normalization of a check's `config` at save time. Unknown keys
 * are dropped (so a client can't smuggle fields such as a pre-baked `authPasswordCiphertext`), and
 * every field is type- and bounds-checked. The worker re-enforces network policy at connect time;
 * this is the first of two layers, not a replacement for the second.
 */

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;

// systemd unit names legitimately contain letters, digits and : _ . @ - \ (the \x2d escape form).
// A leading '-' is rejected outright: the agent passes this to systemctl/journalctl/docker, where it
// would otherwise be parsed as an option.
export const UNIT_NAME_RE = /^[A-Za-z0-9:_.@\\][A-Za-z0-9:_.@\\-]{0,254}$/;
export const PM2_OWNER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;
export const PM2_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
export const CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;

const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection", "keep-alive"]);
/** Mirrors apps/worker/src/extra-probes.ts (the worker cannot import src/lib); a test keeps the two equal. */
export const DNS_RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "TXT"] as const;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const STATUS_SPEC_RE = /^\d{3}(-\d{3})?(\s*,\s*\d{3}(-\d{3})?)*$/;

type Result = { ok: true; config: Record<string, unknown> } | { ok: false; error: string };
const fail = (error: string): Result => ({ ok: false, error });

function str(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

/** `existing` is the stored config on update (lets blank secret fields keep their current encrypted value). */
export async function validateCheckConfig(checkType: string, input: unknown, existing?: Record<string, unknown> | null): Promise<Result> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Config must be an object.");
  const c = input as Record<string, unknown>;

  if (checkType === "api_flow") return validateApiFlowConfig(c, existing);

  if (checkType === "systemd_service" || checkType === "systemd_timer") {
    const unit = str(c.unit, 255);
    if (!unit || !UNIT_NAME_RE.test(unit)) return fail("Invalid systemd unit name.");
    return { ok: true, config: { unit } };
  }

  if (checkType === "windows_service") {
    const service = str(c.service, 255);
    if (!service || !WINDOWS_SERVICE_NAME_RE.test(service)) return fail("Invalid Windows service name (use the short service name, not the display name).");
    return { ok: true, config: { service } };
  }

  if (checkType === "launchd_job") {
    const label = str(c.label, 255);
    if (!label || !LAUNCHD_LABEL_RE.test(label)) return fail("Invalid launchd job label.");
    return { ok: true, config: { label } };
  }

  if (checkType === "docker_container") {
    const container = str(c.container, 255);
    if (!container || !CONTAINER_NAME_RE.test(container)) return fail("Invalid container name.");
    return { ok: true, config: { container } };
  }

  if (checkType === "pm2_process") {
    const owner = str(c.owner, 32), name = str(c.name, 100);
    if (!owner || !PM2_OWNER_RE.test(owner)) return fail("Invalid PM2 owner (OS user name).");
    if (!name || !PM2_NAME_RE.test(name)) return fail("Invalid PM2 process name.");
    return { ok: true, config: { owner, name } };
  }

  if (checkType === "ssl") {
    const hostname = str(c.hostname, 253)?.trim();
    const port = c.port === undefined ? 443 : Number(c.port);
    if (!hostname) return fail("A hostname is required.");
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail("Port must be between 1 and 65535.");
    const host = validateTargetHost(hostname);
    if (!host.ok) return fail(host.error);
    if (/[\s/@?#]/.test(hostname)) return fail("Hostname must be a bare host name (no scheme, path or credentials).");
    const resolved = await validateResolvedTarget(hostname);
    if (!resolved.ok) return fail(resolved.error);
    if (c.warnDays === undefined || c.warnDays === "") return { ok: true, config: { hostname, port } }; // worker default: 14 days
    const warnDays = Number(c.warnDays);
    if (!Number.isInteger(warnDays) || warnDays < 1 || warnDays > 90) return fail("Warn-before-expiry must be between 1 and 90 days.");
    return { ok: true, config: { hostname, port, warnDays } };
  }

  if (checkType === "domain") {
    const domain = str(c.domain, 253)?.trim().toLowerCase().replace(/\.$/, "");
    if (!domain || !DOMAIN_RE.test(domain)) return fail("Enter a registrable domain name such as example.com.");
    const host = validateTargetHost(domain);
    if (!host.ok) return fail(host.error);
    const warnDays = c.warnDays === undefined || c.warnDays === "" ? 30 : Number(c.warnDays);
    if (!Number.isInteger(warnDays) || warnDays < 1 || warnDays > 365) return fail("Warn-before-expiry must be between 1 and 365 days.");
    return { ok: true, config: { domain, warnDays } };
  }

  if (checkType === "dns") {
    const hostname = str(c.hostname, 253)?.trim().toLowerCase();
    if (!hostname || !DOMAIN_RE.test(hostname)) return fail("Enter a valid host name to resolve.");
    const host = validateTargetHost(hostname);
    if (!host.ok) return fail(host.error);
    const recordType = c.recordType === undefined || c.recordType === "" ? "A" : String(c.recordType).toUpperCase();
    if (!(DNS_RECORD_TYPES as readonly string[]).includes(recordType)) return fail("Record type must be one of " + DNS_RECORD_TYPES.join(", ") + ".");
    const config: Record<string, unknown> = { hostname, recordType };
    if (c.expected !== undefined && c.expected !== "") {
      const expected = str(c.expected, 255)?.trim();
      if (!expected || /[\r\n\0]/.test(expected)) return fail("Expected value is limited to 255 characters.");
      config.expected = expected;
    }
    return { ok: true, config };
  }

  if (checkType === "tcp") {
    const hostname = str(c.hostname, 253)?.trim();
    const port = Number(c.port);
    if (!hostname) return fail("A hostname or IP address is required.");
    if (/[\s/@?#]/.test(hostname)) return fail("Hostname must be a bare host name (no scheme, path or credentials).");
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail("Port must be between 1 and 65535.");
    const host = validateTargetHost(hostname);
    if (!host.ok) return fail(host.error);
    const resolved = await validateResolvedTarget(hostname);
    if (!resolved.ok) return fail(resolved.error);
    const timeoutMs = c.timeoutMs === undefined ? 10_000 : Number(c.timeoutMs);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 30_000) return fail("Timeout must be between 1000 and 30000 ms.");
    return { ok: true, config: { hostname, port, timeoutMs } };
  }

  if (checkType === "snmp_interfaces") {
    const hostname = str(c.hostname, 253)?.trim();
    if (!hostname) return fail("A hostname or IP address is required.");
    if (/[\s/@?#]/.test(hostname)) return fail("Hostname must be a bare host name (no scheme, path or credentials).");
    const host = validateTargetHost(hostname);
    if (!host.ok) return fail(host.error);
    const resolved = await validateResolvedTarget(hostname);
    if (!resolved.ok) return fail(resolved.error);
    return validateSnmpInterfacesFields(c, hostname);
  }

  if (checkType === "ping" || checkType === "snmp") {
    const hostname = str(c.hostname, 253)?.trim();
    if (!hostname) return fail("A hostname or IP address is required.");
    if (!/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(hostname)) return fail("Hostname must be a bare host name or IP address.");
    const host = validateTargetHost(hostname);
    if (!host.ok) return fail(host.error);
    const resolved = await validateResolvedTarget(hostname);
    if (!resolved.ok) return fail(resolved.error);
    if (checkType === "ping") {
      const count = c.count === undefined || c.count === "" ? 3 : Number(c.count);
      if (!Number.isInteger(count) || count < 1 || count > 10) return fail("Ping count must be between 1 and 10.");
      return { ok: true, config: { hostname, count } };
    }
    const port = c.port === undefined || c.port === "" ? 161 : Number(c.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail("Port must be between 1 and 65535.");
    const oid = c.oid === undefined || c.oid === "" ? "1.3.6.1.2.1.1.3.0" : str(c.oid, 200)?.trim();
    if (!oid || !/^[0-2](\.\d{1,9}){3,40}$/.test(oid)) return fail("OID must look like 1.3.6.1.2.1.1.3.0.");
    const config: Record<string, unknown> = { hostname, port, oid, version: c.version === "1" ? "1" : "2c" };
    for (const key of ["min", "max"] as const) {
      if (c[key] === undefined || c[key] === "") continue;
      const n = Number(c[key]);
      if (!Number.isFinite(n)) return fail(`${key} must be a number.`);
      config[key] = n;
    }
    if (String(c.version) === "3") {
      // SNMPv3 USM: user name, auth/priv protocol and passwords (sealed by the route: authPassword and privPassword).
      const v3 = validateSnmpInterfacesFields({ ...c, port, version: "3", watch: undefined }, hostname);
      if (!v3.ok) return fail(v3.error);
      const { timeoutMs: _t, ...usm } = v3.config;
      return { ok: true, config: { ...config, ...usm } };
    }
    const community = c.community === undefined || c.community === "" ? "public" : str(c.community, 128);
    if (!community || /[\x00-\x1f]/.test(community)) return fail("SNMP community is limited to 128 characters.");
    config.communityCiphertext = encryptSecret(community);
    return { ok: true, config };
  }

  if (checkType === "heartbeat") {
    const graceSec = c.graceSec === undefined || c.graceSec === "" ? 60 : Number(c.graceSec);
    if (!Number.isInteger(graceSec) || graceSec < 0 || graceSec > 86_400) return fail("Grace period must be between 0 and 86400 seconds.");
    return { ok: true, config: { graceSec } };
  }

  if (checkType === "website") {
    const target = validateTargetUrl(c.url);
    if (!target.ok) return fail(target.error);
    const resolved = await validateResolvedTarget(target.url.hostname);
    if (!resolved.ok) return fail(resolved.error);

    const config: Record<string, unknown> = { url: target.url.toString() };

    const method = c.method === undefined ? "GET" : String(c.method).toUpperCase();
    if (!(HTTP_METHODS as readonly string[]).includes(method)) return fail("Unsupported HTTP method.");
    config.method = method;

    const accepted = c.acceptedStatusCodes === undefined || c.acceptedStatusCodes === "" ? "200-299" : str(c.acceptedStatusCodes, 100);
    if (!accepted || !STATUS_SPEC_RE.test(accepted.trim())) return fail("Accepted status codes must look like 200-299,301.");
    config.acceptedStatusCodes = accepted.trim();

    config.followRedirects = c.followRedirects !== false;
    config.ignoreTlsErrors = c.ignoreTlsErrors === true;

    const timeoutMs = c.timeoutMs === undefined ? 10_000 : Number(c.timeoutMs);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 30_000) return fail("Timeout must be between 1000 and 30000 ms.");
    config.timeoutMs = timeoutMs;

    if (c.headers !== undefined && c.headers !== null) {
      if (typeof c.headers !== "object" || Array.isArray(c.headers)) return fail("Headers must be an object.");
      const entries = Object.entries(c.headers as Record<string, unknown>);
      if (entries.length > 20) return fail("At most 20 custom headers are allowed.");
      const headers: Record<string, string> = {};
      for (const [name, value] of entries) {
        if (!HEADER_NAME_RE.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase())) return fail(`Header "${name.slice(0, 40)}" is not allowed.`);
        if (typeof value !== "string" || value.length > 2048 || /[\r\n\0]/.test(value)) return fail(`Invalid value for header "${name}".`);
        headers[name] = value;
      }
      if (Object.keys(headers).length > 0) config.headers = headers;
    }

    if (c.body !== undefined && c.body !== "") {
      const body = str(c.body, 10_000);
      if (body === null) return fail("Request body is limited to 10,000 characters.");
      config.body = body;
    }

    if (c.keyword !== undefined && c.keyword !== "") {
      const keyword = str(c.keyword, 500);
      if (keyword === null) return fail("Keyword is limited to 500 characters.");
      config.keyword = keyword;
      config.keywordType = c.keywordType === "not_contains" ? "not_contains" : "contains";
    }

    if (c.jsonPath !== undefined && c.jsonPath !== "") {
      const jsonPath = str(c.jsonPath, 200);
      if (!jsonPath || !/^[A-Za-z0-9_.\[\]-]+$/.test(jsonPath)) return fail("JSON path may only contain letters, digits and . _ - [ ].");
      config.jsonPath = jsonPath;
      const expected = c.jsonExpectedValue === undefined ? "" : str(c.jsonExpectedValue, 200);
      if (expected === null) return fail("Expected JSON value is limited to 200 characters.");
      config.jsonExpectedValue = expected;
    }

    if (c.authUsername !== undefined && c.authUsername !== "") {
      const username = str(c.authUsername, 200);
      if (!username || /[:\r\n\0]/.test(username)) return fail("Invalid basic-auth username.");
      config.authUsername = username;
      if (c.authPassword !== undefined) {
        const password = str(c.authPassword, 500);
        if (password === null) return fail("Basic-auth password is limited to 500 characters.");
        config.authPassword = password; // plaintext only in transit to the route, which encrypts it
      }
    }

    return { ok: true, config };
  }

  return fail("Unsupported check type.");
}
