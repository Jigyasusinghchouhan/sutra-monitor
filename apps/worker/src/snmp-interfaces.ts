import type { PoolClient } from "pg";
import type { Check } from "./incidents.js";
import type { ProbeResult } from "./extra-probes.js";
import { decryptSecret } from "./secrets.js";
import { oidStartsWith, type VarBind } from "./snmp-ber.js";
import { SnmpError, SnmpSession, type SnmpCredentials } from "./snmp-session.js";
import { AUTH_PROTOCOLS, PRIV_PROTOCOLS, type AuthProtocol, type PrivProtocol } from "./snmp-v3.js";

// 'snmp_interfaces' check: walks IF-MIB over SNMP v2c/v3, derives bits/sec from counter deltas and stores a sample per interface.

const IF = {
  descr: "1.3.6.1.2.1.2.2.1.2", operStatus: "1.3.6.1.2.1.2.2.1.8", speed: "1.3.6.1.2.1.2.2.1.5", inOctets: "1.3.6.1.2.1.2.2.1.10", outOctets: "1.3.6.1.2.1.2.2.1.16",
  name: "1.3.6.1.2.1.31.1.1.1.1", hcIn: "1.3.6.1.2.1.31.1.1.1.6", hcOut: "1.3.6.1.2.1.31.1.1.1.10", highSpeed: "1.3.6.1.2.1.31.1.1.1.15", alias: "1.3.6.1.2.1.31.1.1.1.18",
} as const;
const SYS_UPTIME = "1.3.6.1.2.1.1.3.0";
export const MAX_INTERFACES = 256;
const RETENTION_DAYS = 14;
const TWO_32 = 2n ** 32n;

// ---------------------------------------------------------------- pure rate math

export type CounterSample = { inOctets: bigint; outOctets: bigint; bits: 32 | 64; at: number /* epoch ms */ };

/** Octets since `prev`, or null when the counter was reset (a 64-bit counter went backwards, or a 32-bit wrap implies an impossible rate). */
export function counterDelta(prev: bigint, cur: bigint, bits: 32 | 64, dtSec: number, speedBps: number | null): bigint | null {
  if (cur >= prev) return cur - prev;
  if (bits === 64) return null;
  const wrapped = cur + TWO_32 - prev;
  // A "wrap" that would need far more than line rate is really a reset (e.g. the device rebooted).
  if (speedBps && speedBps > 0 && dtSec > 0 && Number(wrapped) * 8 / dtSec > speedBps * 1.5) return null;
  return wrapped;
}

export type Rate = { inBps: number | null; outBps: number | null };

/** bits/sec between two samples. null when it cannot be known honestly: no previous sample, source switched between 32/64-bit,
 * clock too close/too far apart, counter reset, or a 32-bit counter that can wrap more than once per interval at this link speed. */
export function computeRate(prev: CounterSample | null, cur: CounterSample, speedBps: number | null, maxGapSec: number): Rate {
  const none: Rate = { inBps: null, outBps: null };
  if (!prev || prev.bits !== cur.bits) return none;
  const dtSec = (cur.at - prev.at) / 1000;
  if (!(dtSec >= 1) || dtSec > maxGapSec) return none;
  if (cur.bits === 32 && speedBps && speedBps > 0 && Number(TWO_32) * 8 / speedBps < dtSec) return none; // can wrap more than once: ambiguous
  const rate = (p: bigint, c: bigint) => {
    const d = counterDelta(p, c, cur.bits, dtSec, speedBps);
    return d === null ? null : Number(d) * 8 / dtSec;
  };
  return { inBps: rate(prev.inOctets, cur.inOctets), outBps: rate(prev.outOctets, cur.outOctets) };
}

// ---------------------------------------------------------------- table assembly

export type InterfaceReading = {
  ifIndex: number; name: string; alias: string | null; operStatus: number; speedBps: number | null;
  inOctets: bigint | null; outOctets: bigint | null; bits: 32 | 64;
};

const toNum = (v: unknown): number | null => (typeof v === "bigint" || typeof v === "number" ? Number(v) : null);
const toBig = (v: unknown): bigint | null => (typeof v === "bigint" ? v : typeof v === "number" ? BigInt(Math.trunc(v)) : null);
const toText = (v: unknown, max: number): string | null => {
  const s = Buffer.isBuffer(v) ? v.toString("utf8") : typeof v === "string" ? v : null;
  const clean = s?.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return clean ? clean.slice(0, max) : null;
};

function column(rows: VarBind[], prefix: string): Map<number, unknown> {
  const out = new Map<number, unknown>();
  for (const vb of rows) {
    if (!oidStartsWith(vb.oid, prefix)) continue;
    const index = Number(vb.oid.slice(prefix.length + 1));
    if (Number.isInteger(index) && index > 0) out.set(index, vb.value);
  }
  return out;
}

/** Joins the per-column walks into one reading per ifIndex, preferring 64-bit ifHC counters over the 32-bit ones. */
export function assembleInterfaces(cols: Record<keyof typeof IF, VarBind[]>): InterfaceReading[] {
  const descr = column(cols.descr, IF.descr), name = column(cols.name, IF.name), alias = column(cols.alias, IF.alias);
  const oper = column(cols.operStatus, IF.operStatus), speed = column(cols.speed, IF.speed), high = column(cols.highSpeed, IF.highSpeed);
  const in32 = column(cols.inOctets, IF.inOctets), out32 = column(cols.outOctets, IF.outOctets);
  const in64 = column(cols.hcIn, IF.hcIn), out64 = column(cols.hcOut, IF.hcOut);
  const readings: InterfaceReading[] = [];
  for (const index of [...oper.keys()].sort((a, b) => a - b).slice(0, MAX_INTERFACES)) {
    const hc = in64.has(index) && out64.has(index) && toBig(in64.get(index)) !== null && toBig(out64.get(index)) !== null;
    const hi = toNum(high.get(index)), lo = toNum(speed.get(index));
    const speedBps = hi && hi > 0 ? hi * 1_000_000 : lo && lo > 0 ? lo : null; // ifHighSpeed is Mbit/s and does not saturate at 4.29 Gbit/s
    readings.push({
      ifIndex: index,
      name: toText(name.get(index), 120) ?? toText(descr.get(index), 120) ?? `if${index}`,
      alias: toText(alias.get(index), 255),
      operStatus: toNum(oper.get(index)) ?? 4,
      speedBps,
      inOctets: toBig((hc ? in64 : in32).get(index)), outOctets: toBig((hc ? out64 : out32).get(index)),
      bits: hc ? 64 : 32,
    });
  }
  return readings;
}

export const OPER_STATUS_NAMES: Record<number, string> = { 1: "up", 2: "down", 3: "testing", 4: "unknown", 5: "dormant", 6: "notPresent", 7: "lowerLayerDown" };

/** Names from config.watch that are missing or not operationally up. */
export function watchedProblems(readings: InterfaceReading[], watch: string[]): string[] {
  const problems: string[] = [];
  for (const wanted of watch) {
    const found = readings.find((r) => r.name === wanted || String(r.ifIndex) === wanted);
    if (!found) problems.push(`${wanted}: not found on the device`);
    else if (found.operStatus !== 1) problems.push(`${found.name}: ${OPER_STATUS_NAMES[found.operStatus] ?? "not up"}`);
  }
  return problems;
}

// ---------------------------------------------------------------- config -> credentials

export function credentialsFromConfig(config: Record<string, unknown>, decrypt: (v: string | null) => string | null = decryptSecret): SnmpCredentials {
  const secret = (cipherKey: string, plainKey?: string): string | undefined => {
    const c = config[cipherKey];
    if (typeof c === "string" && c) return decrypt(c) ?? undefined;
    const p = plainKey ? config[plainKey] : undefined;
    return typeof p === "string" && p ? p : undefined;
  };
  if (config.version === "3") {
    const userName = typeof config.username === "string" ? config.username : "";
    if (!userName) throw new Error("SNMPv3 user name is missing");
    const authProtocol = AUTH_PROTOCOLS.includes(config.authProtocol as AuthProtocol) ? (config.authProtocol as AuthProtocol) : undefined;
    const privProtocol = PRIV_PROTOCOLS.includes(config.privProtocol as PrivProtocol) ? (config.privProtocol as PrivProtocol) : undefined;
    const authPassword = authProtocol ? secret("authPasswordCiphertext") : undefined;
    const privPassword = privProtocol ? secret("privPasswordCiphertext") : undefined;
    if (authProtocol && !authPassword) throw new Error("SNMPv3 authentication password is missing");
    if (privProtocol && !privPassword) throw new Error("SNMPv3 privacy password is missing");
    return { version: "3", userName, authProtocol, authPassword, privProtocol, privPassword, contextName: typeof config.contextName === "string" ? config.contextName : undefined };
  }
  const community = secret("communityCiphertext", "community");
  if (!community) throw new Error("SNMP community is missing");
  return { version: "2c", community };
}

// ---------------------------------------------------------------- probe

type Latest = Map<number, { inOctets: bigint | null; outOctets: bigint | null; bits: 32 | 64; at: number }>;

async function loadLatest(client: PoolClient, checkId: string): Promise<Latest> {
  const r = await client.query(
    `SELECT DISTINCT ON (if_index) if_index, in_octets, out_octets, counter_bits, EXTRACT(EPOCH FROM sampled_at) * 1000 AS at_ms
     FROM network_interface_samples WHERE check_id = $1 AND sampled_at > now() - interval '1 day' ORDER BY if_index, sampled_at DESC`, [checkId]);
  const m: Latest = new Map();
  for (const row of r.rows) m.set(Number(row.if_index), { inOctets: row.in_octets === null ? null : BigInt(row.in_octets), outOctets: row.out_octets === null ? null : BigInt(row.out_octets), bits: Number(row.counter_bits) === 64 ? 64 : 32, at: Number(row.at_ms) });
  return m;
}

export async function snmpInterfacesProbe(client: PoolClient, check: Check): Promise<ProbeResult> {
  const cfg = check.config as Record<string, unknown>;
  const hostname = typeof cfg.hostname === "string" ? cfg.hostname : "";
  if (!hostname) return { status: "fail", detail: { error: "Hostname is missing" } };
  let creds: SnmpCredentials;
  try { creds = credentialsFromConfig(cfg); } catch (error) { return { status: "fail", detail: { error: error instanceof Error ? error.message : "Invalid SNMP credentials" } }; }
  const watch = Array.isArray(cfg.watch) ? cfg.watch.filter((w): w is string => typeof w === "string").slice(0, 50) : [];
  const started = Date.now();
  const session = new SnmpSession({ host: hostname, port: Number(cfg.port) || 161, timeoutMs: Number(cfg.timeoutMs) || 5_000, retries: 1 }, creds);
  try {
    const uptime = await session.get([SYS_UPTIME]); // reachability + (v3) engine discovery before the walks
    const cols = {} as Record<keyof typeof IF, VarBind[]>;
    for (const key of Object.keys(IF) as Array<keyof typeof IF>) {
      cols[key] = await session.walk(IF[key], { maxRows: MAX_INTERFACES, maxRepetitions: 25, useBulk: cfg.useBulk !== false });
    }
    const readings = assembleInterfaces(cols);
    if (readings.length === 0) return { status: "fail", latencyMs: Date.now() - started, detail: { error: "The device returned no interfaces (is the IF-MIB visible to this SNMP user/community?)" } };
    const now = Date.now();
    const previous = await loadLatest(client, check.id);
    const maxGapSec = Math.max(check.intervalSec * 10, 900);
    for (const r of readings) {
      const prev = previous.get(r.ifIndex);
      const prevSample = prev && prev.inOctets !== null && prev.outOctets !== null ? { inOctets: prev.inOctets, outOctets: prev.outOctets, bits: prev.bits, at: prev.at } : null;
      const rate = r.inOctets !== null && r.outOctets !== null
        ? computeRate(prevSample, { inOctets: r.inOctets, outOctets: r.outOctets, bits: r.bits, at: now }, r.speedBps, maxGapSec)
        : { inBps: null, outBps: null };
      await client.query(
        `INSERT INTO network_interface_samples (check_id, if_index, sampled_at, if_name, if_alias, oper_status, speed_bps, in_octets, out_octets, counter_bits, in_bps, out_bps)
         VALUES ($1, $2, to_timestamp($3 / 1000.0), $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING`,
        [check.id, r.ifIndex, now, r.name, r.alias, r.operStatus, r.speedBps, r.inOctets?.toString() ?? null, r.outOctets?.toString() ?? null, r.bits, rate.inBps, rate.outBps]);
    }
    await client.query("DELETE FROM network_interface_samples WHERE check_id = $1 AND sampled_at < now() - make_interval(days => $2)", [check.id, RETENTION_DAYS]);
    const problems = watchedProblems(readings, watch);
    const up = readings.filter((r) => r.operStatus === 1).length;
    return {
      status: problems.length ? "fail" : "ok", latencyMs: Date.now() - started,
      detail: { interfaces: readings.length, up, down: readings.length - up, snmpVersion: creds.version, sysUpTimeTicks: uptime[0] ? String(uptime[0].value) : undefined, ...(problems.length ? { error: problems.slice(0, 5).join("; ") } : {}) },
    };
  } catch (error) {
    const message = error instanceof SnmpError ? error.message : error instanceof Error ? error.message : "SNMP interface poll failed";
    return { status: "fail", latencyMs: Date.now() - started, detail: { error: message } };
  } finally {
    session.close();
  }
}
