import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { fetchDockerVolumes } from "@/lib/docker";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const volumes = await fetchDockerVolumes();
  return NextResponse.json({ volumes });
}
