import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { fetchRecentEvents } from "@/lib/events";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const events = await fetchRecentEvents();
  return NextResponse.json({ events });
}
