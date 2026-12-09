import { beforeEach, describe, expect, it } from "vitest";
import { validateCheckConfig } from "../src/lib/check-validation";

beforeEach(() => { delete process.env.MONITOR_ALLOW_PRIVATE_TARGETS; });

describe("systemd / docker names", () => {
  it.each(["nginx.service", "foo@bar.service", "a\\x2db.mount"])("accepts %s", async (unit) => {
    expect((await validateCheckConfig("systemd_service", { unit })).ok).toBe(true);
  });
  it.each(["--now", "-x", "a b", "a;rm -rf /", "a$(id)", "", "x".repeat(300)])("rejects unit %j", async (unit) => {
    expect((await validateCheckConfig("systemd_service", { unit })).ok).toBe(false);
  });
  it.each(["--privileged", "-v", "a b", "a;b", ""])("rejects container %j", async (container) => {
    expect((await validateCheckConfig("docker_container", { container })).ok).toBe(false);
  });
  it("drops unknown keys", async () => {
    const r = await validateCheckConfig("docker_container", { container: "web", evil: 1 });
    expect(r).toEqual({ ok: true, config: { container: "web" } });
  });
});

describe("website", () => {
  it.each([
    "http://127.0.0.1/", "http://localhost:3000", "http://169.254.169.254/latest", "http://[::1]/",
    "http://10.0.0.5/", "file:///etc/passwd", "ftp://example.com", "http://user:pw@example.com/",
    "http://[::ffff:127.0.0.1]/", "http://metadata.google.internal/",
  ])("rejects %s", async (url) => {
    expect((await validateCheckConfig("website", { url })).ok).toBe(false);
  });
  it("accepts a public literal IP and normalizes defaults", async () => {
    const r = await validateCheckConfig("website", { url: "https://1.1.1.1/" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config).toMatchObject({ method: "GET", acceptedStatusCodes: "200-299", followRedirects: true, timeoutMs: 10000 });
  });
  it("rejects bad method, timeout, headers, status spec, json path", async () => {
    const u = "https://1.1.1.1/";
    expect((await validateCheckConfig("website", { url: u, method: "TRACE" })).ok).toBe(false);
    expect((await validateCheckConfig("website", { url: u, timeoutMs: 999999 })).ok).toBe(false);
    expect((await validateCheckConfig("website", { url: u, headers: { Host: "x" } })).ok).toBe(false);
    expect((await validateCheckConfig("website", { url: u, headers: { "X-A": "a\r\nB: c" } })).ok).toBe(false);
    expect((await validateCheckConfig("website", { url: u, acceptedStatusCodes: "abc" })).ok).toBe(false);
    expect((await validateCheckConfig("website", { url: u, jsonPath: "a;b" })).ok).toBe(false);
  });
  it("does not let clients smuggle a pre-baked ciphertext", async () => {
    const r = await validateCheckConfig("website", { url: "https://1.1.1.1/", authPasswordCiphertext: "x" });
    expect(r.ok && "authPasswordCiphertext" in r.config).toBe(false);
  });
});

describe("ssl", () => {
  it("rejects internal hosts, bad ports and url-ish hostnames", async () => {
    expect((await validateCheckConfig("ssl", { hostname: "127.0.0.1" })).ok).toBe(false);
    expect((await validateCheckConfig("ssl", { hostname: "1.1.1.1", port: 70000 })).ok).toBe(false);
    expect((await validateCheckConfig("ssl", { hostname: "1.1.1.1/x" })).ok).toBe(false);
  });
  it("accepts a public host", async () => {
    expect(await validateCheckConfig("ssl", { hostname: "1.1.1.1" })).toEqual({ ok: true, config: { hostname: "1.1.1.1", port: 443 } });
  });
});

it("rejects unsupported types and non-object config", async () => {
  expect((await validateCheckConfig("bogus", {})).ok).toBe(false);
  expect((await validateCheckConfig("website", null)).ok).toBe(false);
});
