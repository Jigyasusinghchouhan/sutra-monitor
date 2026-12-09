import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { fetchFlowerWorkerTables } from "@/lib/flower-monitor";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  try {
    const instances = await fetchFlowerWorkerTables();
    return NextResponse.json({ instances });
  } catch (error) {
    console.error("Failed to fetch Flower worker tables:", error);
    return NextResponse.json({ instances: [] });
  }
}
