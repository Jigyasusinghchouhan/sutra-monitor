import { execFile } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let app: http.Server; let hook: http.Server; let appUrl = ""; let hookUrl = "";
let ready = true; const alerts: string[] = [];

beforeAll(async () => {
  app = http.createServer((_q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ ready, checks: { database: true, worker: ready } })); });
  hook = http.createServer((q, r) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { alerts.push(b); r.end("ok"); }); });
  await Promise.all([app, hook].map((s) => new Promise<void>((res) => s.listen(0, "127.0.0.1", res))));
  appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api/ready`;
  hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook`;
});
afterAll(() => { app.close(); hook.close(); });

describe("host watchdog (independent of the app)", () => {
  const dir = mkdtempSync(join(tmpdir(), "wd-"));
  const run = () => promisify(execFile)("bash", ["scripts/watchdog/monitor-watchdog.sh"], {
    env: { ...process.env, WATCHDOG_READY_URL: appUrl, WATCHDOG_WEBHOOK_URL: hookUrl, WATCHDOG_STATE_DIR: dir, WATCHDOG_SKIP_DOCKER: "1", WATCHDOG_DISK_MIN_PCT: "0" },
  });

  it("stays quiet while healthy", async () => { await run(); await run(); expect(alerts).toHaveLength(0); });
  it("alerts once after 2 consecutive failures (not on a single blip), not again while still down", async () => {
    ready = false; await run(); expect(alerts).toHaveLength(0);
    await run(); expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/MONITORING SYSTEM PROBLEM/); expect(alerts[0]).toMatch(/NOT ready/);
    await run(); await run(); expect(alerts).toHaveLength(1);
  });
  it("sends one recovery notice", async () => {
    ready = true; await run(); expect(alerts).toHaveLength(2); expect(alerts[1]).toMatch(/recovered/);
    await run(); expect(alerts).toHaveLength(2);
    expect(readFileSync(join(dir, "state"), "utf8").trim()).toBe("0 0");
  });
  it("alerts when the app is completely unreachable", async () => {
    await new Promise((r) => app.close(r)); await run(); await run();
    expect(alerts.at(-1)).toMatch(/unreachable/);
  });

  it("alerts when database backups have stopped", async () => {
    const d2 = mkdtempSync(join(tmpdir(), "wd2-"));
    const missing = join(d2, "backup-manifest.log");
    const before = alerts.length;
    const r = () => promisify(execFile)("bash", ["scripts/watchdog/monitor-watchdog.sh"], { env: { ...process.env, WATCHDOG_READY_URL: "http://127.0.0.1:1/x", WATCHDOG_WEBHOOK_URL: hookUrl, WATCHDOG_STATE_DIR: d2, WATCHDOG_SKIP_DOCKER: "1", WATCHDOG_DISK_MIN_PCT: "0", WATCHDOG_BACKUP_MANIFEST: missing } });
    await r(); await r();
    expect(alerts.length).toBe(before + 1);
    expect(alerts.at(-1)).toMatch(/backup manifest/);
  });
});
