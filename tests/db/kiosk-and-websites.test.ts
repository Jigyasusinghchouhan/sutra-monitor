import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NEXT_PUBLIC_APP_URL = "https://monitor.example.test";

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: "00000000-0000-4000-8000-0000000000aa", email: "a@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000000bb", email: "v@x", role: "viewer", mustChangePassword: false };
const req = (path: string, init: ConstructorParameters<typeof NextRequest>[1] = {}) => new NextRequest(`http://x${path}`, { method: "GET", ...init });

async function seedAdmin() {
  await pool.query(`INSERT INTO admins (id, email, password_hash, role) VALUES ($1, 'a@x', 'x', 'admin') ON CONFLICT DO NOTHING`, [admin.id]);
}

describe.skipIf(!hasDb)("TV kiosk keys (real Postgres)", () => {
  beforeEach(async () => {
    await reset(pool);
    await pool.query("TRUNCATE kiosk_keys, admin_sessions CASCADE");
    await seedAdmin();
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
  });

  it("creates a key (shown once), signs in through it with a long session, and the wall's account is a read-only viewer", async () => {
    const { POST } = await import("../../src/app/api/kiosk-keys/route");
    const created = await POST(req("/api/kiosk-keys", { method: "POST", body: JSON.stringify({ label: "NOC wall" }) }));
    expect(created.status).toBe(201);
    const { data } = await created.json() as { data: { id: string; url: string } };
    expect(data.url).toMatch(/^https:\/\/monitor\.example\.test\/api\/kiosk\/enter\?key=/);
    const key = new URL(data.url).searchParams.get("key")!;

    const stored = await pool.query("SELECT key_hash, admin_id FROM kiosk_keys WHERE id = $1", [data.id]);
    expect(stored.rows[0].key_hash).not.toContain(key); // only a hash is stored
    const acct = await pool.query("SELECT role, is_active FROM admins WHERE id = $1", [stored.rows[0].admin_id]);
    expect(acct.rows[0]).toEqual({ role: "viewer", is_active: true });

    const { GET } = await import("../../src/app/api/kiosk/enter/route");
    const res = await GET(req(`/api/kiosk/enter?key=${encodeURIComponent(key)}`));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://monitor.example.test/tv");
    const cookies = res.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith("monitor_session=")) ?? "";
    const kiosk = cookies.find((c) => c.startsWith("monitor_kiosk=")) ?? "";
    expect(session).toMatch(/HttpOnly/i);
    expect(Number(/Max-Age=(\d+)/i.exec(session)?.[1])).toBe(24 * 30 * 3600);
    expect(kiosk).toMatch(/HttpOnly/i); // the key is never readable by page scripts
    expect((await pool.query("SELECT count(*)::int n FROM admin_sessions WHERE admin_id = $1", [stored.rows[0].admin_id])).rows[0].n).toBe(1);
    expect((await pool.query("SELECT last_used_at FROM kiosk_keys WHERE id = $1", [data.id])).rows[0].last_used_at).not.toBeNull();
  });

  it("rejects a wrong key and a revoked key; revoking ends sessions and disables the account", async () => {
    const { createKioskKey, revokeKioskKey, adminForKioskKey } = await import("../../src/lib/kiosk");
    const { GET } = await import("../../src/app/api/kiosk/enter/route");
    expect((await GET(req("/api/kiosk/enter?key=not-a-real-key-not-a-real-key"))).status).toBe(401);
    expect((await GET(req("/api/kiosk/enter"))).status).toBe(401);

    const { id, key } = await createKioskKey("lobby", admin.id);
    expect((await GET(req(`/api/kiosk/enter?key=${encodeURIComponent(key)}`))).status).toBe(307);
    expect(await revokeKioskKey(id)).toBe(true);
    expect(await revokeKioskKey(id)).toBe(false);
    expect(await adminForKioskKey(key)).toBeNull();
    expect((await GET(req(`/api/kiosk/enter?key=${encodeURIComponent(key)}`))).status).toBe(401);
    expect((await pool.query("SELECT count(*)::int n FROM admin_sessions")).rows[0].n).toBe(0);
  });

  it("renew: a browser holding a live kiosk cookie gets a fresh session; no cookie, a wrong key or a revoked key go to /login", async () => {
    const { createKioskKey, revokeKioskKey } = await import("../../src/lib/kiosk");
    const { GET } = await import("../../src/app/api/kiosk/renew/route");
    const withCookie = (key: string) => req("/api/kiosk/renew", { headers: { cookie: `monitor_kiosk=${key}` } });

    const none = await GET(req("/api/kiosk/renew"));
    expect(none.status).toBe(307);
    expect(none.headers.get("location")).toBe("https://monitor.example.test/login");

    const { id, key } = await createKioskKey("lobby", admin.id);
    const ok = await GET(withCookie(key));
    expect(ok.headers.get("location")).toBe("https://monitor.example.test/tv");
    expect(ok.headers.getSetCookie().some((c) => c.startsWith("monitor_session="))).toBe(true);
    expect((await pool.query("SELECT count(*)::int n FROM admin_sessions")).rows[0].n).toBe(1);

    expect((await GET(withCookie("wrong-key-wrong-key-wrong-key"))).headers.get("location")).toBe("https://monitor.example.test/login");
    await revokeKioskKey(id);
    const revoked = await GET(withCookie(key));
    expect(revoked.headers.get("location")).toBe("https://monitor.example.test/login");
    expect(revoked.headers.getSetCookie().some((c) => /^monitor_kiosk=;/.test(c))).toBe(true); // stale cookie cleared
  });

  it("only admins can create, list or revoke; generated accounts stay out of the Users list", async () => {
    const { POST, GET } = await import("../../src/app/api/kiosk-keys/route");
    getCurrentAdmin.mockResolvedValue(viewer);
    expect((await POST(req("/api/kiosk-keys", { method: "POST", body: JSON.stringify({ label: "x" }) }))).status).toBe(403);
    expect((await GET()).status).toBe(403);

    getCurrentAdmin.mockResolvedValue(admin);
    expect((await POST(req("/api/kiosk-keys", { method: "POST", body: JSON.stringify({ label: "" }) }))).status).toBe(400);
    expect((await POST(req("/api/kiosk-keys", { method: "POST", body: JSON.stringify({ label: "Lobby TV" }) }))).status).toBe(201);
    const list = await (await GET()).json() as { data: { keys: Array<{ label: string }> } };
    expect(list.data.keys.map((k) => k.label)).toEqual(["Lobby TV"]);

    const { GET: listAdmins } = await import("../../src/app/api/admins/route");
    const admins = await (await listAdmins()).json() as { admins: Array<{ email: string }> };
    expect(admins.admins.some((a) => a.email.endsWith("@kiosk.invalid"))).toBe(false);
  });
});

describe.skipIf(!hasDb)("website summary (real Postgres)", () => {
  beforeEach(async () => { await reset(pool); await seedAdmin(); getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin); });
  const site = async (name: string, url: string, status: "ok" | "fail" | null, extra: { paused?: boolean; type?: string; detail?: object; hoursAgo?: number } = {}) => {
    const c = await makeCheck(pool, { check_type: extra.type ?? "website", name });
    await pool.query("UPDATE checks SET config = $2::jsonb, paused_at = $3 WHERE id = $1", [c.id, JSON.stringify({ url }), extra.paused ? new Date() : null]);
    if (status) await pool.query("INSERT INTO check_results (check_id, status, detail, received_at) VALUES ($1, $2, $3::jsonb, now() - ($4 || ' hours')::interval)", [c.id, status, JSON.stringify(extra.detail ?? {}), String(extra.hoursAgo ?? 0)]);
    return c.id as string;
  };

  it("counts up / down / paused / unknown, lists down sites longest first, and finds the SSL certificate nearest expiry", async () => {
    const { fetchWebsiteSummary } = await import("../../src/lib/website-summary");
    await site("api.up", "https://api.example.com/", "ok");
    const downOld = await site("old.down", "https://old.example.com/x", "fail", { detail: { statusCode: 502 }, hoursAgo: 10 });
    await site("new.down", "https://new.example.com/", "fail", { detail: { error: "timeout" }, hoursAgo: 1 });
    await site("lan.paused", "https://lan.example.com/", "fail", { paused: true });
    await site("never.run", "https://never.example.com/", null);
    await site("cert.a", "https://a.example.com/", "ok", { type: "ssl", detail: { daysRemaining: 40 } });
    await site("cert.b", "https://b.example.com/", "ok", { type: "ssl", detail: { daysRemaining: 9 } });
    await pool.query("INSERT INTO incidents (check_id, status, severity, opened_at) VALUES ($1, 'acknowledged', 'critical', now() - interval '30 hours')", [downOld]).catch(() => undefined);

    const s = await fetchWebsiteSummary(pool);
    expect(s).toMatchObject({ total: 7, up: 3, down: 2, paused: 1, unknown: 1, sslSoonest: { name: "cert.b", daysRemaining: 9 } });
    expect(s.items.map((i) => i.name)).toEqual(["old.down", "new.down"]);
    expect(s.items[0]).toMatchObject({ host: "old.example.com", statusCode: 502, type: "website" });
    expect(s.items[1]).toMatchObject({ host: "new.example.com", error: "timeout" });
  });

  it("route needs monitoring:read and returns the envelope", async () => {
    const { GET } = await import("../../src/app/api/websites/summary/route");
    getCurrentAdmin.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    getCurrentAdmin.mockResolvedValue(viewer);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { total: number } }).data.total).toBe(0);
  });
});
