import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { fail, failFrom, ok } from "@/lib/api-response";
import { rateLimit } from "@/lib/rate-limit";
import { buildF15Preview } from "@/lib/features/f15-sample";
import { F15_CHANNELS, F15_EVENT_TYPES, type F15Channel, type F15EventType } from "@/lib/features/f15-types";

export const runtime = "nodejs";

const PREVIEWS_PER_MINUTE = 60;

/**
 * POST /api/notifications/preview { channel, eventType }
 * Renders what the worker would send on one channel for a made-up SAMPLE incident, with the worker's own formatters
 * (apps/worker/src/formatters.ts). Read-only: nothing is sent, nothing is stored, no settings or secrets are read —
 * hence no audit entry (see NO_AUDIT in tests/rbac.test.ts). Same permission as the notification settings.
 */
export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return failFrom(authz.error);

  const limited = rateLimit(`notifications-preview:${authz.admin.id}`, PREVIEWS_PER_MINUTE, 60_000);
  if (!limited.ok) return fail(`Too many preview requests. Try again in ${limited.retryAfterSec}s.`, 429);

  const body = await request.json().catch(() => null) as { channel?: unknown; eventType?: unknown } | null;
  const channel = body && typeof body === "object" ? body.channel : undefined;
  const eventType = body && typeof body === "object" ? body.eventType : undefined;
  if (typeof channel !== "string" || !(F15_CHANNELS as readonly string[]).includes(channel)) {
    return fail(`channel must be one of: ${F15_CHANNELS.join(", ")}.`);
  }
  if (typeof eventType !== "string" || !(F15_EVENT_TYPES as readonly string[]).includes(eventType)) {
    return fail(`eventType must be one of: ${F15_EVENT_TYPES.join(", ")}.`);
  }

  return ok(buildF15Preview(channel as F15Channel, eventType as F15EventType));
}
