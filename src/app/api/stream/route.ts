import { NextRequest } from "next/server";
import { authorize } from "@/lib/authz";
import { failFrom } from "@/lib/api-response";
import { eventsSince, latestEventId } from "@/lib/status-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const POLL_MS = Number(process.env.MONITOR_STREAM_POLL_MS ?? 2000);
const HEARTBEAT_MS = 15_000;
// A long-lived connection must not outlive the session it was authorised with: close after this long and let EventSource reconnect (re-authorising).
const MAX_LIFETIME_MS = Number(process.env.MONITOR_STREAM_MAX_MS ?? 5 * 60_000);

/** Server-Sent Events. Each status change is `id: <n>\nevent: status\ndata: <StatusEventDto JSON>`; a `: heartbeat` comment every 15 s keeps proxies open.
 * Resume with the `Last-Event-ID` header (EventSource does it automatically) or ?since=<id>. Without either, the stream starts at "now". */
export async function GET(request: NextRequest) {
  const authz = await authorize("tv:read"); if ("error" in authz) return failFrom(authz.error);
  const header = request.headers.get("last-event-id") ?? request.nextUrl.searchParams.get("since");
  let cursor = header !== null && Number.isFinite(Number(header)) ? Math.max(0, Math.trunc(Number(header))) : await latestEventId();

  const encoder = new TextEncoder();
  let timers: Array<ReturnType<typeof setInterval>> = [];
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return;
        closed = true;
        timers.forEach(clearInterval); timers = [];
        try { controller.close(); } catch { /* already closed */ }
      };
      const send = (text: string) => { if (!closed) { try { controller.enqueue(encoder.encode(text)); } catch { close(); } } };
      request.signal.addEventListener("abort", close);
      send(`retry: 3000\n: connected\n\n`);
      let polling = false;
      timers.push(setInterval(async () => {
        if (closed || polling) return;
        polling = true;
        try {
          for (const e of await eventsSince(cursor, 100)) { cursor = e.id; send(`id: ${e.id}\nevent: status\ndata: ${JSON.stringify(e)}\n\n`); }
        } catch { /* transient DB error: try again next tick */ } finally { polling = false; }
      }, POLL_MS));
      timers.push(setInterval(() => send(`: heartbeat\n\n`), HEARTBEAT_MS));
      timers.push(setTimeout(close, MAX_LIFETIME_MS) as unknown as ReturnType<typeof setInterval>);
    },
    cancel() { closed = true; timers.forEach(clearInterval); timers = []; },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no",
  } });
}
