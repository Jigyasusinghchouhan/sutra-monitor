import { NextResponse } from "next/server";
import { API_OPERATIONS } from "@/lib/api-registry";
import { buildOpenApi } from "@/lib/openapi";

export const runtime = "nodejs";

/** Public OpenAPI 3.1 description of the token-accessible API, generated from src/lib/api-registry.ts (no data, no secrets). */
export async function GET() {
  let serverUrl = "/api";
  try { if (process.env.NEXT_PUBLIC_APP_URL) serverUrl = `${new URL(process.env.NEXT_PUBLIC_APP_URL).origin}/api`; } catch { /* relative URL */ }
  return NextResponse.json(buildOpenApi(API_OPERATIONS, { version: process.env.npm_package_version ?? "0.1.0", serverUrl }), { headers: { "Cache-Control": "public, max-age=300" } });
}
