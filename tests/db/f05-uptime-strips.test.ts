import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";
import { fetchUptimeStrips } from "../../src/lib/features/f05-uptime-query";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000bb", email: "v@x", role: "viewer", mustChangePassword: false };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (path: string) => new NextRequest(`http://x${path}`, { method: "GET" });

type Env = { success: boolean; data: any; message: string | null };
async function json(res: Response): Promise<Env> { return (await res.json()) as Env; }

async function mkServer(name: string) {
  const r = await pool.query(`INSERT INTO servers (hostname, display_name, status, enrolled_at) VALUES ($1, $2, 'active', now()) RETURNING id`, [`${name}.internal`, name]);
  return r.rows[0].id as string;
}
/** One rollup row `hoursAgo` hours before the current hour bucket (same date_trunc the worker and the query use). */
const rollup = (checkId: string, hoursAgo: number, ok: number, fail = 0, unknown = 0) =>
  pool.query(
    `INSERT INTO check_result_hourly (check_id, bucket, ok_count, fail_count, unknown_count)
     VALUES ($1, date_trunc('hour', now()) - ($2 * interval '1 hour'), $3, $4, $5)`,
    [checkId, hoursAgo, ok, fail, unknown]);
const currentHour = async () => new Date((await pool.query("SELECT date_trunc('hour', now()) AS h")).rows[0].h).toISOString();

describe.skipIf(!hasDb)("F05 uptime strips (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query("TRUNCATE check_result_hourly");
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });

  describe("fetchUptimeStrips (query)", () => {
    it("returns a full oldest→newest hour series per check, null for hours without a rollup", async () => {
      const serverId = await mkServer("web-1");
      const check = await makeCheck(pool, { check_type: "systemd_service", server_id: serverId, name: "nginx.service" });
      await rollup(check.id, 0, 60);          // current hour: 100 %
      await rollup(check.id, 1, 2, 1);        // 66.67 %
      await rollup(check.id, 5, 9, 0, 1);     // unknown counts as not-ok → 90 %
      await rollup(check.id, 23, 0, 4);       // oldest hour in the window: 0 %
      await rollup(check.id, 24, 100);        // just outside the 24h window: ignored

      const strips = await fetchUptimeStrips(pool, serverId, 24);
      expect(Object.keys(strips)).toEqual([check.id]);
      const series = strips[check.id];
      expect(series).toHaveLength(24);
      const times = series.map((p) => new Date(p.hour).getTime());
      for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBe(3_600_000);
      expect(series[23].hour).toBe(await currentHour());
      expect(series[23]).toEqual({ hour: series[23].hour, okPct: 100, samples: 60 });
      expect(series[22]).toMatchObject({ okPct: 66.67, samples: 3 });
      expect(series[18]).toMatchObject({ okPct: 90, samples: 10 });
      expect(series[0]).toMatchObject({ okPct: 0, samples: 4 });
      const empty = series.filter((p) => p.okPct === null);
      expect(empty).toHaveLength(20);
      expect(empty.every((p) => p.samples === 0)).toBe(true);
    });

    it("includes only this server's non-archived checks; a check with no rollups is all null", async () => {
      const a = await mkServer("a");
      const b = await mkServer("b");
      const mine = await makeCheck(pool, { check_type: "docker_container", server_id: a, name: "api" });
      const quiet = await makeCheck(pool, { check_type: "systemd_service", server_id: a, name: "cron.service" });
      const archived = await makeCheck(pool, { check_type: "systemd_service", server_id: a, name: "old.service" });
      await pool.query("UPDATE checks SET archived_at = now() WHERE id = $1", [archived.id]);
      const other = await makeCheck(pool, { check_type: "systemd_service", server_id: b, name: "b.service" });
      const website = await makeCheck(pool, { check_type: "website", name: "site" });
      for (const c of [mine, archived, other, website]) await rollup(c.id, 0, 1);

      const strips = await fetchUptimeStrips(pool, a, 24);
      expect(Object.keys(strips).sort()).toEqual([mine.id, quiet.id].sort());
      expect(strips[quiet.id]).toHaveLength(24);
      expect(strips[quiet.id].every((p) => p.okPct === null)).toBe(true);
      expect(strips[mine.id][23].okPct).toBe(100);
    });

    it("honours the window length and returns {} for a server without checks", async () => {
      const serverId = await mkServer("w");
      const check = await makeCheck(pool, { check_type: "systemd_service", server_id: serverId, name: "x.service" });
      await rollup(check.id, 2, 1, 1);
      const three = await fetchUptimeStrips(pool, serverId, 3);
      expect(three[check.id].map((p) => p.okPct)).toEqual([50, null, null]);
      expect((await fetchUptimeStrips(pool, serverId, 1))[check.id]).toHaveLength(1);
      expect((await fetchUptimeStrips(pool, serverId, 168))[check.id]).toHaveLength(168);
      expect(await fetchUptimeStrips(pool, await mkServer("empty"), 24)).toEqual({});
    });
  });

  describe("GET /api/servers/[id]/uptime-strips", () => {
    it("envelope + 24 hours by default; viewers may read", async () => {
      const serverId = await mkServer("r");
      const check = await makeCheck(pool, { check_type: "systemd_service", server_id: serverId, name: "r.service" });
      await rollup(check.id, 0, 3, 1);
      const { GET } = await import("../../src/app/api/servers/[id]/uptime-strips/route");
      getCurrentAdmin.mockResolvedValue(viewer);
      const res = await GET(req(`/api/servers/${serverId}/uptime-strips`), ctx(serverId));
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.success).toBe(true); expect(body.message).toBeNull();
      expect(Object.keys(body.data)).toEqual([check.id]);
      expect(body.data[check.id]).toHaveLength(24);
      expect(body.data[check.id][23]).toMatchObject({ okPct: 75, samples: 4 });
      expect(typeof body.data[check.id][0].hour).toBe("string");
    });

    it("clamps ?hours= to 1–168 and falls back to 24 for junk", async () => {
      const serverId = await mkServer("c");
      const check = await makeCheck(pool, { check_type: "systemd_service", server_id: serverId, name: "c.service" });
      const { GET } = await import("../../src/app/api/servers/[id]/uptime-strips/route");
      const len = async (q: string) => (await json(await GET(req(`/api/servers/${serverId}/uptime-strips${q}`), ctx(serverId)))).data[check.id].length;
      expect(await len("?hours=6")).toBe(6);
      expect(await len("?hours=0")).toBe(1);
      expect(await len("?hours=9999")).toBe(168);
      expect(await len("?hours=abc")).toBe(24);
    });

    it("404 for a malformed id, 401 when signed out", async () => {
      const { GET } = await import("../../src/app/api/servers/[id]/uptime-strips/route");
      const bad = await GET(req("/api/servers/not-a-uuid/uptime-strips"), ctx("not-a-uuid"));
      expect(bad.status).toBe(404);
      expect((await json(bad)).success).toBe(false);
      getCurrentAdmin.mockResolvedValue(null);
      const id = "00000000-0000-4000-8000-000000000001";
      const anon = await GET(req(`/api/servers/${id}/uptime-strips`), ctx(id));
      expect(anon.status).toBe(401);
      expect((await json(anon)).success).toBe(false);
    });
  });
});
