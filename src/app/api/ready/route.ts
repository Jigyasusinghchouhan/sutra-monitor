import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const runtime = "nodejs";

// "Ready to serve monitoring data" — distinct from /api/health's plain liveness check.
// Unauthenticated by design (an orchestrator/monitor checking this shouldn't need a login),
// and deliberately returns no internal error detail, only pass/fail per dependency.
export async function GET() {
  const checks: Record<string, boolean> = {};
  let dbOk = true;

  try {
    await db.query("SELECT 1");
    checks.database = true;
  } catch {
    checks.database = false;
    dbOk = false;
  }

  let worker: { healthy: boolean; lastCycleAt: string | null; lastExternalSyncAt: string | null } = {
    healthy: false,
    lastCycleAt: null,
    lastExternalSyncAt: null,
  };
  if (dbOk) {
    try {
      const result = await db.query(
        `SELECT last_cycle_at, last_external_sync_at, (now() - last_cycle_at) < interval '60 seconds' AS fresh
         FROM worker_health WHERE id = true`,
      );
      const row = result.rows[0];
      worker = {
        healthy: Boolean(row?.fresh),
        lastCycleAt: row?.last_cycle_at ?? null,
        lastExternalSyncAt: row?.last_external_sync_at ?? null,
      };
    } catch {
      // worker_health unreadable — report not-ready rather than fail the whole endpoint.
    }
  }
  checks.worker = worker.healthy;

  const ready = Object.values(checks).every(Boolean);
  return NextResponse.json({ ready, checks, worker }, { status: ready ? 200 : 503 });
}
