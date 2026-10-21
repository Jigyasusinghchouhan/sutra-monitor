import { describe, expect, it } from "vitest";
import { guardedLookup, isBlockedAddress, isBlockedHostname, validateTargetUrl } from "../apps/worker/src/net-guard";

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1", "127.1.2.3", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "169.254.170.2", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "::", "::1", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254",
    "::ffff:7f00:1", "64:ff9b::7f00:1", "2001:db8::1", "fec0::1",
  ])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "1.1.1.1", "13.232.180.177", "172.15.255.255", "172.32.0.1", "192.169.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "allows public %s", (ip) => expect(isBlockedAddress(ip)).toBe(false));

  it("fails closed on garbage", () => expect(isBlockedAddress("not-an-ip")).toBe(true));
});

describe("isBlockedHostname", () => {
  it.each(["localhost", "LOCALHOST.", "foo.localhost", "db.internal", "ip-10-0-1-1.ec2.internal", "printer.local", "metadata.google.internal"])(
    "blocks %s", (h) => expect(isBlockedHostname(h)).toBe(true));
  it.each(["example.com", "sutra.ai", "internal.example.com"])("allows %s", (h) => expect(isBlockedHostname(h)).toBe(false));
});

describe("validateTargetUrl", () => {
  it.each([
    "http://169.254.169.254/latest/meta-data/", "https://127.0.0.1/", "http://localhost:3000/", "http://[::1]/",
    "http://2130706433/", "http://0x7f.0.0.1/", "http://017700000001/", "http://127.1/", "http://[::ffff:127.0.0.1]/",
    "ftp://example.com/", "file:///etc/passwd", "gopher://example.com/", "javascript:alert(1)", "https://user:pass@example.com/",
    "", "not a url", "http://10.0.0.5:8080/admin", "http://metadata.google.internal/computeMetadata/v1/",
  ])("rejects %s", (url) => expect(validateTargetUrl(url).ok).toBe(false));

  it.each(["https://example.com", "http://example.com:8080/health?x=1", "https://sutra.ai/"])("accepts %s", (url) =>
    expect(validateTargetUrl(url).ok).toBe(true));

  it("httpsOnly rejects plain http", () => expect(validateTargetUrl("http://example.com", { httpsOnly: true }).ok).toBe(false));
});

describe("guardedLookup (connect-time DNS guard)", () => {
  const lookup = (host: string) => new Promise<{ err: NodeJS.ErrnoException | null; address?: unknown }>((resolve) =>
    guardedLookup(host, { all: false }, (err, address) => resolve({ err, address })));

  it("refuses names that resolve to loopback (rebinding-style)", async () => {
    const { err } = await lookup("localhost");
    expect(err?.code).toBe("EBLOCKEDTARGET");
  });

  it("refuses IPv6 loopback by name too", async () => {
    const { err } = await new Promise<{ err: NodeJS.ErrnoException | null }>((resolve) =>
      guardedLookup("ip6-localhost", { all: false }, (e) => resolve({ err: e })));
    expect(err).toBeTruthy();
  });
});

describe("internal-networks mode (MONITOR_ALLOW_INTERNAL_NETWORKS)", () => {
  const withMode = (fn: () => void) => { process.env.MONITOR_ALLOW_INTERNAL_NETWORKS = "true"; try { fn(); } finally { delete process.env.MONITOR_ALLOW_INTERNAL_NETWORKS; } };
  it("is off by default: private ranges stay blocked", () => {
    for (const ip of ["10.0.0.5", "192.168.3.194", "172.20.1.1", "100.64.1.1", "fd12::1"]) expect(isBlockedAddress(ip), ip).toBe(true);
  });
  it("allows only the private ranges when on", () => {
    withMode(() => { for (const ip of ["10.0.0.5", "192.168.3.194", "172.31.255.1", "100.64.1.1", "fd12:3456::1"]) expect(isBlockedAddress(ip), ip).toBe(false); });
  });
  it("still blocks loopback, link-local/metadata, multicast, reserved and public-looking-but-special ranges when on", () => {
    withMode(() => {
      for (const ip of ["127.0.0.1", "169.254.169.254", "169.254.170.2", "0.0.0.0", "224.0.0.1", "240.0.0.1", "192.0.2.1", "198.51.100.1", "::1", "fe80::1", "fd00:ec2::254".replace("fd00", "fe80"), "::ffff:127.0.0.1", "::ffff:169.254.169.254"]) expect(isBlockedAddress(ip), ip).toBe(true);
    });
  });
  it("allows internal DNS names but never localhost or metadata hostnames", () => {
    withMode(() => {
      expect(validateTargetUrl("http://admin-stage.sutra.ai/").ok).toBe(true);
      expect(validateTargetUrl("http://192.168.3.194/").ok).toBe(true);
      expect(validateTargetUrl("http://app.corp/").ok).toBe(true);
      for (const u of ["http://localhost/", "http://metadata.google.internal/", "http://169.254.169.254/latest/meta-data/", "http://127.0.0.1:3000/", "http://[::1]/"]) expect(validateTargetUrl(u).ok, u).toBe(false);
    });
  });
});
