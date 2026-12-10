import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  decodeInteger, decodeVarBinds, encodeInteger, encodeOctets, encodeSequence, encodeVarBinds, readChildren, readTlv, TAG, tlv, type VarBind,
} from "./snmp-ber.js";

// SNMPv3 User-based Security Model: RFC 3414 (MD5/SHA-1 authentication, SHA-256 per RFC 7860, DES privacy) and RFC 3826 (AES-128-CFB privacy),
// plus the message framing of RFC 3412. Pure functions over node:crypto; the UDP transport lives in snmp-session.ts.

export type AuthProtocol = "MD5" | "SHA" | "SHA256";
export type PrivProtocol = "DES" | "AES";
export const AUTH_PROTOCOLS: readonly AuthProtocol[] = ["MD5", "SHA", "SHA256"];
export const PRIV_PROTOCOLS: readonly PrivProtocol[] = ["DES", "AES"];

const HASH: Record<AuthProtocol, string> = { MD5: "md5", SHA: "sha1", SHA256: "sha256" };
/** HMAC-MD5-96 / HMAC-SHA-96 (RFC 3414) are 12 bytes; HMAC-SHA-256-192 (RFC 7860) is 24. */
export const authParamsLen = (protocol: AuthProtocol): number => (protocol === "SHA256" ? 24 : 12);
const KEY_EXPAND_BYTES = 1_048_576;

/** RFC 3414 A.2.1/A.2.2: hash the password repeated to 1 MiB. */
export function passwordToKey(protocol: AuthProtocol, password: string): Buffer {
  const pw = Buffer.from(password, "utf8");
  if (pw.length === 0) throw new Error("SNMPv3 password must not be empty");
  const hash = createHash(HASH[protocol]);
  const block = Buffer.alloc(64);
  for (let count = 0; count < KEY_EXPAND_BYTES; count += 64) {
    for (let i = 0; i < 64; i += 1) block[i] = pw[(count + i) % pw.length];
    hash.update(block);
  }
  return hash.digest();
}

/** RFC 3414 2.6: bind a user key to one authoritative engine. */
export function localizeKey(protocol: AuthProtocol, userKey: Buffer, engineId: Buffer): Buffer {
  return createHash(HASH[protocol]).update(userKey).update(engineId).update(userKey).digest();
}

export const deriveLocalizedKey = (protocol: AuthProtocol, password: string, engineId: Buffer) => localizeKey(protocol, passwordToKey(protocol, password), engineId);

export function authenticate(protocol: AuthProtocol, localizedAuthKey: Buffer, wholeMessage: Buffer): Buffer {
  return createHmac(HASH[protocol], localizedAuthKey).update(wholeMessage).digest().subarray(0, authParamsLen(protocol));
}

// ---- privacy

// Node's OpenSSL 3 build has no single-DES in the default provider. 3DES-EDE with K1=K2=K3 is exactly single DES.
const des = (key8: Buffer) => Buffer.concat([key8, key8, key8]);

export type PrivResult = { data: Buffer; privParams: Buffer };

export function encryptScopedPdu(protocol: PrivProtocol, privKey: Buffer, boots: number, time: number, plaintext: Buffer, salt: Buffer = randomBytes(8)): PrivResult {
  if (protocol === "AES") {
    const iv = Buffer.alloc(16);
    iv.writeUInt32BE(boots >>> 0, 0); iv.writeUInt32BE(time >>> 0, 4); salt.copy(iv, 8);
    const cipher = createCipheriv("aes-128-cfb", privKey.subarray(0, 16), iv);
    return { data: Buffer.concat([cipher.update(plaintext), cipher.final()]), privParams: salt };
  }
  const iv = Buffer.alloc(8);
  for (let i = 0; i < 8; i += 1) iv[i] = privKey[8 + i] ^ salt[i];
  const padded = Buffer.concat([plaintext, Buffer.alloc((8 - (plaintext.length % 8)) % 8)]);
  const cipher = createCipheriv("des-ede3-cbc", des(privKey.subarray(0, 8)), iv);
  cipher.setAutoPadding(false);
  return { data: Buffer.concat([cipher.update(padded), cipher.final()]), privParams: salt };
}

export function decryptScopedPdu(protocol: PrivProtocol, privKey: Buffer, boots: number, time: number, ciphertext: Buffer, privParams: Buffer): Buffer {
  if (privParams.length !== 8) throw new Error("SNMPv3: bad privacy parameters");
  if (protocol === "AES") {
    const iv = Buffer.alloc(16);
    iv.writeUInt32BE(boots >>> 0, 0); iv.writeUInt32BE(time >>> 0, 4); privParams.copy(iv, 8);
    const d = createDecipheriv("aes-128-cfb", privKey.subarray(0, 16), iv);
    return Buffer.concat([d.update(ciphertext), d.final()]);
  }
  if (ciphertext.length % 8 !== 0) throw new Error("SNMPv3: DES ciphertext is not a multiple of 8 bytes");
  const iv = Buffer.alloc(8);
  for (let i = 0; i < 8; i += 1) iv[i] = privKey[8 + i] ^ privParams[i];
  const d = createDecipheriv("des-ede3-cbc", des(privKey.subarray(0, 8)), iv);
  d.setAutoPadding(false);
  return Buffer.concat([d.update(ciphertext), d.final()]);
}

// ---- message framing

export const FLAG_AUTH = 0x01, FLAG_PRIV = 0x02, FLAG_REPORTABLE = 0x04;
export const USM_SECURITY_MODEL = 3;

export type EngineState = { engineId: Buffer; boots: number; time: number };
export type V3Auth = { protocol: AuthProtocol; key: Buffer }; // localized key
export type V3Priv = { protocol: PrivProtocol; key: Buffer };

export type V3Request = {
  msgId: number; userName: string; engine: EngineState; auth?: V3Auth; priv?: V3Priv; reportable?: boolean;
  contextName?: string; pduTag: number; requestId: number; a: number; b: number; oids: string[];
};

export function encodePdu(tag: number, requestId: number, a: number, b: number, oids: string[]): Buffer {
  return tlv(tag, Buffer.concat([encodeInteger(requestId), encodeInteger(a), encodeInteger(b), encodeVarBinds(oids)]));
}

function secParams(engine: EngineState, user: string, authParams: Buffer, privParams: Buffer): Buffer {
  return encodeOctets(encodeSequence(
    encodeOctets(engine.engineId), encodeInteger(engine.boots), encodeInteger(engine.time),
    encodeOctets(user), encodeOctets(authParams), encodeOctets(privParams)));
}

export function buildV3Request(r: V3Request): Buffer {
  const flags = (r.auth ? FLAG_AUTH : 0) | (r.priv ? FLAG_PRIV : 0) | (r.reportable === false ? 0 : FLAG_REPORTABLE);
  if (r.priv && !r.auth) throw new Error("SNMPv3: privacy requires authentication");
  const scoped = encodeSequence(encodeOctets(r.engine.engineId), encodeOctets(r.contextName ?? ""), encodePdu(r.pduTag, r.requestId, r.a, r.b, r.oids));
  let privParams: Buffer = Buffer.alloc(0);
  let msgData: Buffer = scoped;
  if (r.priv) {
    const enc = encryptScopedPdu(r.priv.protocol, r.priv.key, r.engine.boots, r.engine.time, scoped);
    msgData = encodeOctets(enc.data);
    privParams = enc.privParams;
  }
  const header = encodeSequence(encodeInteger(r.msgId), encodeInteger(65_507), encodeOctets(Buffer.from([flags])), encodeInteger(USM_SECURITY_MODEL));
  const assemble = (authParams: Buffer) => encodeSequence(encodeInteger(3), header, secParams(r.engine, r.userName, authParams, privParams), msgData);
  if (!r.auth) return assemble(Buffer.alloc(0));
  const mac = authenticate(r.auth.protocol, r.auth.key, assemble(Buffer.alloc(authParamsLen(r.auth.protocol))));
  return assemble(mac);
}

export type ParsedV3 = {
  msgId: number; maxSize: number; flags: number; securityModel: number;
  engine: EngineState; userName: string; authParams: Buffer; privParams: Buffer;
  /** Offset/length of the authParams bytes inside the original datagram, for HMAC verification. */
  authOffset: number;
  encrypted: boolean; data: Buffer; raw: Buffer;
};

export function parseV3Message(raw: Buffer): ParsedV3 {
  const top = readTlv(raw);
  if (top.tag !== TAG.SEQUENCE) throw new Error("SNMPv3: not a message");
  const [version, header, sec, data] = readChildren(top.content);
  if (!version || decodeInteger(version.content) !== 3n || !header || !sec || !data) throw new Error("SNMPv3: malformed message");
  const [msgId, maxSize, flags, model] = readChildren(header.content);
  if (!msgId || !maxSize || !flags || !model || flags.content.length !== 1) throw new Error("SNMPv3: malformed header");
  if (sec.tag !== TAG.OCTET_STRING) throw new Error("SNMPv3: malformed security parameters");
  const usm = readTlv(sec.content);
  const [engineId, boots, time, user, authParams, privParams] = readChildren(usm.content);
  if (!engineId || !boots || !time || !user || !authParams || !privParams) throw new Error("SNMPv3: malformed USM parameters");
  return {
    msgId: Number(decodeInteger(msgId.content)), maxSize: Number(decodeInteger(maxSize.content)), flags: flags.content[0],
    securityModel: Number(decodeInteger(model.content)),
    engine: { engineId: Buffer.from(engineId.content), boots: Number(decodeInteger(boots.content)), time: Number(decodeInteger(time.content)) },
    userName: user.content.toString("utf8"), authParams: Buffer.from(authParams.content), privParams: Buffer.from(privParams.content),
    authOffset: authParams.content.byteOffset - raw.byteOffset,
    encrypted: data.tag === TAG.OCTET_STRING, data: Buffer.from(data.tag === TAG.OCTET_STRING ? data.content : top.content.subarray(data.start, data.end)),
    raw,
  };
}

/** Verifies the HMAC of a received message (constant-time). */
export function verifyAuth(msg: ParsedV3, auth: V3Auth): boolean {
  if (msg.authParams.length !== authParamsLen(auth.protocol)) return false;
  const copy = Buffer.from(msg.raw);
  copy.fill(0, msg.authOffset, msg.authOffset + authParamsLen(auth.protocol));
  const expected = authenticate(auth.protocol, auth.key, copy);
  return timingSafeEqual(expected, msg.authParams);
}

export type ScopedPdu = { contextEngineId: Buffer; contextName: string; pduTag: number; requestId: number; errorStatus: number; errorIndex: number; varbinds: VarBind[] };

/** Decodes a ScopedPDU SEQUENCE (already decrypted). */
export function parseScopedPdu(scoped: Buffer): ScopedPdu {
  const seq = readTlv(scoped);
  const [ctxEngine, ctxName, pdu] = readChildren(seq.content);
  if (seq.tag !== TAG.SEQUENCE || !ctxEngine || !ctxName || !pdu) throw new Error("SNMPv3: malformed scoped PDU");
  return { contextEngineId: Buffer.from(ctxEngine.content), contextName: ctxName.content.toString("utf8"), ...parsePduBody(pdu) };
}

export function parsePduBody(pdu: { tag: number; content: Buffer }) {
  const [requestId, errorStatus, errorIndex, varbinds] = readChildren(pdu.content);
  if (!requestId || !errorStatus || !errorIndex || !varbinds) throw new Error("SNMP: malformed PDU");
  return {
    pduTag: pdu.tag, requestId: Number(decodeInteger(requestId.content)), errorStatus: Number(decodeInteger(errorStatus.content)),
    errorIndex: Number(decodeInteger(errorIndex.content)), varbinds: decodeVarBinds(varbinds.content),
  };
}

/** Extracts the ScopedPDU from a parsed message, decrypting when needed. */
export function openScopedPdu(msg: ParsedV3, priv?: V3Priv): ScopedPdu {
  if (!(msg.flags & FLAG_PRIV)) {
    if (msg.encrypted) throw new Error("SNMPv3: unexpected encrypted payload");
    return parseScopedPdu(msg.data);
  }
  if (!priv) throw new Error("SNMPv3: received an encrypted message but no privacy key is configured");
  if (!msg.encrypted) throw new Error("SNMPv3: privacy flag set but payload is not encrypted");
  return parseScopedPdu(decryptScopedPdu(priv.protocol, priv.key, msg.engine.boots, msg.engine.time, msg.data, msg.privParams));
}

/** usmStats* report OIDs (RFC 3414 3.2) mapped to operator-readable errors. */
export const USM_REPORTS: Record<string, string> = {
  "1.3.6.1.6.3.15.1.1.1.0": "SNMPv3 security level not supported by the device (usmStatsUnsupportedSecLevels)",
  "1.3.6.1.6.3.15.1.1.2.0": "SNMPv3 message outside the time window (usmStatsNotInTimeWindows)",
  "1.3.6.1.6.3.15.1.1.3.0": "SNMPv3 user name is not known to the device (usmStatsUnknownUserNames)",
  "1.3.6.1.6.3.15.1.1.4.0": "SNMPv3 engine ID not recognised (usmStatsUnknownEngineIDs)",
  "1.3.6.1.6.3.15.1.1.5.0": "SNMPv3 authentication failed: wrong auth password or protocol (usmStatsWrongDigests)",
  "1.3.6.1.6.3.15.1.1.6.0": "SNMPv3 decryption failed: wrong privacy password or protocol (usmStatsDecryptionErrors)",
};
export const USM_NOT_IN_TIME_WINDOW = "1.3.6.1.6.3.15.1.1.2.0";
export const USM_UNKNOWN_ENGINE_ID = "1.3.6.1.6.3.15.1.1.4.0";
