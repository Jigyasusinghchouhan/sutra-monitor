import { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api-response";
import { authenticateMetricToken, SeriesLimitError, storePoints } from "@/lib/custom-metrics-store";
import { MAX_BODY_BYTES, parseIngestBody } from "@/lib/custom-metrics";
import { db } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/** Token-authenticated metric push (bearer token with scope "ingest"). Strict: one invalid point rejects the whole batch. */
export async function POST(request: NextRequest) {
  const ipLimit = rateLimit(`metrics-ingest-ip:${clientIp(request)}`, 600, 60_000);
  if (!ipLimit.ok) return fail("Too many requests.", 429, { retryAfterSec: ipLimit.retryAfterSec });
  const token = await authenticateMetricToken(request.headers.get("authorization"), "ingest");
  if (!token) return fail("A valid ingest bearer token is required.", 401);
  const limit = rateLimit(`metrics-ingest:${token.id}`, 120, 60_000);
  if (!limit.ok) return fail("Rate limit exceeded for this token (120 requests/minute).", 429, { retryAfterSec: limit.retryAfterSec });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return fail("Payload too large.", 413);
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return fail("Payload too large.", 413);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return fail("Body must be valid JSON.", 400); }
  const parsed = parseIngestBody(body);
  if (!parsed.ok) return fail("Invalid metrics batch.", 422, { errors: parsed.errors });
  try {
    const accepted = await storePoints(db, "ingest", null, parsed.points);
    return ok({ accepted }, { status: 202 });
  } catch (error) {
    if (error instanceof SeriesLimitError) return fail(error.message, 422);
    throw error;
  }
}
