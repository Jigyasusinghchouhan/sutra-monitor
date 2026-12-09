import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makePool, reset } from "./helpers";
import { getPipelineStatus } from "../../apps/worker/src/pipeline-status";
import { pingDeadman } from "../../apps/worker/src/deadman";

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); delete process.env.MONITOR_DEADMAN_URL; delete process.env.MONITOR_ALLOW_PRIVATE_TARGETS; });

describe.skipIf(!hasDb)("monitor-the-monitor (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("TRUNCATE worker_health"); });
  const worker = (ageSec: number) => pool.query("INSERT INTO worker_health (id, pid, started_at, last_cycle_at, updated_at) VALUES (true, 1, now(), now() - ($1 * interval '1 second'), now())", [ageSec]);

  it("reports STOPPED when the worker is not completing cycles (alerts are not being evaluated)", async () => {
    await worker(600);
    const s = await getPipelineStatus(pool);
    expect(s.overall).toBe("stopped"); expect(s.reasons[0]).toMatch(/NOT being evaluated/);
  });
  it("reports STOPPED when the worker has never reported", async () => { expect((await getPipelineStatus(pool)).overall).toBe("stopped"); });
  it("reports ok when healthy and degraded for stale agents / overdue or exhausted notifications", async () => {
    await worker(5);
    expect((await getPipelineStatus(pool)).overall).toBe("ok");
    await pool.query("INSERT INTO servers (hostname, display_name, status, last_heartbeat) VALUES ('h', 'S', 'stale', now() - interval '1 hour')");
    const stale = await getPipelineStatus(pool);
    expect(stale.overall).toBe("degraded"); expect(stale.agents.stale).toBe(1);
  });
  it("dead-man ping is sent only while the pipeline is healthy (silence is the alarm)", async () => {
    let hits = 0;
    const srv = http.createServer((_q, r) => { hits += 1; r.end("ok"); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    process.env.MONITOR_ALLOW_PRIVATE_TARGETS = "true";
    process.env.MONITOR_DEADMAN_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/ping`;
    try {
      await worker(5);
      expect((await pingDeadman(pool)).pinged).toBe(true); expect(hits).toBe(1);
      await pool.query("UPDATE worker_health SET last_cycle_at = now() - interval '10 minutes'");
      const withheld = await pingDeadman(pool);
      expect(withheld.pinged).toBe(false); expect(hits).toBe(1);
      delete process.env.MONITOR_DEADMAN_URL;
      expect((await pingDeadman(pool)).reason).toBe("not configured");
    } finally { srv.close(); }
  });
});
