import dgram from "node:dgram";
import { execFile } from "node:child_process";
import type { Check } from "./incidents.js";
import { guardedLookup, validateTargetHost } from "./net-guard.js";
import { decryptSecret } from "./secrets.js";
import type { ProbeResult } from "./extra-probes.js";
import { SnmpError, SnmpSession } from "./snmp-session.js";
import { credentialsFromConfig } from "./snmp-interfaces.js";

// Agentless probes for network gear (routers, switches, firewalls, printers, UPS): ICMP ping and SNMP v1/v2c GET.
// Both honour the same network policy as every other outbound probe (MONITOR_ALLOW_PRIVATE_TARGETS for LAN devices).

const BLOCKED = "Target blocked by network policy (private/internal destination). Set MONITOR_ALLOW_PRIVATE_TARGETS=true on the worker to monitor LAN devices.";

/** Resolve through the policy guard so the probe talks to the exact address that was checked (no DNS rebinding). */
function resolveGuarded(hostname: string): Promise<string> {
  return new Promise((resolve, reject) => {
    guardedLookup(hostname, { family: 4 }, ((err: NodeJS.ErrnoException | null, address: string) => (err ? reject(err) : resolve(address))) as never);
  });
}

// ---------------------------------------------------------------- ICMP ping

/** Latency in ms from `ping` output ("time=12.3 ms", "time<1ms", Windows "time=3ms"), or null. */
export function parsePingLatency(output: string): number | null {
  const m = /time\s*[=<]\s*([\d.]+)\s*ms/i.exec(output);
  return m ? Number(m[1]) : null;
}

export async function pingProbe(check: Check): Promise<ProbeResult> {
  const hostname = typeof check.config.hostname === "string" ? check.config.hostname : "";
  if (!hostname || !/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(hostname)) return { status: "fail", detail: { error: "Hostname is missing or invalid" } };
  if (!validateTargetHost(hostname).ok) return { status: "fail", detail: { error: BLOCKED } };
  const count = Math.min(Math.max(Number(check.config.count ?? 3) || 3, 1), 10);
  const timeoutSec = Math.min(Math.max(Number(check.config.timeoutSec ?? 3) || 3, 1), 10);
  let address: string;
  try { address = await resolveGuarded(hostname); } catch (error) {
    const code = (error as { code?: string }).code;
    return { status: "fail", detail: { error: code === "EBLOCKEDTARGET" ? BLOCKED : `DNS ${code ?? "lookup failed"}` } };
  }
  const windows = process.platform === "win32";
  const args = windows ? ["-n", String(count), "-w", String(timeoutSec * 1000), address] : ["-c", String(count), "-W", String(timeoutSec), address];
  const started = Date.now();
  return new Promise((resolve) => {
    execFile("ping", args, { timeout: (count * timeoutSec + 5) * 1000, windowsHide: true }, (error, stdout) => {
      const out = String(stdout ?? "");
      const lossMatch = /(\d+(?:\.\d+)?)%\s*(?:packet\s*)?loss/i.exec(out) ?? /\((\d+)%\s*loss\)/i.exec(out);
      const loss = lossMatch ? Number(lossMatch[1]) : null;
      const latency = parsePingLatency(out);
      const maxLoss = Number(check.config.maxLossPercent ?? 50);
      const spawnFailed = error && (error as NodeJS.ErrnoException).code === "ENOENT";
      if (spawnFailed) return resolve({ status: "unknown", detail: { error: "The ping command is not installed on the worker host (install iputils-ping or equivalent)" } });
      const reachable = latency !== null && (loss === null ? !error : loss <= maxLoss);
      resolve({ status: reachable ? "ok" : "fail", latencyMs: latency ?? Date.now() - started, detail: { address, lossPercent: loss, ...(reachable ? {} : { error: loss === 100 ? "No replies (100% packet loss)" : "Host unreachable" }) } });
    });
  });
}

// ---------------------------------------------------------------- SNMP v1/v2c GET (BER, no dependencies)

const len = (n: number) => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const int = (n: number) => { const b: number[] = []; let v = n; do { b.unshift(v & 255); v >>= 8; } while (v > 0); if (b[0] & 128) b.unshift(0); return tlv(0x02, Buffer.from(b)); };

export function encodeOid(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const bytes: number[] = [parts[0] * 40 + parts[1]];
  for (const p of parts.slice(2)) {
    const chunk = [p & 127]; let v = p >>> 7;
    while (v > 0) { chunk.unshift((v & 127) | 128); v >>>= 7; }
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

export function buildSnmpGet(community: string, oid: string, requestId: number, version: 0 | 1): Buffer {
  const varbind = tlv(0x30, Buffer.concat([encodeOid(oid), Buffer.from([0x05, 0x00])]));
  const pdu = tlv(0xa0, Buffer.concat([int(requestId), int(0), int(0), tlv(0x30, varbind)]));
  return tlv(0x30, Buffer.concat([int(version), tlv(0x04, Buffer.from(community)), pdu]));
}

type Tlv = { tag: number; body: Buffer; end: number };
function readTlv(buf: Buffer, at: number): Tlv {
  const tag = buf[at]; let l = buf[at + 1]; let p = at + 2;
  if (l & 128) { const n = l & 127; l = 0; for (let i = 0; i < n; i++) l = l * 256 + buf[p++]; }
  if (p + l > buf.length) throw new Error("Truncated SNMP packet");
  return { tag, body: buf.subarray(p, p + l), end: p + l };
}
const readInt = (b: Buffer) => { let v = 0; for (const x of b) v = v * 256 + x; return b.length && (b[0] & 128) ? v - 2 ** (8 * b.length) : v; };
const decodeOid = (b: Buffer) => { const out = [Math.floor(b[0] / 40), b[0] % 40]; let v = 0; for (const x of b.subarray(1)) { v = v * 128 + (x & 127); if (!(x & 128)) { out.push(v); v = 0; } } return out.join("."); };

export type SnmpValue = { oid: string; type: "integer" | "counter" | "gauge" | "timeticks" | "string" | "oid" | "missing" | "other"; value: number | string | null };
/** Parses a GetResponse; throws on a malformed packet, returns the SNMP error status separately. */
export function parseSnmpResponse(buf: Buffer): { requestId: number; errorStatus: number; value: SnmpValue | null } {
  const msg = readTlv(buf, 0); if (msg.tag !== 0x30) throw new Error("Not an SNMP message");
  const version = readTlv(msg.body, 0); const community = readTlv(msg.body, version.end); const pdu = readTlv(msg.body, community.end);
  if (pdu.tag !== 0xa2) throw new Error("Not a GetResponse");
  const rid = readTlv(pdu.body, 0); const es = readTlv(pdu.body, rid.end); const ei = readTlv(pdu.body, es.end); const vbl = readTlv(pdu.body, ei.end);
  const requestId = readInt(rid.body); const errorStatus = readInt(es.body);
  if (vbl.body.length === 0) return { requestId, errorStatus, value: null };
  const vb = readTlv(vbl.body, 0); const oidT = readTlv(vb.body, 0); const val = readTlv(vb.body, oidT.end);
  const oid = decodeOid(oidT.body);
  let value: SnmpValue;
  switch (val.tag) {
    case 0x02: value = { oid, type: "integer", value: readInt(val.body) }; break;
    case 0x41: case 0x46: value = { oid, type: "counter", value: readInt(val.body) }; break;
    case 0x42: value = { oid, type: "gauge", value: readInt(val.body) }; break;
    case 0x43: value = { oid, type: "timeticks", value: readInt(val.body) }; break;
    case 0x04: value = { oid, type: "string", value: val.body.toString("utf8").replace(/[^\x20-\x7e]/g, "").slice(0, 200) }; break;
    case 0x06: value = { oid, type: "oid", value: decodeOid(val.body) }; break;
    case 0x80: case 0x81: case 0x82: value = { oid, type: "missing", value: null }; break;
    default: value = { oid, type: "other", value: null };
  }
  return { requestId, errorStatus, value };
}

const OID_RE = /^[0-2](\.\d{1,9}){3,40}$/;
const SYS_UPTIME = "1.3.6.1.2.1.1.3.0";

/** SNMPv3 (USM) GET of one OID; shares the min/max range check with the v1/v2c path. */
async function snmpV3Probe(check: Check, hostname: string, port: number, oid: string): Promise<ProbeResult> {
  let creds;
  try { creds = credentialsFromConfig(check.config as Record<string, unknown>); } catch (error) {
    return { status: "unknown", detail: { error: error instanceof Error ? error.message : "Invalid SNMPv3 credentials" } };
  }
  const timeoutMs = Math.min(Math.max(Number(check.config.timeoutMs ?? 5000) || 5000, 1000), 15000);
  const started = Date.now();
  const session = new SnmpSession({ host: hostname, port, timeoutMs, retries: 1 }, creds);
  try {
    const [vb] = await session.get([oid]);
    const latencyMs = Date.now() - started;
    if (!vb || vb.value === null || (typeof vb.value === "object" && !Buffer.isBuffer(vb.value) && "exception" in vb.value)) return { status: "fail", latencyMs, detail: { oid, error: "OID not found on the device" } };
    const v = typeof vb.value === "bigint" ? Number(vb.value) : Buffer.isBuffer(vb.value) ? vb.value.toString("utf8") : (vb.value as number | string);
    const min = check.config.min, max = check.config.max;
    if (typeof v === "number" && ((typeof min === "number" && v < min) || (typeof max === "number" && v > max))) {
      return { status: "fail", latencyMs, detail: { oid, value: v, error: `Value ${v} is outside the allowed range${typeof min === "number" ? ` (min ${min})` : ""}${typeof max === "number" ? ` (max ${max})` : ""}` } };
    }
    return { status: "ok", latencyMs, detail: { oid, value: v, snmpVersion: "3" } };
  } catch (error) {
    return { status: "fail", latencyMs: Date.now() - started, detail: { oid, error: error instanceof SnmpError ? error.message : error instanceof Error ? error.message : "SNMPv3 request failed" } };
  } finally { session.close(); }
}

export async function snmpProbe(check: Check): Promise<ProbeResult> {
  const hostname = typeof check.config.hostname === "string" ? check.config.hostname : "";
  const port = Number(check.config.port ?? 161);
  const oid = typeof check.config.oid === "string" && check.config.oid ? check.config.oid : SYS_UPTIME;
  if (!hostname) return { status: "fail", detail: { error: "Hostname is missing" } };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { status: "fail", detail: { error: "Invalid port" } };
  if (!OID_RE.test(oid)) return { status: "fail", detail: { error: "Invalid OID" } };
  if (!validateTargetHost(hostname).ok) return { status: "fail", detail: { error: BLOCKED } };
  if (check.config.version === "3") return snmpV3Probe(check, hostname, port, oid);
  let community: string;
  try { community = decryptSecret((check.config.communityCiphertext as string | undefined) ?? null) ?? "public"; } catch { return { status: "unknown", detail: { error: "Cannot decrypt the SNMP community (check MONITOR_ENCRYPTION_KEY)" } }; }
  let address: string;
  try { address = await resolveGuarded(hostname); } catch (error) {
    return { status: "fail", detail: { error: (error as { code?: string }).code === "EBLOCKEDTARGET" ? BLOCKED : "DNS lookup failed" } };
  }
  const timeoutMs = Math.min(Math.max(Number(check.config.timeoutMs ?? 5000) || 5000, 1000), 15000);
  const version = check.config.version === "1" ? 0 : 1;
  const requestId = Math.floor(Math.random() * 2_000_000_000) + 1;
  const started = Date.now();
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    let done = false;
    const finish = (r: ProbeResult) => { if (!done) { done = true; clearTimeout(timer); socket.close(); resolve(r); } };
    const timer = setTimeout(() => finish({ status: "fail", latencyMs: timeoutMs, detail: { address, error: `No SNMP response within ${timeoutMs} ms (wrong community, SNMP disabled, or a firewall)` } }), timeoutMs);
    socket.once("error", (e) => finish({ status: "fail", detail: { address, error: e.message } }));
    socket.once("message", (msg, rinfo) => {
      if (rinfo.address !== address) return;
      try {
        const r = parseSnmpResponse(msg);
        if (r.requestId !== requestId) return;
        if (r.errorStatus !== 0 || !r.value || r.value.type === "missing") return finish({ status: "fail", latencyMs: Date.now() - started, detail: { address, oid, error: r.value?.type === "missing" ? "OID not found on the device" : `SNMP error status ${r.errorStatus}` } });
        const v = r.value.value; const min = check.config.min, max = check.config.max;
        if (typeof v === "number" && ((typeof min === "number" && v < min) || (typeof max === "number" && v > max))) {
          return finish({ status: "fail", latencyMs: Date.now() - started, detail: { address, oid, value: v, error: `Value ${v} is outside the allowed range${typeof min === "number" ? ` (min ${min})` : ""}${typeof max === "number" ? ` (max ${max})` : ""}` } });
        }
        finish({ status: "ok", latencyMs: Date.now() - started, detail: { address, oid, value: v, type: r.value.type } });
      } catch (error) { finish({ status: "fail", detail: { address, error: error instanceof Error ? error.message : "Bad SNMP response" } }); }
    });
    socket.send(buildSnmpGet(community, oid, requestId, version), port, address, (err) => { if (err) finish({ status: "fail", detail: { address, error: err.message } }); });
  });
}
