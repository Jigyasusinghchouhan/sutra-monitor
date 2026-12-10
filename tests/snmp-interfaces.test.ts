import { describe, expect, it } from "vitest";
import { assembleInterfaces, computeRate, counterDelta, credentialsFromConfig, watchedProblems, type CounterSample } from "../apps/worker/src/snmp-interfaces";
import type { VarBind } from "../apps/worker/src/snmp-ber";

const T0 = 1_700_000_000_000;
const s = (inO: bigint, outO: bigint, bits: 32 | 64, at: number): CounterSample => ({ inOctets: inO, outOctets: outO, bits, at });
const GBIT = 1_000_000_000;

describe("counter rates", () => {
  it("computes bits per second from a normal delta", () => {
    const r = computeRate(s(1000n, 0n, 64, T0), s(1_251_000n, 500n, 64, T0 + 10_000), GBIT, 900);
    expect(r.inBps).toBeCloseTo(1_000_000, 0); // 1,250,000 octets in 10 s = 1 Mbit/s
    expect(r.outBps).toBeCloseTo(400, 0);
  });
  it("handles a 32-bit wraparound", () => {
    const prev = s(4_294_967_000n, 0n, 32, T0);
    const cur = s(1_000n, 0n, 32, T0 + 10_000); // wrapped: 1,296 octets
    const r = computeRate(prev, cur, 10_000_000, 900); // slow link: wrap time is long, so ambiguity is not an issue
    expect(r.inBps).toBeCloseTo(1_296 * 8 / 10, 5);
  });
  it("treats a 64-bit counter going backwards as a reset, not a wrap", () => {
    expect(counterDelta(500n, 100n, 64, 10, GBIT)).toBeNull();
  });
  it("treats an impossible 32-bit wrap rate as a reset (device reboot)", () => {
    expect(counterDelta(4_000_000_000n, 10n, 32, 10, 100_000_000)).toBeNull();
  });
  it("returns null with no previous sample, mixed counter widths, too-short or too-long gaps", () => {
    const cur = s(10n, 10n, 64, T0 + 10_000);
    expect(computeRate(null, cur, GBIT, 900).inBps).toBeNull();
    expect(computeRate(s(0n, 0n, 32, T0), cur, GBIT, 900).inBps).toBeNull();
    expect(computeRate(s(0n, 0n, 64, T0 + 9_500), cur, GBIT, 900).inBps).toBeNull();
    expect(computeRate(s(0n, 0n, 64, T0 - 2_000_000), cur, GBIT, 900).inBps).toBeNull();
  });
  it("refuses to guess when a 32-bit counter can wrap more than once per interval", () => {
    // 10 Gbit/s fills 2^32 octets in ~3.4 s; polling every 60 s is ambiguous.
    expect(computeRate(s(0n, 0n, 32, T0), s(5n, 5n, 32, T0 + 60_000), 10 * GBIT, 900).inBps).toBeNull();
  });
});

const vb = (oid: string, value: VarBind["value"]): VarBind => ({ oid, type: 0, value });
const empty = { descr: [], operStatus: [], speed: [], inOctets: [], outOctets: [], name: [], hcIn: [], hcOut: [], highSpeed: [], alias: [] } as Record<string, VarBind[]>;

describe("interface table assembly", () => {
  it("prefers 64-bit counters and ifHighSpeed, and falls back to 32-bit/ifSpeed", () => {
    const cols = {
      ...empty,
      operStatus: [vb("1.3.6.1.2.1.2.2.1.8.1", 1n), vb("1.3.6.1.2.1.2.2.1.8.2", 2n)],
      name: [vb("1.3.6.1.2.1.31.1.1.1.1.1", Buffer.from("eth0")), vb("1.3.6.1.2.1.31.1.1.1.1.2", Buffer.from("eth1"))],
      speed: [vb("1.3.6.1.2.1.2.2.1.5.1", 4294967295n), vb("1.3.6.1.2.1.2.2.1.5.2", 100_000_000n)],
      highSpeed: [vb("1.3.6.1.2.1.31.1.1.1.15.1", 10_000n)],
      inOctets: [vb("1.3.6.1.2.1.2.2.1.10.1", 7n), vb("1.3.6.1.2.1.2.2.1.10.2", 20n)],
      outOctets: [vb("1.3.6.1.2.1.2.2.1.16.1", 8n), vb("1.3.6.1.2.1.2.2.1.16.2", 30n)],
      hcIn: [vb("1.3.6.1.2.1.31.1.1.1.6.1", 9_000_000_000n)], hcOut: [vb("1.3.6.1.2.1.31.1.1.1.10.1", 5n)],
    };
    const [a, b] = assembleInterfaces(cols as never);
    expect(a).toMatchObject({ ifIndex: 1, name: "eth0", bits: 64, speedBps: 10_000_000_000, inOctets: 9_000_000_000n, outOctets: 5n, operStatus: 1 });
    expect(b).toMatchObject({ ifIndex: 2, name: "eth1", bits: 32, speedBps: 100_000_000, inOctets: 20n, outOctets: 30n, operStatus: 2 });
  });
  it("flags watched interfaces that are down or missing", () => {
    const readings = assembleInterfaces({ ...empty, operStatus: [vb("1.3.6.1.2.1.2.2.1.8.1", 1n), vb("1.3.6.1.2.1.2.2.1.8.2", 2n)], descr: [vb("1.3.6.1.2.1.2.2.1.2.1", Buffer.from("Gi0/1")), vb("1.3.6.1.2.1.2.2.1.2.2", Buffer.from("Gi0/2"))] } as never);
    expect(watchedProblems(readings, ["Gi0/1"])).toEqual([]);
    expect(watchedProblems(readings, ["Gi0/2", "Gi0/9"])).toEqual(["Gi0/2: down", "Gi0/9: not found on the device"]);
  });
});

describe("credentials from config", () => {
  const decrypt = (v: string | null) => (v ? v.replace(/^enc:/, "") : null);
  it("decrypts v3 secrets", () => {
    const c = credentialsFromConfig({ version: "3", username: "u", authProtocol: "SHA", authPasswordCiphertext: "enc:authpass12", privProtocol: "AES", privPasswordCiphertext: "enc:privpass12" }, decrypt);
    expect(c).toMatchObject({ version: "3", userName: "u", authPassword: "authpass12", privPassword: "privpass12", privProtocol: "AES" });
  });
  it("rejects missing secrets and accepts a v2c ciphertext or legacy plaintext community", () => {
    expect(() => credentialsFromConfig({ version: "3", username: "u", authProtocol: "SHA" }, decrypt)).toThrow(/authentication password/);
    expect(credentialsFromConfig({ communityCiphertext: "enc:c1" }, decrypt)).toEqual({ version: "2c", community: "c1" });
    expect(credentialsFromConfig({ community: "public" }, decrypt)).toEqual({ version: "2c", community: "public" });
  });
});
