import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool, reset } from "./helpers";
import { downSince } from "../../src/lib/features/f03-downfor";
import { DOWN_SINCE_LOOKBACK_DAYS, fetchDownSince, fetchWebsiteDownSince } from "../../src/lib/features/f03-downfor-query";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
// Static imports above load @/lib/db (which creates its pool at import time), so point it at the test DB before they run.
vi.hoisted(() => { process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; });

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000bb", email: "v@x", role: "viewer", mustChangePassword: false };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (path: string) => new NextRequest(`http://x${path}`);

type Env = { success: boolean; data: any; message: string | null };
async function json(res: Response): Promise<Env> { return (await res.json()) as Env; }

async function mkServer(name: string) {
  const r = await pool.query(
    `INSERT INTO servers (hostname, display_name, status, enrolled_at, environment, last_heartbeat) VALUES ($1, $2, 'active', now(), 'on_prem', now()) RETURNING id`,
    [`${name}.internal`, name]);
  return r.rows[0].id as string;
}
async function mkCheck(serverId: string, unit: string, o: { enabled?: boolean; paused?: boolean; archived?: boolean; type?: string } = {}) {
  const c = await pool.query(
    `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity, enabled, paused_at, archived_at)
     VALUES ($1, $2, $3, $4, 20, 2, 1, 'critical', $5, CASE WHEN $6 THEN now() ELSE NULL END, CASE WHEN $7 THEN now() ELSE NULL END) RETURNING id`,
    [o.type ?? "systemd_service", unit, serverId, JSON.stringify({ unit }), o.enabled ?? true, o.paused ?? false, o.archived ?? false]);
  return c.rows[0].id as string;
}
/** A serverless website (or SSL) check, as the Websites page creates it. */
async function mkWebsite(name: string, o: { enabled?: boolean; paused?: boolean; archived?: boolean; type?: "website" | "ssl" } = {}) {
  const type = o.type ?? "website";
  const config = type === "ssl" ? { hostname: `${name}.example.com` } : { url: `https://${name}.example.com` };
  const c = await pool.query(
    `INSERT INTO checks (check_type, name, server_id, config, interval_sec, failure_threshold, recovery_threshold, severity, enabled, paused_at, archived_at)
     VALUES ($1, $2, NULL, $3, 60, 2, 1, 'critical', $4, CASE WHEN $5 THEN now() ELSE NULL END, CASE WHEN $6 THEN now() ELSE NULL END) RETURNING id`,
    [type, name, JSON.stringify(config), o.enabled ?? true, o.paused ?? false, o.archived ?? false]);
  return c.rows[0].id as string;
}
/** One result `ageSec` seconds ago; returns its received_at as ISO (ms precision, like the API). */
async function result(checkId: string, status: "ok" | "fail" | "unknown", ageSec: number) {
  const r = await pool.query(
    `INSERT INTO check_results (check_id, status, source, idempotency_key, received_at) VALUES ($1, $2, 'agent', $3, now() - ($4 * interval '1 second')) RETURNING received_at`,
    [checkId, status, `f03:${checkId}:${ageSec}:${Math.random()}`, ageSec]);
  return new Date(r.rows[0].received_at).toISOString();
}
/** Results oldest first, spaced 10 s apart, the newest 10 s ago. Returns each row's ISO time. */
async function results(checkId: string, statuses: Array<"ok" | "fail" | "unknown">) {
  const out: string[] = [];
  for (const [i, s] of statuses.entries()) out.push(await result(checkId, s, (statuses.length - i) * 10));
  return out;
}

describe.skipIf(!hasDb)("F03 down-since (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });

  describe("fetchDownSince (query)", () => {
    it("returns the first fail after the latest ok, only for currently failing checks", async () => {
      const s = await mkServer("web-1");
      const failing = await mkCheck(s, "nginx.service");
      const at = await results(failing, ["ok", "ok", "fail", "fail"]);
      const passing = await mkCheck(s, "redis.service");
      await results(passing, ["fail", "fail", "ok"]);
      const noData = await mkCheck(s, "cron.service");
      const map = await fetchDownSince(s, { queryable: pool });
      expect(map).toEqual({ [failing]: at[2] });
      expect(map[passing]).toBeUndefined();
      expect(map[noData]).toBeUndefined();
    });

    it("an earlier recovered streak does not count; unknown results are part of the streak", async () => {
      const s = await mkServer("web-1");
      const a = await mkCheck(s, "a.service");
      const atA = await results(a, ["fail", "fail", "ok", "fail", "fail"]);
      const b = await mkCheck(s, "b.service");
      const atB = await results(b, ["ok", "unknown", "fail"]);
      expect(await fetchDownSince(s, { queryable: pool })).toEqual({ [a]: atA[3], [b]: atB[1] });
    });

    it("with no ok result, falls back to the earliest result in the window", async () => {
      const s = await mkServer("web-1");
      const c = await mkCheck(s, "x.service");
      const first = await result(c, "fail", 3 * 86_400);
      await result(c, "fail", 3600);
      await result(c, "fail", 10);
      expect(await fetchDownSince(s, { queryable: pool })).toEqual({ [c]: first });
    });

    it("bounds the lookback: results older than the window are ignored", async () => {
      const s = await mkServer("web-1");
      const c = await mkCheck(s, "x.service");
      const day = 86_400;
      await result(c, "ok", 40 * day);
      await result(c, "fail", 35 * day);
      const inWindow = await result(c, "fail", 20 * day);
      await result(c, "fail", 10);
      expect(DOWN_SINCE_LOOKBACK_DAYS).toBe(30);
      expect(await fetchDownSince(s, { queryable: pool })).toEqual({ [c]: inWindow });
      // A shorter window moves the fallback forward.
      const recent = await result(c, "fail", 2 * day);
      expect(await fetchDownSince(s, { queryable: pool, lookbackDays: 5 })).toEqual({ [c]: recent });
    });

    it("excludes disabled, paused, archived and heartbeat checks, and other servers' checks", async () => {
      const s = await mkServer("web-1");
      const other = await mkServer("web-2");
      const excluded = [{ enabled: false }, { paused: true }, { archived: true }, { type: "agent_heartbeat" }];
      for (const [i, o] of excluded.entries()) await results(await mkCheck(s, `excluded-${i}.service`, o), ["ok", "fail"]);
      const elsewhere = await mkCheck(other, "y.service");
      await results(elsewhere, ["ok", "fail"]);
      expect(await fetchDownSince(s, { queryable: pool })).toEqual({});
      expect(Object.keys(await fetchDownSince(other, { queryable: pool }))).toEqual([elsewhere]);
    });

    it("agrees with the pure downSince() helper on the same rows", async () => {
      const s = await mkServer("web-1");
      const c = await mkCheck(s, "z.service");
      await results(c, ["fail", "ok", "unknown", "ok", "ok", "fail", "unknown", "fail", "fail"]);
      const rows = await pool.query(`SELECT status, received_at AS "at" FROM check_results WHERE check_id = $1`, [c]);
      const expected = downSince(rows.rows as Array<{ status: string; at: Date }>);
      expect(expected).not.toBeNull();
      expect(await fetchDownSince(s, { queryable: pool })).toEqual({ [c]: expected });
    });
  });

  describe("fetchWebsiteDownSince + GET /api/websites/down-since", () => {
    it("covers only currently failing serverless website/SSL checks, with the same streak rule", async () => {
      const web = await mkWebsite("shop");
      const atWeb = await results(web, ["ok", "fail", "ok", "unknown", "fail"]);
      const ssl = await mkWebsite("api", { type: "ssl" });
      const atSsl = await results(ssl, ["fail", "fail"]);
      const up = await mkWebsite("blog");
      await results(up, ["fail", "ok"]);
      for (const [i, o] of [{ enabled: false }, { paused: true }, { archived: true }].entries()) {
        await results(await mkWebsite(`excluded-${i}`, o), ["ok", "fail"]);
      }
      const s = await mkServer("web-1");
      const serverCheck = await mkCheck(s, "nginx.service");
      await results(serverCheck, ["ok", "fail"]);

      expect(await fetchWebsiteDownSince({ queryable: pool })).toEqual({ [web]: atWeb[3], [ssl]: atSsl[0] });
      // The server-scoped query is unaffected by the refactor and never sees website checks.
      expect(Object.keys(await fetchDownSince(s, { queryable: pool }))).toEqual([serverCheck]);
    });

    it("bounds the lookback the same way (30 days by default)", async () => {
      const web = await mkWebsite("shop");
      const day = 86_400;
      await result(web, "ok", 40 * day);
      const inWindow = await result(web, "fail", 20 * day);
      await result(web, "fail", 10);
      expect(await fetchWebsiteDownSince({ queryable: pool })).toEqual({ [web]: inWindow });
      const recent = await result(web, "fail", 2 * day);
      expect(await fetchWebsiteDownSince({ queryable: pool, lookbackDays: 5 })).toEqual({ [web]: recent });
    });

    it("the route returns the map in the standard envelope for viewers, and 401 without a session", async () => {
      const web = await mkWebsite("shop");
      const at = await results(web, ["ok", "fail", "fail"]);
      const { GET } = await import("../../src/app/api/websites/down-since/route");
      for (const who of [admin, viewer]) {
        getCurrentAdmin.mockResolvedValue(who);
        const res = await GET();
        expect(res.status).toBe(200);
        expect(await json(res)).toEqual({ success: true, data: { [web]: at[1] }, message: null });
      }
      getCurrentAdmin.mockResolvedValue(null);
      const res = await GET();
      expect(res.status).toBe(401);
      expect((await json(res)).success).toBe(false);
    });
  });

  describe("GET /api/servers/[id]/down-since", () => {
    it("returns the map in the standard envelope, for viewers too (read-only)", async () => {
      const s = await mkServer("web-1");
      const c = await mkCheck(s, "nginx.service");
      const at = await results(c, ["ok", "fail", "fail"]);
      const { GET } = await import("../../src/app/api/servers/[id]/down-since/route");
      for (const who of [admin, viewer]) {
        getCurrentAdmin.mockResolvedValue(who);
        const res = await GET(req(`/api/servers/${s}/down-since`), ctx(s));
        expect(res.status).toBe(200);
        expect(await json(res)).toEqual({ success: true, data: { [c]: at[1] }, message: null });
      }
    });

    it("an unknown (valid) server id is an empty map; a malformed id is a 404 envelope", async () => {
      const { GET } = await import("../../src/app/api/servers/[id]/down-since/route");
      const unknown = "00000000-0000-4000-8000-000000000123";
      expect(await json(await GET(req(`/api/servers/${unknown}/down-since`), ctx(unknown)))).toEqual({ success: true, data: {}, message: null });
      const bad = await GET(req("/api/servers/nope/down-since"), ctx("nope"));
      expect(bad.status).toBe(404);
      expect(await json(bad)).toEqual({ success: false, data: null, message: expect.any(String) });
    });

    it("requires a session (401 envelope)", async () => {
      getCurrentAdmin.mockResolvedValue(null);
      const { GET } = await import("../../src/app/api/servers/[id]/down-since/route");
      const s = await mkServer("web-1");
      const res = await GET(req(`/api/servers/${s}/down-since`), ctx(s));
      expect(res.status).toBe(401);
      expect((await json(res)).success).toBe(false);
    });
  });
});
