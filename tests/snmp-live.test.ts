import { describe, expect, it } from "vitest";
import { assembleInterfaces } from "../apps/worker/src/snmp-interfaces";
import { SnmpError, SnmpSession, type SnmpCredentials } from "../apps/worker/src/snmp-session";

// Opt-in integration test against a real net-snmp daemon (skipped unless SNMP_TEST_PORT is set), e.g.:
//   docker run -d --name snmpd -p 127.0.0.1:16161:161/udp <alpine + net-snmp with users md5des/shaaes/shaonly, community public>
//   MONITOR_ALLOW_PRIVATE_TARGETS=true SNMP_TEST_PORT=16161 npx vitest run tests/snmp-live.test.ts
const port = Number(process.env.SNMP_TEST_PORT);
const run = Number.isInteger(port) && port > 0 ? describe : describe.skip;
process.env.MONITOR_ALLOW_PRIVATE_TARGETS ??= "true";
const host = process.env.SNMP_TEST_HOST ?? "127.0.0.1";
const session = (creds: SnmpCredentials) => new SnmpSession({ host, port, timeoutMs: 3000, retries: 1 }, creds);
const v3 = (extra: Partial<Extract<SnmpCredentials, { version: "3" }>>): SnmpCredentials => ({ version: "3", userName: "shaaes", authProtocol: "SHA", authPassword: "authpass12", privProtocol: "AES", privPassword: "privpass12", ...extra });

run("net-snmp daemon", () => {
  it("v2c GET and GETBULK walk of IF-MIB", async () => {
    const s = session({ version: "2c", community: "public" });
    try {
      const [up] = await s.get(["1.3.6.1.2.1.1.3.0"]);
      expect(typeof up.value).toBe("bigint");
      const rows = await s.walk("1.3.6.1.2.1.2.2.1.8");
      expect(rows.length).toBeGreaterThan(0);
    } finally { s.close(); }
  });
  for (const [label, creds] of [
    ["SHA/AES authPriv", v3({})],
    ["MD5/DES authPriv", v3({ userName: "md5des", authProtocol: "MD5", privProtocol: "DES" })],
    ["SHA authNoPriv", v3({ userName: "shaonly", privProtocol: undefined, privPassword: undefined })],
  ] as const) {
    it(`v3 ${label}: GET and interface walk`, async () => {
      const s = session(creds);
      try {
        const [up] = await s.get(["1.3.6.1.2.1.1.3.0"]);
        expect(typeof up.value).toBe("bigint");
        const cols = { descr: await s.walk("1.3.6.1.2.1.2.2.1.2"), operStatus: await s.walk("1.3.6.1.2.1.2.2.1.8"), speed: [], inOctets: await s.walk("1.3.6.1.2.1.2.2.1.10"), outOctets: await s.walk("1.3.6.1.2.1.2.2.1.16"), name: [], hcIn: await s.walk("1.3.6.1.2.1.31.1.1.1.6"), hcOut: await s.walk("1.3.6.1.2.1.31.1.1.1.10"), highSpeed: [], alias: [] };
        const ifaces = assembleInterfaces(cols as never);
        expect(ifaces.some((i) => i.name === "lo")).toBe(true);
        expect(ifaces[0].bits).toBe(64);
      } finally { s.close(); }
    });
  }
  it("wrong auth password is reported as an authentication failure", async () => {
    const s = session(v3({ authPassword: "wrongpass12" }));
    try { await s.get(["1.3.6.1.2.1.1.3.0"]); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(SnmpError); expect((e as SnmpError).message).toMatch(/authentication/i); } finally { s.close(); }
  });
  it("wrong privacy password does not return data", async () => {
    const s = session(v3({ privPassword: "wrongpass12" }));
    try { await s.get(["1.3.6.1.2.1.1.3.0"]); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(SnmpError); } finally { s.close(); }
  });
  it("unknown user is reported", async () => {
    const s = session(v3({ userName: "nobody" }));
    try { await s.get(["1.3.6.1.2.1.1.3.0"]); expect.unreachable(); } catch (e) { expect((e as SnmpError).message).toMatch(/user name/i); } finally { s.close(); }
  });
});
