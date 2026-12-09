import { NextResponse } from "next/server";
import { authorize } from "@/lib/authz";
import { fetchDockerImages } from "@/lib/docker";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("monitoring:read"); if ("error" in authz) return authz.error;
  const images = await fetchDockerImages();
  return NextResponse.json({ images });
}
