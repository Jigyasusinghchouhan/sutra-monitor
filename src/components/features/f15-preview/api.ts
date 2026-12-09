import type { F15Channel, F15EventType, F15Preview, F15TestResult } from "@/lib/features/f15-types";

/** POST /api/notifications/preview — envelope { success, data, message }. */
export async function fetchF15Preview(channel: F15Channel, eventType: F15EventType): Promise<F15Preview> {
  let response: Response;
  try {
    response = await fetch("/api/notifications/preview", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel, eventType }), cache: "no-store",
    });
  } catch {
    throw new Error("Could not reach the server. Check your connection.");
  }
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: F15Preview | null; message?: string | null; error?: string } | null;
  if (!response.ok || !payload?.success || !payload.data) throw new Error(payload?.message ?? payload?.error ?? `Preview failed (${response.status}).`);
  return payload.data;
}

/** POST /api/notifications/test { channel } — sends ONE real test message through that channel's saved destination. */
export async function sendF15Test(channel: F15Channel): Promise<F15TestResult> {
  let response: Response;
  try {
    response = await fetch("/api/notifications/test", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel }), cache: "no-store",
    });
  } catch {
    throw new Error("Could not reach the server. Check your connection.");
  }
  const payload = await response.json().catch(() => null) as { results?: F15TestResult[]; error?: string } | null;
  if (!response.ok || !payload?.results) throw new Error(payload?.error ?? `Test failed (${response.status}).`);
  const result = payload.results[0];
  if (!result) throw new Error("The server returned no result for this channel.");
  return result;
}

export type F15TestState = { status: "idle" } | { status: "sending" } | { status: "done"; ok: boolean; message: string };

export async function runF15Test(channel: F15Channel): Promise<F15TestState> {
  try {
    const result = await sendF15Test(channel);
    return { status: "done", ok: result.ok, message: result.ok ? "Test sent successfully." : result.error ?? "Send failed." };
  } catch (error) {
    return { status: "done", ok: false, message: error instanceof Error ? error.message : "Send failed." };
  }
}
