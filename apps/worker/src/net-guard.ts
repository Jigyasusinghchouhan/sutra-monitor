// SSRF guard shared by the web app (validation when a check/webhook is saved) and the worker
// (enforcement when it actually connects). Pure Node built-ins only, so both can import it.
//
// Two layers are required and neither is sufficient alone:
//   1. validateTargetUrl(): cheap, synchronous, rejects bad schemes, credentials-in-URL, blocked
//      hostnames and literal private/loopback/metadata IPs.
//   2. guardedLookup(): plugged into the socket's DNS lookup, so the address that is actually
//      connected to is checked at connect time. This is what defeats DNS rebinding (a hostname that
//      resolved publicly when saved but resolves to 169.254.169.254 when probed) and what stops a
//      public host's redirect from landing somewhere internal (each hop re-resolves through here).

import dns from "node:dns";
import net from "node:net";

/** Escape hatch for monitoring genuinely internal sites. Off by default; must be set explicitly. */
export function privateTargetsAllowed(): boolean {
  return process.env.MONITOR_ALLOW_PRIVATE_TARGETS === "true";
}

/** Narrow, safer opt-in for companies that monitor their own internal sites: allows ONLY the private ranges
 * (RFC1918 10/8, 172.16/12, 192.168/16, CGNAT 100.64/10, IPv6 ULA fc00::/7) while still blocking loopback, link-local
 * (which includes the cloud metadata endpoint 169.254.169.254), multicast, reserved and "this network". */
export function internalNetworksAllowed(): boolean {
  return process.env.MONITOR_ALLOW_INTERNAL_NETWORKS === "true";
}

const V4_INTERNAL_OK: Array<[string, number]> = [["10.0.0.0", 8], ["100.64.0.0", 10], ["172.16.0.0", 12], ["192.168.0.0", 16]];

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

const V4_BLOCKED: Array<[string, number]> = [
  ["0.0.0.0", 8],          // "this" network
  ["10.0.0.0", 8],         // RFC1918
  ["100.64.0.0", 10],      // carrier-grade NAT
  ["127.0.0.0", 8],        // loopback
  ["169.254.0.0", 16],     // link-local incl. cloud metadata (169.254.169.254, ECS task creds)
  ["172.16.0.0", 12],      // RFC1918
  ["192.0.0.0", 24],       // IETF protocol assignments
  ["192.0.2.0", 24],       // TEST-NET-1
  ["192.88.99.0", 24],     // 6to4 relay
  ["192.168.0.0", 16],     // RFC1918
  ["198.18.0.0", 15],      // benchmarking
  ["198.51.100.0", 24],    // TEST-NET-2
  ["203.0.113.0", 24],     // TEST-NET-3
  ["224.0.0.0", 4],        // multicast
  ["240.0.0.0", 4],        // reserved + broadcast
];

function inV4(value: number, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) === (ipv4ToInt(base) & mask);
}

function isBlockedV4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  if (internalNetworksAllowed() && V4_INTERNAL_OK.some(([base, bits]) => inV4(value, base, bits))) return false;
  return V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) === (ipv4ToInt(base) & mask);
  });
}

/** Expand any valid IPv6 text form (including embedded dotted IPv4) to a 128-bit BigInt. */
function ipv6ToBigInt(ip: string): bigint | null {
  let text = ip.toLowerCase();
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const v4 = ipv4ToInt(dotted[1]);
    text = text.replace(dotted[1], `${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  let result = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    result = (result << 16n) | BigInt(parseInt(group, 16));
  }
  return result;
}

const V6_BLOCKED: Array<[bigint, number]> = [
  [0n, 128],                                   // ::
  [1n, 128],                                   // ::1
  [0x0100n << 112n, 64],                       // 100::/64 discard-only
  [0x20010000n << 96n, 32],                    // 2001::/32 Teredo
  [0x20010db8n << 96n, 32],                    // 2001:db8::/32 documentation
  [0x2002n << 112n, 16],                       // 2002::/16 6to4
  [0xfc00n << 112n, 7],                        // fc00::/7 unique local
  [0xfe80n << 112n, 10],                       // fe80::/10 link-local
  [0xfec0n << 112n, 10],                       // fec0::/10 site-local (deprecated)
  [0xffn << 120n, 8],                          // ff00::/8 multicast
];

function isBlockedV6(ip: string): boolean {
  const value = ipv6ToBigInt(ip);
  if (value === null) return true; // unparseable → fail closed
  const embeddedV4 = (v: bigint) => `${Number((v >> 24n) & 0xffn)}.${Number((v >> 16n) & 0xffn)}.${Number((v >> 8n) & 0xffn)}.${Number(v & 0xffn)}`;
  if ((value >> 32n) === 0xffffn) return isBlockedV4(embeddedV4(value));           // ::ffff:a.b.c.d (IPv4-mapped)
  if ((value >> 32n) === (0x0064ff9bn << 64n)) return isBlockedV4(embeddedV4(value)); // 64:ff9b::/96 NAT64
  if (internalNetworksAllowed() && (value >> 121n) === (0xfc00n << 112n >> 121n)) return false; // fc00::/7 unique-local
  return V6_BLOCKED.some(([base, bits]) => {
    const shift = BigInt(128 - bits);
    return (value >> shift) === (base >> shift);
  });
}

export function isBlockedAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return isBlockedV4(ip);
  if (net.isIPv6(ip)) return isBlockedV6(ip);
  return true; // not an IP at all → fail closed
}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".lan", ".intranet", ".corp"];
const BLOCKED_HOSTS = new Set(["localhost", "metadata", "metadata.google.internal", "instance-data", "instance-data.ec2.internal"]);

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(host)) return true;
  if (internalNetworksAllowed()) return host.endsWith(".localhost"); // internal DNS names are fine; the resolved ADDRESS is still checked
  return BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export type TargetCheck = { ok: true; url: URL } | { ok: false; error: string };

/** Synchronous structural validation of a monitored URL. Does not resolve DNS. */
export function validateTargetUrl(raw: unknown, options: { httpsOnly?: boolean } = {}): TargetCheck {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return { ok: false, error: "A URL is required (max 2048 characters)." };
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return { ok: false, error: "Not a valid URL." }; }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && !options.httpsOnly)) {
    return { ok: false, error: options.httpsOnly ? "Only https:// URLs are allowed." : "Only http:// and https:// URLs are allowed." };
  }
  if (url.username || url.password) return { ok: false, error: "Credentials in the URL are not allowed; use the Basic auth fields." };
  return validateTargetHost(url.hostname, url);
}

/** Validates a bare hostname (also used for the SSL check). `url` is passed through on success. */
export function validateTargetHost(hostname: string, url?: URL): TargetCheck {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (!host) return { ok: false, error: "A hostname is required." };
  if (privateTargetsAllowed()) return { ok: true, url: url ?? new URL(`https://${hostname}`) };
  if (isBlockedHostname(host)) return { ok: false, error: "Internal hostnames are not allowed as monitoring targets." };
  if (net.isIP(host) && isBlockedAddress(host)) return { ok: false, error: "Private, loopback, link-local and cloud-metadata addresses are not allowed as monitoring targets." };
  return { ok: true, url: url ?? new URL(`https://${hostname}`) };
}

/** Save-time check: resolves the name and rejects it if ANY address is blocked. A resolution
 * failure is allowed here (transient DNS shouldn't block saving) — connect-time enforcement still applies. */
export async function validateResolvedTarget(hostname: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (privateTargetsAllowed() || net.isIP(hostname.replace(/^\[|\]$/g, ""))) return { ok: true };
  try {
    const addresses = await dns.promises.lookup(hostname, { all: true });
    const bad = addresses.find((a) => isBlockedAddress(a.address));
    if (bad) return { ok: false, error: `${hostname} resolves to a private/internal address, which is not allowed.` };
  } catch { /* unresolved: enforced again at connect time */ }
  return { ok: true };
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void;

/** Drop-in `lookup` for net/tls/undici connect options: resolves normally, then refuses to hand
 * the socket any blocked address. Runs on every connection, including each redirect hop. */
export function guardedLookup(hostname: string, options: dns.LookupOptions | number | undefined, callback: LookupCallback): void {
  const opts: dns.LookupOptions = typeof options === "object" && options !== null ? options : { family: typeof options === "number" ? options : 0 };
  dns.lookup(hostname, { ...opts, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const list = addresses as dns.LookupAddress[];
    if (!privateTargetsAllowed()) {
      const bad = list.find((a) => isBlockedAddress(a.address));
      if (bad) return callback(Object.assign(new Error(`Blocked address ${bad.address} for host ${hostname}`), { code: "EBLOCKEDTARGET" }) as NodeJS.ErrnoException);
    }
    if (opts.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}
