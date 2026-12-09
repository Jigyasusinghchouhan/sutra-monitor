import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { logAudit } from "@/lib/audit";
import { fail, failFrom, ok } from "@/lib/api-response";
import { isOsFamily } from "@/lib/os-family";
import { fetchServerSummaries } from "@/lib/server-summary";

export const runtime = "nodejs";

export async function GET() {
  const authz = await authorize("tv:read"); if ("error" in authz) return failFrom(authz.error);
  return ok({ servers: await fetchServerSummaries() });
}

const STAGES = ["production", "staging", "development"] as const;
const HOSTING = ["aws", "on_prem"] as const;

export async function POST(request: NextRequest) {
  const authz = await authorize("servers:write"); if ("error" in authz) return failFrom(authz.error);
  const admin = authz.admin;
  const body = await request.json().catch(() => null);
  const displayName = typeof body?.displayName === "string" ? body.displayName.trim() : "";
  const hostname = typeof body?.hostname === "string" ? body.hostname.trim() : "";
  const environment = STAGES.includes(body?.environment) ? body.environment : "production";
  const hosting = HOSTING.includes(body?.hosting) ? body.hosting : "on_prem";
  if (body?.osFamily !== undefined && body.osFamily !== null && !isOsFamily(body.osFamily)) return fail("osFamily must be linux, windows, macos or docker.", 400);
  const osFamily = isOsFamily(body?.osFamily) ? body.osFamily : null;
  const awsInstanceId = typeof body?.awsInstanceId === "string" && body.awsInstanceId.trim() ? body.awsInstanceId.trim().slice(0, 40) : null;
  const awsRegion = typeof body?.awsRegion === "string" && /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(body.awsRegion) ? body.awsRegion : null;
  const customTags: string[] = Array.isArray(body?.tags)
    ? body.tags.filter((tag: unknown): tag is string => typeof tag === "string" && tag.trim().length > 0 && tag.trim().length <= 40).map((tag: string) => tag.trim().toLowerCase())
    : [];

  if (!displayName || !hostname || displayName.length > 120 || hostname.length > 255) {
    return fail("A valid display name and hostname are required.", 400);
  }

  const tags = [environment, ...new Set(customTags.filter((tag) => tag !== environment))];

  const result = await db.query(
    `INSERT INTO servers (display_name, hostname, tags, created_by, environment, aws_instance_id, aws_region, os_family)
     VALUES ($1, $2, $3::text[], $4, $5, $6, $7, $8) RETURNING id`,
    [displayName, hostname, tags, admin.id, hosting, hosting === "aws" ? awsInstanceId : null, hosting === "aws" ? awsRegion : null, osFamily],
  );
  const id = result.rows[0].id as string;
  await logAudit({ actorId: admin.id, action: "server.create", targetType: "server", targetId: id, detail: { displayName, hostname, hosting, osFamily } });

  const [server] = await fetchServerSummaries(id);
  return ok({ server }, { status: 201 });
}
