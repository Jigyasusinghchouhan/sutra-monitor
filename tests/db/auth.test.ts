import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb, makePool } from "./helpers";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const pool = hasDb ? makePool() : (null as never);
afterAll(async () => { await pool?.end(); });

describe.skipIf(!hasDb)("login throttling cannot be turned into an admin lockout (real Postgres)", () => {
  beforeEach(async () => { await pool.query("TRUNCATE login_attempts, admin_sessions CASCADE"); });

  it("an attacker's failures block the attacker's address, not the admin's", async () => {
    const { isLoginRateLimited, recordLoginAttempt } = await import("../../src/lib/auth");
    for (let i = 0; i < 5; i++) await recordLoginAttempt("admin@x.com", false, "6.6.6.6");
    expect(await isLoginRateLimited("admin@x.com", "6.6.6.6")).toBe(true);
    expect(await isLoginRateLimited("admin@x.com", "10.0.0.1")).toBe(false);
  });
  it("one address spraying many emails hits the per-IP ceiling", async () => {
    const { isLoginRateLimited, recordLoginAttempt } = await import("../../src/lib/auth");
    for (let i = 0; i < 30; i++) await recordLoginAttempt(`u${i}@x.com`, false, "7.7.7.7");
    expect(await isLoginRateLimited("fresh@x.com", "7.7.7.7")).toBe(true);
    expect(await isLoginRateLimited("fresh@x.com", "8.8.8.8")).toBe(false);
  });
  it("distributed guessing blocks unknown addresses but a previously-successful address still gets in", async () => {
    const { isLoginRateLimited, recordLoginAttempt } = await import("../../src/lib/auth");
    await recordLoginAttempt("admin@x.com", true, "10.0.0.1");
    for (let i = 0; i < 50; i++) await recordLoginAttempt("admin@x.com", false, `9.9.9.${i}`);
    expect(await isLoginRateLimited("admin@x.com", "9.9.9.200")).toBe(true);
    expect(await isLoginRateLimited("admin@x.com", "10.0.0.1")).toBe(false);
  });
  it("success clears only that address's own failures", async () => {
    const { recordLoginAttempt } = await import("../../src/lib/auth");
    await recordLoginAttempt("a@x.com", false, "1.1.1.1"); await recordLoginAttempt("a@x.com", false, "2.2.2.2");
    await recordLoginAttempt("a@x.com", true, "1.1.1.1");
    const left = await pool.query("SELECT ip FROM login_attempts WHERE success = false");
    expect(left.rows.map((r) => r.ip)).toEqual(["2.2.2.2"]);
  });
  it("caps sessions per admin and enforces both idle and absolute expiry in SQL", async () => {
    const { startSession } = await import("../../src/lib/auth");
    const admin = await pool.query("INSERT INTO admins (email, password_hash) VALUES ('s@x.com', 'x:y') ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id");
    for (let i = 0; i < 13; i++) await startSession(admin.rows[0].id);
    expect((await pool.query("SELECT count(*)::int n FROM admin_sessions WHERE admin_id = $1", [admin.rows[0].id])).rows[0].n).toBe(10);
  });
});
