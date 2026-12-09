import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb, makeCheck, makePool, reset } from "./helpers";

const { getCurrentAdmin } = vi.hoisted(() => ({ getCurrentAdmin: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentAdmin }));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!hasDb)("what a VIEWER actually receives (data-level RBAC, real Postgres)", () => {
  beforeEach(async () => { await reset(pool); getCurrentAdmin.mockReset(); });
  const viewer = { id: "v", email: "v@x", role: "viewer", mustChangePassword: false };
  const admin = { id: "a", email: "a@x", role: "admin", mustChangePassword: false };

  async function seed() {
    const check = await makeCheck(pool, { check_type: "website" });
    await pool.query("UPDATE checks SET config = $2 WHERE id = $1", [check.id, JSON.stringify({ url: "https://example.com/x.service", headers: { Authorization: "Bearer SECRET" }, body: "SECRETBODY", authUsername: "bob", authPasswordCiphertext: "aa:bb:cc" })]);
    await pool.query("INSERT INTO check_results (check_id, status, source, detail) VALUES ($1, 'fail', 'agent', $2)", [check.id, JSON.stringify({ state: "failed", recentLogs: ["password=hunter2"] })]);
    const inc = await pool.query("INSERT INTO incidents (check_id, severity, summary) VALUES ($1, 'critical', 's') RETURNING id", [check.id]);
    return { checkId: check.id as string, incidentId: inc.rows[0].id as string };
  }

  it("check results: raw log excerpts are admin-only", async () => {
    const { checkId } = await seed();
    const { GET } = await import("../../src/app/api/checks/[id]/results/route");
    getCurrentAdmin.mockResolvedValue(viewer);
    const v = await (await GET(new Request("http://x"), params(checkId))).json();
    expect(JSON.stringify(v)).not.toMatch(/hunter2|recentLogs/);
    getCurrentAdmin.mockResolvedValue(admin);
    expect(JSON.stringify(await (await GET(new Request("http://x"), params(checkId))).json())).toMatch(/hunter2/);
  });

  it("incident detail never exposes check secrets (headers, body, basic-auth user, password ciphertext) to anyone", async () => {
    const { incidentId } = await seed();
    const { GET } = await import("../../src/app/api/incidents/[id]/route");
    for (const who of [viewer, admin]) {
      getCurrentAdmin.mockResolvedValue(who);
      const text = JSON.stringify(await (await GET(new NextRequest("http://x"), params(incidentId))).json());
      expect(text).not.toMatch(/SECRET|bob|aa:bb:cc/);
      expect(text).toMatch(/x\.service/);
    }
  });

  it("checks list: viewers do not see headers/body/credentials", async () => {
    await seed();
    const { GET } = await import("../../src/app/api/checks/route");
    getCurrentAdmin.mockResolvedValue(viewer);
    const text = JSON.stringify(await (await GET()).json());
    expect(text).not.toMatch(/SECRET|bob|aa:bb:cc/);
  });
});
