// F06 — browser fetcher for GET /api/servers/[id]/timeline. Same envelope handling as src/lib/api-client.ts `request()`
// (kept local so this feature does not edit the shared client).
import { ApiError } from "@/lib/api-client";
import type { TimelineResponse } from "./f06-types";

type Envelope = { success?: boolean; data?: unknown; message?: string | null; error?: string };

export async function fetchServerTimeline(serverId: string, limit = 50): Promise<TimelineResponse> {
  let response: Response;
  try {
    response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/timeline?limit=${limit}`, { cache: "no-store" });
  } catch {
    throw new ApiError("Could not reach the server. Check your connection.");
  }
  if (response.status === 401 && typeof window !== "undefined") {
    window.location.assign("/login");
    throw new ApiError("Your session has expired.", 401);
  }
  const payload = await response.json().catch(() => null) as Envelope | null;
  if (!payload || typeof payload !== "object") throw new ApiError(`Unexpected response (${response.status}).`, response.status);
  if (payload.success === false || !response.ok) throw new ApiError(payload.message ?? payload.error ?? `Request failed (${response.status}).`, response.status);
  return payload.data as TimelineResponse;
}
