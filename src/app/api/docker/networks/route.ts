import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { fetchDockerNetworks } from "@/lib/docker";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const networks = await fetchDockerNetworks();
  return NextResponse.json({ networks });
}
