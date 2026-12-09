import { NextResponse } from "next/server";

export const runtime = "nodejs";

// Liveness only: the Next.js process is up and can answer HTTP. No DB/dependency checks here —
// that's /api/ready. Intentionally unauthenticated (a load balancer/monitor shouldn't need a login).
export async function GET() {
  return NextResponse.json({ status: "ok" });
}
