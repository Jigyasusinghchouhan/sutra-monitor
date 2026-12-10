import dgram from "node:dgram";
import { randomInt } from "node:crypto";
import net from "node:net";
import {
  compareOids, decodeInteger, encodeInteger, encodeOctets, encodeSequence, oidStartsWith, readChildren, readTlv, TAG, type VarBind,
} from "./snmp-ber.js";
import { guardedLookup, validateTargetHost } from "./net-guard.js";
import {
  buildV3Request, deriveLocalizedKey, encodePdu, FLAG_AUTH, FLAG_PRIV, openScopedPdu, parsePduBody, parseV3Message, USM_NOT_IN_TIME_WINDOW, USM_REPORTS, verifyAuth,
  type AuthProtocol, type EngineState, type PrivProtocol, type V3Auth, type V3Priv,
} from "./snmp-v3.js";

// SNMP v2c and v3 client over UDP: GET, GETNEXT, GETBULK and a subtree walk. Every destination goes through net-guard.

export type SnmpCredentials =
  | { version: "2c"; community: string }
  | { version: "3"; userName: string; authProtocol?: AuthProtocol; authPassword?: string; privProtocol?: PrivProtocol; privPassword?: string; contextName?: string };

export type SnmpOptions = { host: string; port?: number; timeoutMs?: number; retries?: number };

export class SnmpError extends Error {
  constructor(message: string, readonly kind: "timeout" | "protocol" | "auth" | "blocked" | "agent" = "protocol") { super(message); }
}

const ERROR_STATUS = ["noError", "tooBig", "noSuchName", "badValue", "readOnly", "genErr", "noAccess", "wrongType", "wrongLength", "wrongEncoding", "wrongValue", "noCreation", "inconsistentValue", "resourceUnavailable", "commitFailed", "undoFailed", "authorizationError", "notWritable", "inconsistentName"];

type Pending = { resolve: (msg: Buffer) => void; match: (msg: Buffer) => boolean };

export class SnmpSession {
  private socket?: dgram.Socket;
  private address?: string;
  private pending: Pending[] = [];
  private engine?: EngineState & { syncedAt: number };
  private auth?: V3Auth;
  private priv?: V3Priv;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly port: number;

  constructor(private readonly options: SnmpOptions, private readonly creds: SnmpCredentials) {
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? 5_000, 500), 30_000);
    this.retries = Math.min(Math.max(options.retries ?? 1, 0), 3);
    this.port = options.port ?? 161;
  }

  private async open() {
    if (this.socket) return;
    const host = this.options.host;
    if (!validateTargetHost(host).ok) throw new SnmpError("Target blocked by network policy (private/internal destination)", "blocked");
    const resolved = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      guardedLookup(host, {}, (error, address, family) => {
        if (error) return reject(error);
        resolve({ address: String(address), family: family ?? (net.isIPv6(String(address)) ? 6 : 4) });
      });
    }).catch((error: NodeJS.ErrnoException) => {
      throw new SnmpError(error.code === "EBLOCKEDTARGET" ? "Target blocked by network policy (private/internal destination)" : `Cannot resolve ${host}: ${error.message}`, error.code === "EBLOCKEDTARGET" ? "blocked" : "protocol");
    });
    this.address = resolved.address;
    const socket = dgram.createSocket(resolved.family === 6 ? "udp6" : "udp4");
    socket.on("message", (msg, rinfo) => {
      if (rinfo.address !== this.address || rinfo.port !== this.port) return; // ignore datagrams from anyone else
      const index = this.pending.findIndex((p) => { try { return p.match(msg); } catch { return false; } });
      if (index >= 0) this.pending.splice(index, 1)[0].resolve(msg);
    });
    socket.on("error", () => undefined); // send errors surface as timeouts; avoids an unhandled 'error' crash
    this.socket = socket;
  }

  close() {
    try { this.socket?.close(); } catch { /* already closed */ }
    this.socket = undefined;
  }

  private exchange(packet: Buffer, match: (msg: Buffer) => boolean): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const entry: Pending = { resolve: (m) => { clearTimeout(timer); resolve(m); }, match };
      const timer = setTimeout(() => {
        this.pending = this.pending.filter((p) => p !== entry);
        reject(new SnmpError(`No SNMP response from ${this.options.host}:${this.port} within ${this.timeoutMs} ms`, "timeout"));
      }, this.timeoutMs);
      this.pending.push(entry);
      this.socket?.send(packet, this.port, this.address, (error) => {
        if (error) { clearTimeout(timer); this.pending = this.pending.filter((p) => p !== entry); reject(new SnmpError(`UDP send failed: ${error.message}`, "protocol")); }
      });
    });
  }

  private async exchangeWithRetry(packet: Buffer, match: (msg: Buffer) => boolean): Promise<Buffer> {
    let last: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      try { return await this.exchange(packet, match); } catch (error) {
        last = error;
        if (!(error instanceof SnmpError) || error.kind !== "timeout") throw error;
      }
    }
    throw last;
  }

  /** One request/response. Returns the response varbinds; throws SnmpError for agent errors. */
  private async request(pduTag: number, a: number, b: number, oids: string[]): Promise<VarBind[]> {
    await this.open();
    const requestId = randomInt(1, 0x7fffffff);
    if (this.creds.version === "2c") return this.requestV2c(pduTag, requestId, a, b, oids, this.creds.community);
    return this.requestV3(pduTag, requestId, a, b, oids, this.creds);
  }

  private async requestV2c(pduTag: number, requestId: number, a: number, b: number, oids: string[], community: string): Promise<VarBind[]> {
    const packet = encodeSequence(encodeInteger(1), encodeOctets(community), encodePdu(pduTag, requestId, a, b, oids));
    const raw = await this.exchangeWithRetry(packet, (msg) => {
      const [version, , pdu] = readChildren(readTlv(msg).content);
      return Number(decodeInteger(version.content)) === 1 && parsePduBody(pdu).requestId === requestId;
    });
    const [, communityTlv, pdu] = readChildren(readTlv(raw).content);
    if (communityTlv.content.toString("utf8") !== community) throw new SnmpError("SNMP response community mismatch", "protocol");
    return this.finish(parsePduBody(pdu));
  }

  private finish(pdu: { pduTag: number; errorStatus: number; errorIndex: number; varbinds: VarBind[] }): VarBind[] {
    if (pdu.errorStatus !== 0) throw new SnmpError(`SNMP agent error: ${ERROR_STATUS[pdu.errorStatus] ?? pdu.errorStatus} (index ${pdu.errorIndex})`, "agent");
    return pdu.varbinds;
  }

  private currentEngine(): EngineState {
    const e = this.engine!;
    return { engineId: e.engineId, boots: e.boots, time: e.time + Math.floor((Date.now() - e.syncedAt) / 1000) };
  }

  /** RFC 3414 4: discover the authoritative engine (ID, boots, time) with an unauthenticated empty GET. */
  private async discover(creds: Extract<SnmpCredentials, { version: "3" }>) {
    const msgId = randomInt(1, 0x7fffffff);
    const packet = buildV3Request({ msgId, userName: "", engine: { engineId: Buffer.alloc(0), boots: 0, time: 0 }, pduTag: TAG.GET, requestId: randomInt(1, 0x7fffffff), a: 0, b: 0, oids: [], reportable: true });
    const raw = await this.exchangeWithRetry(packet, (msg) => parseV3Message(msg).msgId === msgId);
    const parsed = parseV3Message(raw);
    if (parsed.engine.engineId.length === 0) throw new SnmpError("SNMPv3 discovery failed: the device returned no engine ID", "protocol");
    this.engine = { ...parsed.engine, syncedAt: Date.now() };
    if (creds.authProtocol && creds.authPassword) this.auth = { protocol: creds.authProtocol, key: deriveLocalizedKey(creds.authProtocol, creds.authPassword, parsed.engine.engineId) };
    if (creds.privProtocol && creds.privPassword) {
      if (!creds.authProtocol) throw new SnmpError("SNMPv3 privacy requires an authentication protocol", "auth");
      // The privacy key is localized with the *authentication* hash (RFC 3414 / 3826).
      this.priv = { protocol: creds.privProtocol, key: deriveLocalizedKey(creds.authProtocol, creds.privPassword, parsed.engine.engineId) };
    }
  }

  private async requestV3(pduTag: number, requestId: number, a: number, b: number, oids: string[], creds: Extract<SnmpCredentials, { version: "3" }>, resynced = false): Promise<VarBind[]> {
    if (!this.engine) await this.discover(creds);
    const msgId = randomInt(1, 0x7fffffff);
    const packet = buildV3Request({
      msgId, userName: creds.userName, engine: this.currentEngine(), auth: this.auth, priv: this.priv, contextName: creds.contextName, pduTag, requestId, a, b, oids,
    });
    const raw = await this.exchangeWithRetry(packet, (msg) => parseV3Message(msg).msgId === msgId);
    const msg = parseV3Message(raw);
    const wantsAuth = Boolean(this.auth);
    const reply = (msg.flags & FLAG_AUTH) !== 0;
    let scoped;
    if (!reply && msg.encrypted === false) {
      // Unauthenticated replies are only legitimate as usmStats reports; anything else would be a downgrade.
      scoped = openScopedPdu(msg);
      if (scoped.pduTag !== TAG.REPORT && wantsAuth) throw new SnmpError("SNMPv3 response was not authenticated although authentication is configured", "auth");
    } else {
      if (!this.auth || !verifyAuth(msg, this.auth)) throw new SnmpError("SNMPv3 response failed authentication (wrong auth password or protocol)", "auth");
      if ((msg.flags & FLAG_PRIV) && !this.priv) throw new SnmpError("SNMPv3 response was encrypted but no privacy key is configured", "auth");
      try { scoped = openScopedPdu(msg, this.priv); } catch (error) {
        throw new SnmpError(`SNMPv3 response could not be decrypted (wrong privacy password or protocol): ${error instanceof Error ? error.message : "error"}`, "auth");
      }
    }
    if (scoped.pduTag === TAG.REPORT) {
      const oid = scoped.varbinds[0]?.oid ?? "";
      if (oid === USM_NOT_IN_TIME_WINDOW && !resynced) {
        this.engine = { ...msg.engine, syncedAt: Date.now() };
        return this.requestV3(pduTag, requestId, a, b, oids, creds, true);
      }
      throw new SnmpError(USM_REPORTS[oid] ?? `SNMPv3 report received (${oid || "unknown"})`, "auth");
    }
    if (scoped.requestId !== requestId) throw new SnmpError("SNMPv3 response request-id mismatch", "protocol");
    return this.finish(scoped);
  }

  get(oids: string[]) { return this.request(TAG.GET, 0, 0, oids); }
  getNext(oids: string[]) { return this.request(TAG.GET_NEXT, 0, 0, oids); }
  getBulk(oids: string[], nonRepeaters: number, maxRepetitions: number) { return this.request(TAG.GET_BULK, nonRepeaters, maxRepetitions, oids); }

  /** Walks the subtree under `prefix`. Uses GETBULK, falling back to GETNEXT when the agent rejects bulk requests. */
  async walk(prefix: string, opts: { maxRows?: number; maxRepetitions?: number; useBulk?: boolean } = {}): Promise<VarBind[]> {
    const maxRows = opts.maxRows ?? 1_000;
    const rows: VarBind[] = [];
    let cursor = prefix;
    let bulk = opts.useBulk !== false;
    for (let guard = 0; guard < 400 && rows.length < maxRows; guard += 1) {
      let batch: VarBind[];
      try {
        batch = bulk ? await this.getBulk([cursor], 0, opts.maxRepetitions ?? 20) : await this.getNext([cursor]);
      } catch (error) {
        if (bulk && error instanceof SnmpError && error.kind === "agent") { bulk = false; continue; }
        throw error;
      }
      let progressed = false;
      for (const vb of batch) {
        const exception = typeof vb.value === "object" && vb.value !== null && !Buffer.isBuffer(vb.value) && "exception" in vb.value;
        if (exception || !oidStartsWith(vb.oid, prefix)) return rows; // end of subtree / MIB
        if (compareOids(vb.oid, cursor) <= 0) throw new SnmpError("SNMP agent returned OIDs out of order", "protocol");
        rows.push(vb);
        cursor = vb.oid;
        progressed = true;
        if (rows.length >= maxRows) break;
      }
      if (!progressed) break;
    }
    return rows;
  }
}
