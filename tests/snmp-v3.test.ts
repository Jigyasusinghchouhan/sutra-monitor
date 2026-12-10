import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { compareOids, decodeInteger, decodeOid, encodeInteger, encodeOid, readTlv } from "../apps/worker/src/snmp-ber";
import {
  buildV3Request, decryptScopedPdu, deriveLocalizedKey, encryptScopedPdu, localizeKey, openScopedPdu, parseV3Message, passwordToKey, verifyAuth,
} from "../apps/worker/src/snmp-v3";
import { TAG } from "../apps/worker/src/snmp-ber";

const hex = (b: Buffer) => b.toString("hex");
const ENGINE = Buffer.from("000000000000000000000002", "hex"); // RFC 3414 appendix A.3

describe("BER", () => {
  it("round-trips integers including negatives and large values", () => {
    for (const n of [0n, 1n, 127n, 128n, 255n, 256n, -1n, -128n, -129n, 2147483647n, 4294967295n]) {
      expect(decodeInteger(readTlv(encodeInteger(n)).content)).toBe(n);
    }
  });
  it("encodes OIDs (known vector for sysUpTime.0) and round-trips large arcs", () => {
    expect(hex(encodeOid("1.3.6.1.2.1.1.3.0"))).toBe("06082b06010201010300");
    for (const oid of ["1.3.6.1.4.1.8072.3.2.10", "2.100.3", "1.3.6.1.2.1.31.1.1.1.6.4294967295"]) expect(decodeOid(readTlv(encodeOid(oid)).content)).toBe(oid);
  });
  it("rejects malformed OIDs and truncated input", () => {
    expect(() => encodeOid("1")).toThrow();
    expect(() => encodeOid("1.x.3")).toThrow();
    expect(() => readTlv(Buffer.from([0x04, 0x05, 0x01]))).toThrow();
  });
  it("orders OIDs numerically", () => {
    expect(compareOids("1.3.6.1.2.1.2.2.1.10.2", "1.3.6.1.2.1.2.2.1.10.10")).toBeLessThan(0);
    expect(compareOids("1.3.6.1.2", "1.3.6.1.2.1")).toBeLessThan(0);
  });
});

describe("USM key derivation (RFC 3414 appendix A.3, password 'maplesyrup')", () => {
  it("MD5 password-to-key and localization", () => {
    const key = passwordToKey("MD5", "maplesyrup");
    expect(hex(key)).toBe("9faf3283884e92834ebc9847d8edd963");
    expect(hex(localizeKey("MD5", key, ENGINE))).toBe("526f5eed9fcce26f8964c2930787d82b");
  });
  it("SHA-1 password-to-key and localization", () => {
    const key = passwordToKey("SHA", "maplesyrup");
    expect(hex(key)).toBe("9fb5cc0381497b3793528939ff788d5d79145211");
    expect(hex(localizeKey("SHA", key, ENGINE))).toBe("6695febc9288e36282235fc7151f128497b38f3f");
  });
  it("refuses an empty password", () => { expect(() => passwordToKey("SHA", "")).toThrow(); });
});

describe("privacy", () => {
  const plain = Buffer.from("scoped pdu bytes of arbitrary length!!"); // 38 bytes: DES pads to 40
  for (const proto of ["AES", "DES"] as const) {
    it(`${proto} encrypt/decrypt round-trip`, () => {
      const key = deriveLocalizedKey("SHA", "privpass12", ENGINE);
      const enc = encryptScopedPdu(proto, key, 7, 1234, plain, Buffer.from("0102030405060708", "hex"));
      expect(enc.privParams).toHaveLength(8);
      expect(enc.data.equals(plain)).toBe(false);
      const dec = decryptScopedPdu(proto, key, 7, 1234, enc.data, enc.privParams);
      expect(dec.subarray(0, plain.length).equals(plain)).toBe(true);
    });
  }
  it("DES (via 3DES K1=K2=K3) matches the single-DES known answer", () => {
    // FIPS 81 / classic test: key 0123456789abcdef, IV 0, plaintext "Now is t" -> 3fa40e8a984d4815 (ECB == first CBC block)
    const key = Buffer.from("0123456789abcdef", "hex");
    const privKey = Buffer.concat([key, Buffer.alloc(8)]); // IV pre-bytes zero, salt zero => IV zero
    const enc = encryptScopedPdu("DES", privKey, 0, 0, Buffer.from("Now is t"), Buffer.alloc(8));
    expect(hex(enc.data)).toBe("3fa40e8a984d4815");
  });
});

describe("SNMPv3 message", () => {
  const engine = { engineId: ENGINE, boots: 3, time: 5000 };
  const base = { msgId: 77, userName: "monitor", engine, pduTag: TAG.GET, requestId: 4242, a: 0, b: 0, oids: ["1.3.6.1.2.1.1.3.0"] };
  const authKey = deriveLocalizedKey("SHA", "authpass12", ENGINE);
  const privKey = deriveLocalizedKey("SHA", "privpass12", ENGINE);

  it("authNoPriv: HMAC verifies, and any tampering is detected", () => {
    const auth = { protocol: "SHA" as const, key: authKey };
    const raw = buildV3Request({ ...base, auth });
    const msg = parseV3Message(raw);
    expect(msg.userName).toBe("monitor");
    expect(msg.authParams).toHaveLength(12);
    expect(verifyAuth(msg, auth)).toBe(true);
    expect(verifyAuth(msg, { protocol: "SHA", key: deriveLocalizedKey("SHA", "wrongpass12", ENGINE) })).toBe(false);
    const tampered = Buffer.from(raw);
    tampered[tampered.length - 3] ^= 1;
    expect(verifyAuth(parseV3Message(tampered), auth)).toBe(false);
    const scoped = openScopedPdu(msg);
    expect(scoped.requestId).toBe(4242);
    expect(scoped.varbinds[0].oid).toBe("1.3.6.1.2.1.1.3.0");
  });

  for (const [authProto, privProto] of [["MD5", "DES"], ["SHA", "AES"]] as const) {
    it(`authPriv ${authProto}/${privProto}: encrypted payload is opaque and round-trips`, () => {
      const auth = { protocol: authProto, key: deriveLocalizedKey(authProto, "authpass12", ENGINE) };
      const priv = { protocol: privProto, key: deriveLocalizedKey(authProto, "privpass12", ENGINE) };
      const raw = buildV3Request({ ...base, auth, priv });
      expect(raw.includes(Buffer.from("1.3.6", "latin1"))).toBe(false);
      const msg = parseV3Message(raw);
      expect(msg.encrypted).toBe(true);
      expect(verifyAuth(msg, auth)).toBe(true);
      const scoped = openScopedPdu(msg, priv);
      expect(scoped.contextEngineId.equals(ENGINE)).toBe(true);
      expect(scoped.varbinds[0].oid).toBe("1.3.6.1.2.1.1.3.0");
    });
  }

  it("noAuthNoPriv discovery message carries an empty engine ID and no MAC", () => {
    const raw = buildV3Request({ ...base, userName: "", engine: { engineId: Buffer.alloc(0), boots: 0, time: 0 }, oids: [] });
    const msg = parseV3Message(raw);
    expect(msg.authParams).toHaveLength(0);
    expect(msg.flags & 0x03).toBe(0);
    expect(msg.flags & 0x04).toBe(0x04);
  });

  it("privacy without authentication is refused", () => {
    expect(() => buildV3Request({ ...base, priv: { protocol: "AES", key: privKey } })).toThrow(/authentication/);
  });
});

describe("HMAC-SHA-256-192 (RFC 7860)", () => {
  it("derives keys with SHA-256 and signs with a 24-byte MAC that verifies and rejects tampering", () => {
    
    // Independent RFC 3414 A.2 derivation: hash of the password repeated to 1 MiB, then H(Ku || engineID || Ku).
    const pw = Buffer.from("maplesyrup");
    const rep = Buffer.alloc(1_048_576);
    for (let i = 0; i < rep.length; i += 1) rep[i] = pw[i % pw.length];
    const ku = createHash("sha256").update(rep).digest();
    expect(passwordToKey("SHA256", "maplesyrup").equals(ku)).toBe(true);
    const kul = createHash("sha256").update(ku).update(ENGINE).update(ku).digest();
    const key = deriveLocalizedKey("SHA256", "maplesyrup", ENGINE);
    expect(key.equals(kul)).toBe(true);
    const auth = { protocol: "SHA256" as const, key };
    const raw = buildV3Request({ msgId: 7, userName: "u", engine: { engineId: ENGINE, boots: 1, time: 5 }, auth, pduTag: 0xa0, requestId: 9, a: 0, b: 0, oids: ["1.3.6.1.2.1.1.3.0"] });
    const msg = parseV3Message(raw);
    expect(msg.authParams.length).toBe(24);
    expect(verifyAuth(msg, auth)).toBe(true);
    const bad = Buffer.from(raw); bad[bad.length - 1] ^= 1;
    expect(verifyAuth(parseV3Message(bad), auth)).toBe(false);
  });
});
