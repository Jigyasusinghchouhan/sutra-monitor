import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MONITOR_BOOTSTRAP_TOKEN = "t".repeat(32);
process.env.MONITOR_ALLOWED_EMAIL_DOMAIN = "sutra.ai"; // the restriction is opt-in for open-source installs

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const admin = { id: crypto.randomUUID(), email: "acting.admin@sutra.ai", role: "admin", mustChangePassword: false };   // own id: other test files use fixed ids
const boot = (email: string) => new NextRequest("http://x/api/auth/bootstrap", { method: "POST", headers: { "x-bootstrap-token": "t".repeat(32), "content-type": "application/json" }, body: JSON.stringify({ email, password: "a-long-enough-password" }) });
const add = (email: string, role = "viewer") => new NextRequest("http://x/api/admins", { method: "POST", body: JSON.stringify({ email, password: "a-long-enough-password", role }) });

describe.skipIf(!hasDb)("create administrator / add user accept only @sutra.ai (real Postgres)", () => {
  // admins and audit_log are shared with other test files (audit_log is append-only), so these tests add uniquely named rows and never truncate.
  const unique = () => `p${Date.now()}${Math.floor(Math.random() * 1e6)}`;

  it("the first administrator must have a @sutra.ai address; others are refused and nothing is created", async () => {
    const { POST } = await import("../../src/app/api/auth/bootstrap/route");
    const before = (await pool.query("SELECT count(*)::int n FROM admins")).rows[0].n;
    for (const bad of ["boss@gmail.com", "x@sutra.ai.evil.com", "x@sub.sutra.ai", "x@sutra.com"]) {
      const res = await POST(boot(bad));
      expect(res.status, bad).toBe(400);
      expect((await res.json()).error).toMatch(/@sutra\.ai/);
    }
    expect((await pool.query("SELECT count(*)::int n FROM admins")).rows[0].n).toBe(before);
    // A company address passes the domain rule: 201 when no administrator exists yet, 409 when one already does. Never the 400 domain error.
    const ok = await POST(boot(`Boot.${unique()}@sutra.ai`));
    expect([201, 409]).toContain(ok.status);
  });

  it("an administrator can only add users with a @sutra.ai address", async () => {
    const { POST } = await import("../../src/app/api/admins/route");
    await pool.query(`INSERT INTO admins (id, email, password_hash, role) VALUES ($1, $2, 'x', 'admin')`, [admin.id, `acting.${unique()}@sutra.ai`]);
    getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(admin);
    for (const bad of ["x@gmail.com", "x@sutra.com", "x@sutra.ai.evil.com"]) expect((await POST(add(bad))).status, bad).toBe(400);
    const good = `new.person.${unique()}@sutra.ai`;
    expect((await POST(add(good))).status).toBe(201);
    expect((await pool.query("SELECT count(*)::int n FROM admins WHERE email = $1", [good])).rows[0].n).toBe(1);
    expect((await pool.query("SELECT count(*)::int n FROM admins WHERE email LIKE '%@gmail.com' OR email LIKE '%@sutra.com' OR email LIKE '%evil.com'")).rows[0].n).toBe(0);
  });
});
