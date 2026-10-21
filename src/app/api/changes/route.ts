import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { failFrom, ok } from "@/lib/api-response";
import { eventsSince, latestEventId } from "@/lib/status-events";

export const runtime = "nodejs";

/** Polling fallback for the SSE stream: events with id > ?since (default: none, just the latest id), oldest first, max 200. */
export async function GET(request: NextRequest) {
  const authz = await authorize("tv:read"); if ("error" in authz) return failFrom(authz.error);
  const raw = request.nextUrl.searchParams.get("since");
  const since = raw === null ? null : Math.max(0, Math.trunc(Number(raw)) || 0);
  if (since === null) return ok({ events: [], latestId: await latestEventId() });
  const events = await eventsSince(since);
  return ok({ events, latestId: events.length > 0 ? events[events.length - 1].id : await latestEventId() });
}
