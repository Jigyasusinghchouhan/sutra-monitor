import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });

const alice = { id: "00000000-0000-4000-8000-0000000f10a1", email: "f10-alice@x", role: "admin", mustChangePassword: false };
const bob = { id: "00000000-0000-4000-8000-0000000f10b2", email: "f10-bob@x", role: "admin", mustChangePassword: false };
const viewer = { id: "00000000-0000-4000-8000-0000000f10c3", email: "f10-viewer@x", role: "viewer", mustChangePassword: false };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (path: string, init?: { method?: string; body?: unknown }) =>
  new NextRequest(`http://x${path}`, { method: init?.method ?? "GET", headers: { "content-type": "application/json" }, ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });

type Env = { success: boolean; data: any; message: string | null };
async function json(res: Response): Promise<Env> { return (await res.json()) as Env; }

const state = (health?: string) => ({ search: "", filters: health ? { health } : {}, sort: { key: "health", dir: "asc" } });

async function routes() {
  const list = await import("../../src/app/api/saved-views/route");
  const item = await import("../../src/app/api/saved-views/[id]/route");
  return { list, item };
}
async function create(as: typeof alice, body: Record<string, unknown>) {
  getCurrentAdmin.mockResolvedValue(as);
  const { list } = await routes();
  return list.POST(req("/api/saved-views", { method: "POST", body }));
}
async function defaults(adminId: string, table: string) {
  return (await pool.query("SELECT name FROM saved_views WHERE admin_id = $1 AND table_key = $2 AND is_default ORDER BY name", [adminId, table])).rows.map((r) => r.name);
}

describe.skipIf(!hasDb)("F10 saved views API (real Postgres)", () => {
  beforeEach(async () => {
    for (const a of [alice, bob, viewer]) {
      await pool.query("INSERT INTO admins (id, email, password_hash, role) VALUES ($1, $2, 'x:y', $3) ON CONFLICT DO NOTHING", [a.id, a.email, a.role]);
    }
    await pool.query("TRUNCATE saved_views");
    getCurrentAdmin.mockReset();
  });

  it("creates, lists and returns the envelope; state is normalised", async () => {
    const res = await create(alice, { table: "servers", name: "  Bad ones ", state: { search: "web", filters: { health: "unhealthy", hosting: "all" }, sort: { key: "cpu", dir: "desc" } } });
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.success).toBe(true); expect(body.message).toBeNull();
    expect(body.data.view).toMatchObject({ tableKey: "servers", name: "Bad ones", isDefault: false, state: { search: "web", filters: { health: "unhealthy" }, sort: { key: "cpu", dir: "desc" } } });

    getCurrentAdmin.mockResolvedValue(alice);
    const { list } = await routes();
    const listed = await json(await list.GET(req("/api/saved-views?table=servers")));
    expect(listed.data.views.map((v: any) => v.name)).toEqual(["Bad ones"]);
    expect((await json(await list.GET(req("/api/saved-views?table=agents")))).data.views).toEqual([]);
  });

  it("ownership isolation: another user can neither see, change nor delete my views", async () => {
    const mine = (await json(await create(alice, { table: "servers", name: "Mine", state: state("unhealthy") }))).data.view;
    const { list, item } = await routes();

    getCurrentAdmin.mockResolvedValue(bob);
    expect((await json(await list.GET(req("/api/saved-views?table=servers")))).data.views).toEqual([]);
    expect((await item.PATCH(req("/x", { method: "PATCH", body: { name: "Stolen" } }), ctx(mine.id))).status).toBe(404);
    expect((await item.PATCH(req("/x", { method: "PATCH", body: { isDefault: true } }), ctx(mine.id))).status).toBe(404);
    expect((await item.DELETE(req("/x", { method: "DELETE" }), ctx(mine.id))).status).toBe(404);
    // Bob may use the same name for his own view (uniqueness is per user).
    expect((await create(bob, { table: "servers", name: "Mine", state: state() })).status).toBe(201);

    const row = (await pool.query("SELECT name, admin_id FROM saved_views WHERE id = $1", [mine.id])).rows[0];
    expect(row).toEqual({ name: "Mine", admin_id: alice.id });
    getCurrentAdmin.mockResolvedValue(alice);
    expect((await json(await list.GET(req("/api/saved-views?table=servers")))).data.views.map((v: any) => v.id)).toEqual([mine.id]);
  });

  it("single default per user and table: setting one clears the others (and nobody else's)", async () => {
    const a = (await json(await create(alice, { table: "servers", name: "A", state: state("unhealthy"), isDefault: true }))).data.view;
    const b = (await json(await create(alice, { table: "servers", name: "B", state: state("healthy"), isDefault: true }))).data.view;
    await create(alice, { table: "agents", name: "Agents default", state: { search: "", filters: { status: "offline" } }, isDefault: true });
    await create(bob, { table: "servers", name: "Bob default", state: state(), isDefault: true });
    expect(await defaults(alice.id, "servers")).toEqual(["B"]);

    getCurrentAdmin.mockResolvedValue(alice);
    const { list, item } = await routes();
    const patched = await json(await item.PATCH(req("/x", { method: "PATCH", body: { isDefault: true } }), ctx(a.id)));
    expect(patched.data.view.isDefault).toBe(true);
    expect(await defaults(alice.id, "servers")).toEqual(["A"]);
    expect(await defaults(alice.id, "agents")).toEqual(["Agents default"]);
    expect(await defaults(bob.id, "servers")).toEqual(["Bob default"]);

    // Default comes first in the list.
    expect((await json(await list.GET(req("/api/saved-views?table=servers")))).data.views.map((v: any) => v.name)).toEqual(["A", "B"]);

    // Unsetting leaves no default.
    await item.PATCH(req("/x", { method: "PATCH", body: { isDefault: false } }), ctx(a.id));
    expect(await defaults(alice.id, "servers")).toEqual([]);
    expect(b.id).toBeTruthy();

    // The database itself refuses a second default (partial unique index).
    await pool.query("UPDATE saved_views SET is_default = true WHERE id = $1", [a.id]);
    await expect(pool.query("UPDATE saved_views SET is_default = true WHERE id = $1", [b.id])).rejects.toMatchObject({ code: "23505" });
  });

  it("viewers are allowed: their views are personal", async () => {
    const res = await create(viewer, { table: "notifications", name: "Failed only", state: { search: "", filters: { status: "failed" }, sort: null }, isDefault: true });
    expect(res.status).toBe(201);
    const view = (await json(res)).data.view;
    getCurrentAdmin.mockResolvedValue(viewer);
    const { item } = await routes();
    const renamed = await json(await item.PATCH(req("/x", { method: "PATCH", body: { name: "Failed" } }), ctx(view.id)));
    expect(renamed.success).toBe(true); expect(renamed.data.view.name).toBe("Failed");
    expect((await item.DELETE(req("/x", { method: "DELETE" }), ctx(view.id))).status).toBe(200);
    expect((await pool.query("SELECT count(*)::int AS n FROM saved_views WHERE admin_id = $1", [viewer.id])).rows[0].n).toBe(0);
  });

  it("validates input: name, state size, duplicates, table key, auth", async () => {
    expect((await create(alice, { table: "servers", name: "", state: state() })).status).toBe(400);
    expect((await create(alice, { table: "servers", name: "x".repeat(81), state: state() })).status).toBe(400);
    expect((await create(alice, { table: "Servers!", name: "x", state: state() })).status).toBe(400);
    expect((await create(alice, { table: "servers", name: "x", state: { filters: { k: 3 } } })).status).toBe(400);
    const huge: Record<string, string[]> = {};
    for (let i = 0; i < 30; i++) huge[`k${i}`] = Array.from({ length: 50 }, (_, j) => `value-${i}-${j}-xxxxxxxx`);
    const tooBig = await create(alice, { table: "servers", name: "big", state: { search: "", filters: huge } });
    expect(tooBig.status).toBe(400);
    expect((await json(tooBig)).message).toMatch(/too large/);

    expect((await create(alice, { table: "servers", name: "Dup", state: state() })).status).toBe(201);
    const dup = await create(alice, { table: "servers", name: "Dup", state: state("unhealthy") });
    expect(dup.status).toBe(409);
    expect((await json(dup)).success).toBe(false);

    getCurrentAdmin.mockResolvedValue(alice);
    const { list, item } = await routes();
    expect((await list.GET(req("/api/saved-views"))).status).toBe(400);
    expect((await item.PATCH(req("/x", { method: "PATCH", body: {} }), ctx("00000000-0000-4000-8000-000000000001"))).status).toBe(400);
    expect((await item.PATCH(req("/x", { method: "PATCH", body: { name: "y" } }), ctx("not-a-uuid"))).status).toBe(404);

    getCurrentAdmin.mockResolvedValue(null);
    expect((await list.GET(req("/api/saved-views?table=servers"))).status).toBe(401);
  });

  it("changes are audited", async () => {
    const view = (await json(await create(alice, { table: "agents", name: "Audited", state: { search: "", filters: { status: "offline" } } }))).data.view;
    getCurrentAdmin.mockResolvedValue(alice);
    const { item } = await routes();
    await item.PATCH(req("/x", { method: "PATCH", body: { name: "Audited 2" } }), ctx(view.id));
    await item.DELETE(req("/x", { method: "DELETE" }), ctx(view.id));
    const actions = (await pool.query("SELECT action FROM audit_log WHERE target_type = 'saved_view' AND target_id = $1 ORDER BY id", [view.id])).rows.map((r) => r.action);
    expect(actions).toEqual(["saved_view.create", "saved_view.update", "saved_view.delete"]);
  });
});
