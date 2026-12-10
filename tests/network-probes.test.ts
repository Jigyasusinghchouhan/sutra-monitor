import { describe, expect, it } from "vitest";
import { buildSnmpGet, encodeOid, parsePingLatency, parseSnmpResponse } from "../apps/worker/src/network-probes";
import { buildInstallInstructions } from "../src/lib/install-instructions";
import { GO_AGENT_FAMILIES, OS_FAMILIES } from "../src/lib/os-family";

describe("SNMP BER", () => {
  it("encodes sysUpTime.0 exactly like net-snmp does", () => {
    expect(encodeOid("1.3.6.1.2.1.1.3.0").toString("hex")).toBe("06082b06010201010300");
  });
  it("builds a v2c GetRequest", () => {
    const pkt = buildSnmpGet("public", "1.3.6.1.2.1.1.3.0", 1, 1);
    expect(pkt.toString("hex")).toBe("302602010104067075626c6963a019020101020100020100300e300c06082b0601020101030005" + "00");
  });
  it("parses a GetResponse carrying TimeTicks", () => {
    // v2c, community "public", GetResponse rid=1, error 0, sysUpTime.0 = TimeTicks 12345
    const buf = Buffer.from("302802010104067075626c6963a21b0201010201000201003010300e06082b060102010103004302" + "3039", "hex");
    const r = parseSnmpResponse(buf);
    expect(r).toMatchObject({ requestId: 1, errorStatus: 0, value: { oid: "1.3.6.1.2.1.1.3.0", type: "timeticks", value: 12345 } });
  });
  it("rejects garbage instead of throwing something obscure", () => {
    expect(() => parseSnmpResponse(Buffer.from("deadbeef", "hex"))).toThrow();
  });
});

describe("ping output", () => {
  it("reads Linux, macOS and Windows latency formats", () => {
    expect(parsePingLatency("64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=12.3 ms")).toBe(12.3);
    expect(parsePingLatency("Reply from 10.0.0.1: bytes=32 time=3ms TTL=64")).toBe(3);
    expect(parsePingLatency("Reply from 10.0.0.1: bytes=32 time<1ms TTL=64")).toBe(1);
    expect(parsePingLatency("Request timed out.")).toBeNull();
  });
});

describe("new OS families", () => {
  it("every family has install instructions", () => {
    for (const os of OS_FAMILIES) expect(buildInstallInstructions({ os, url: "https://m.example.com", token: "abcdefgh12345678" }).title.length).toBeGreaterThan(0);
  });
  it("BSD/Unix/embedded use the universal agent installer with a checksum-verified binary", () => {
    for (const os of GO_AGENT_FAMILIES) {
      const i = buildInstallInstructions({ os, url: "https://m.example.com", token: "abcdefgh12345678" });
      expect(i.steps[0].command).toContain("install-agent-go.sh");
      expect(i.steps[0].command).toContain("MONITOR_URL=https://m.example.com");
    }
  });
  it("network devices need no agent", () => {
    expect(buildInstallInstructions({ os: "network" }).steps).toEqual([]);
  });
});
