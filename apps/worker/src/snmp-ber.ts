// Minimal ASN.1 BER codec: just the subset SNMP (v1/v2c/v3) uses. Pure functions, no I/O.

export const TAG = {
  INTEGER: 0x02, OCTET_STRING: 0x04, NULL: 0x05, OID: 0x06, SEQUENCE: 0x30,
  IP_ADDRESS: 0x40, COUNTER32: 0x41, GAUGE32: 0x42, TIME_TICKS: 0x43, OPAQUE: 0x44, COUNTER64: 0x46,
  NO_SUCH_OBJECT: 0x80, NO_SUCH_INSTANCE: 0x81, END_OF_MIB_VIEW: 0x82,
  GET: 0xa0, GET_NEXT: 0xa1, RESPONSE: 0xa2, SET: 0xa3, GET_BULK: 0xa5, REPORT: 0xa8,
} as const;

export type SnmpValue = number | bigint | string | Buffer | null | { exception: "noSuchObject" | "noSuchInstance" | "endOfMibView" };
export type VarBind = { oid: string; type: number; value: SnmpValue };

export function encodeLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

export function encodeInteger(value: number | bigint): Buffer {
  let n = BigInt(value);
  const bytes: number[] = [];
  for (;;) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n; // arithmetic shift: -1n stays -1n
    const top = bytes[0];
    if ((n === 0n && (top & 0x80) === 0) || (n === -1n && (top & 0x80) !== 0)) break;
  }
  return tlv(TAG.INTEGER, Buffer.from(bytes));
}

export const encodeOctets = (value: Buffer | string) => tlv(TAG.OCTET_STRING, Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8"));
export const encodeNull = () => Buffer.from([TAG.NULL, 0]);
export const encodeSequence = (...parts: Buffer[]) => tlv(TAG.SEQUENCE, Buffer.concat(parts));

export function encodeOid(oid: string): Buffer {
  const arcs = oid.replace(/^\./, "").split(".").map((a) => {
    if (!/^\d+$/.test(a)) throw new Error(`Invalid OID: ${oid}`);
    return BigInt(a);
  });
  if (arcs.length < 2 || arcs[0] > 2n || (arcs[0] < 2n && arcs[1] >= 40n)) throw new Error(`Invalid OID: ${oid}`);
  const out: number[] = [];
  const push = (arc: bigint) => {
    const chunk: number[] = [Number(arc & 0x7fn)];
    for (let a = arc >> 7n; a > 0n; a >>= 7n) chunk.unshift(Number(a & 0x7fn) | 0x80);
    out.push(...chunk);
  };
  push(arcs[0] * 40n + arcs[1]);
  for (const arc of arcs.slice(2)) push(arc);
  return tlv(TAG.OID, Buffer.from(out));
}

export type Tlv = { tag: number; content: Buffer; start: number; end: number };

/** Reads one TLV at `offset`. Throws on truncated or oversized input (never reads past the buffer). */
export function readTlv(buf: Buffer, offset = 0): Tlv {
  if (offset + 2 > buf.length) throw new Error("BER: truncated header");
  const tag = buf[offset];
  let len = buf[offset + 1];
  let pos = offset + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || pos + n > buf.length) throw new Error("BER: bad length");
    len = 0;
    for (let i = 0; i < n; i += 1) len = len * 256 + buf[pos + i];
    pos += n;
  }
  if (pos + len > buf.length) throw new Error("BER: truncated value");
  return { tag, content: buf.subarray(pos, pos + len), start: offset, end: pos + len };
}

export function readChildren(content: Buffer): Tlv[] {
  const out: Tlv[] = [];
  for (let pos = 0; pos < content.length;) {
    const t = readTlv(content, pos);
    out.push(t);
    pos = t.end;
  }
  return out;
}

export function decodeInteger(content: Buffer): bigint {
  if (content.length === 0 || content.length > 9) throw new Error("BER: bad integer");
  let n = 0n;
  for (const b of content) n = (n << 8n) | BigInt(b);
  if (content[0] & 0x80) n -= 1n << BigInt(8 * content.length);
  return n;
}

export function decodeUnsigned(content: Buffer): bigint {
  let n = 0n;
  for (const b of content) n = (n << 8n) | BigInt(b);
  return n;
}

export function decodeOid(content: Buffer): string {
  if (content.length === 0) throw new Error("BER: empty OID");
  const arcs: bigint[] = [];
  let cur = 0n;
  for (const b of content) {
    cur = (cur << 7n) | BigInt(b & 0x7f);
    if ((b & 0x80) === 0) { arcs.push(cur); cur = 0n; }
  }
  const first = arcs[0];
  const head = first < 80n ? [first / 40n, first % 40n] : [2n, first - 80n];
  return [...head, ...arcs.slice(1)].join(".");
}

export function decodeValue(t: Tlv): SnmpValue {
  switch (t.tag) {
    case TAG.INTEGER: return decodeInteger(t.content);
    case TAG.COUNTER32: case TAG.GAUGE32: case TAG.TIME_TICKS: case TAG.COUNTER64: return decodeUnsigned(t.content);
    case TAG.OID: return decodeOid(t.content);
    case TAG.NULL: return null;
    case TAG.IP_ADDRESS: return t.content.length === 4 ? [...t.content].join(".") : t.content;
    case TAG.NO_SUCH_OBJECT: return { exception: "noSuchObject" };
    case TAG.NO_SUCH_INSTANCE: return { exception: "noSuchInstance" };
    case TAG.END_OF_MIB_VIEW: return { exception: "endOfMibView" };
    default: return Buffer.from(t.content); // OCTET STRING, OPAQUE, unknown
  }
}

export function encodeVarBinds(oids: string[]): Buffer {
  return encodeSequence(...oids.map((oid) => encodeSequence(encodeOid(oid), encodeNull())));
}

export function decodeVarBinds(content: Buffer): VarBind[] {
  return readChildren(content).map((vb) => {
    const [oid, value] = readChildren(vb.content);
    if (!oid || oid.tag !== TAG.OID || !value) throw new Error("BER: malformed varbind");
    return { oid: decodeOid(oid.content), type: value.tag, value: decodeValue(value) };
  });
}

/** Numeric ordering of dotted OIDs (a < b => negative). */
export function compareOids(a: string, b: string): number {
  const x = a.split("."), y = b.split(".");
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

export const oidStartsWith = (oid: string, prefix: string) => oid === prefix || oid.startsWith(`${prefix}.`);
