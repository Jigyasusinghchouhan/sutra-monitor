import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { safeFetch, TargetBlockedError } from "../apps/worker/src/safe-fetch";

let server: http.Server;
let base: string;
const seen: Array<{ method: string; url: string; body: string }> = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", body });
      const url = req.url ?? "";
      if (url === "/ok") { res.end("hello world"); return; }
      if (url === "/big") { res.end("x".repeat(3_000_000)); return; }
      if (url === "/loop") { res.writeHead(302, { location: "/loop" }); res.end(); return; }
      if (url === "/r303") { res.writeHead(303, { location: "/ok" }); res.end(); return; }
      if (url === "/to-internal") {
        // Policy flips to "locked down" before the redirect is followed: hop 2 must be refused.
        process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "false";
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); delete process.env.MONITOR_ALLOW_PRIVATE_TARGETS; });

const base_opts = { followRedirects: true, timeoutMs: 5_000 };

describe("default policy (private targets NOT allowed)", () => {
  it("refuses a loopback target outright", async () => {
    delete process.env.MONITOR_ALLOW_PRIVATE_TARGETS;
    await expect(safeFetch(`${base}/ok`, base_opts)).rejects.toBeInstanceOf(TargetBlockedError);
  });
  it("refuses a hostname that resolves to loopback (connect-time guard)", async () => {
    const port = new URL(base).port;
    await expect(safeFetch(`http://localhost:${port}/ok`, base_opts)).rejects.toThrow();
  });
});

describe("with private targets explicitly allowed (test harness only)", () => {
  beforeAll(() => { process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true"; });

  it("fetches and reads a bounded body", async () => {
    const r = await safeFetch(`${base}/ok`, { ...base_opts, readBody: true });
    expect(r.status).toBe(200);
    expect(r.bodyText).toBe("hello world");
  });
  it("caps body size", async () => {
    const r = await safeFetch(`${base}/big`, { ...base_opts, readBody: true, maxBodyBytes: 100_000 });
    expect(r.bodyTruncated).toBe(true);
    expect(r.bodyText.length).toBeLessThanOrEqual(110_000);
  });
  it("stops redirect loops", async () => {
    await expect(safeFetch(`${base}/loop`, { ...base_opts, maxRedirects: 3 })).rejects.toThrow(/Too many redirects/);
  });
  it("303 downgrades POST to GET and drops the body", async () => {
    seen.length = 0;
    await safeFetch(`${base}/r303`, { ...base_opts, method: "POST", body: "secret=1" });
    expect(seen.map((s) => s.method)).toEqual(["POST", "GET"]);
    expect(seen[1].body).toBe("");
  });
  it("does not follow redirects when disabled", async () => {
    const r = await safeFetch(`${base}/r303`, { ...base_opts, followRedirects: false });
    expect(r.status).toBe(303);
  });
  it("re-validates every redirect hop (a public host cannot bounce us to metadata)", async () => {
    await expect(safeFetch(`${base}/to-internal`, base_opts)).rejects.toBeInstanceOf(TargetBlockedError);
  });
});
