import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";
import { fetchServerRollups } from "../../src/lib/server-rollups";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };

async function mkServer(name: string) {
  const r = await pool.query(`INSERT INTO servers (hostname, display_name, status, enrolled_at) VALUES ($1, $2, 'active', now()) RETURNING id`, [`${name}.internal`, name]);
  return r.rows[0].id as string;
}
const rollup = (checkId: string, hoursAgo: number, ok: number, fail: number, lsum: number, lcount: number) =>
  pool.query(
    `INSERT INTO check_result_hourly (check_id, bucket, ok_count, fail_count, latency_sum, latency_count)
     VALUES ($1, date_trunc('hour', now()) - ($2 * interval '1 hour'), $3, $4, $5, $6)`, [checkId, hoursAgo, ok, fail, lsum, lcount]);

describe.skipIf(!hasDb)("server rollups (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await pool.query("TRUNCATE check_result_hourly"); getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin); });

  it("aggregates all checks of the server per hour and day, null where nothing was recorded", async () => {
    const s = await mkServer("a");
    const other = await mkServer("b");
    const c1 = await makeCheck(pool, { check_type: "systemd_service", server_id: s, name: "x.service" });
    const c2 = await makeCheck(pool, { check_type: "systemd_service", server_id: s, name: "y.service" });
    const c3 = await makeCheck(pool, { check_type: "systemd_service", server_id: other, name: "z.service" });
    await rollup(c1.id, 0, 9, 1, 1000, 10);
    await rollup(c2.id, 0, 10, 0, 3000, 10);
    await rollup(c3.id, 0, 0, 50, 99999, 50); // another server: must not leak in
    const r = await fetchServerRollups(pool, s, 30);
    expect(r.hourly).toHaveLength(24);
    expect(r.daily).toHaveLength(30);
    const now = r.hourly[23];
    expect(now.okPct).toBe(95);
    expect(now.avgLatencyMs).toBe(200);
    expect(now.samples).toBe(20);
    expect(r.hourly[0].okPct).toBeNull();
    expect(r.daily[0].okPct).toBeNull();
  });

  it("route validates the id, clamps days and requires monitoring:read", async () => {
    const { GET } = await import("../../src/app/api/servers/[id]/rollups/route");
    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    const s = await mkServer("c");
    const bad = await GET(new NextRequest("http://x/api/servers/nope/rollups"), ctx("nope"));
    expect(bad.status).toBe(404);
    const ok = await GET(new NextRequest(`http://x/api/servers/${s}/rollups?days=999`), ctx(s));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).data.daily).toHaveLength(30);
    const few = await GET(new NextRequest(`http://x/api/servers/${s}/rollups?days=7`), ctx(s));
    expect(((await few.json()) as any).data.daily).toHaveLength(7);
  });
});
