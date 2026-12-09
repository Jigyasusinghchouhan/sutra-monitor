import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { fetchFlowerStatus } from "@/lib/flower-monitor";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("tv:read"); if ("error" in authz) return authz.error;
  try {
    const instances = await fetchFlowerStatus();
    return NextResponse.json({ instances });
  } catch (error) {
    console.error("Failed to read Flower monitor data:", error);
    return NextResponse.json({ instances: [], error: "Celery monitor unavailable" }, { status: 502 });
  }
}
