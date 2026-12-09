import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { fetchDockerContainers } from "@/lib/docker";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const containers = await fetchDockerContainers();
  return NextResponse.json({ containers });
}
