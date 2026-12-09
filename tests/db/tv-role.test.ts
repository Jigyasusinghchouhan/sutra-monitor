import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makePool } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const tv = { id: "00000000-0000-4000-8000-0000000000cc", email: "tv@x", role: "tv", mustChangePassword: false };
const req = (path: string) => new NextRequest(`http://x${path}`);

describe.skipIf(!hasDb)("tv role over the real API (Postgres)", () => {
  beforeEach(() => { getCurrentAdmin.mockReset(); getCurrentAdmin.mockResolvedValue(tv); });

  it("the database accepts the tv role", async () => {
    await pool.query("DELETE FROM admins WHERE email = 'tv-role-test@x'");
    const r = await pool.query("INSERT INTO admins (email, password_hash, role) VALUES ('tv-role-test@x', 'x', 'tv') RETURNING role");
    expect(r.rows[0].role).toBe("tv");
    await pool.query("DELETE FROM admins WHERE email = 'tv-role-test@x'");
  });

  it("can read the TV data", async () => {
    expect((await (await import("../../src/app/api/servers/route")).GET()).status).toBe(200);
    expect((await (await import("../../src/app/api/dashboard/summary/route")).GET()).status).toBe(200);
    expect((await (await import("../../src/app/api/websites/summary/route")).GET()).status).toBe(200);
  });

  it("is refused everything else", async () => {
    expect((await (await import("../../src/app/api/incidents/route")).GET(req("/api/incidents"))).status).toBe(403);
    expect((await (await import("../../src/app/api/checks/route")).GET()).status).toBe(403);
    expect((await (await import("../../src/app/api/admins/route")).GET()).status).toBe(403);
    expect((await (await import("../../src/app/api/audit-log/route")).GET(req("/api/audit-log"))).status).toBe(403);
  });
});
