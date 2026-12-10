// Validation + display helpers for the extra notification channels (Slack, Teams webhook, PagerDuty, signed webhook, Google Chat, Email).
// Pure (no I/O) except validateChannelTarget's DNS check; the API routes own persistence and encryption.
import { validateResolvedTarget, validateTargetUrl } from "../../apps/worker/src/net-guard";

import { CHANNEL_KINDS, CHANNEL_LABEL, parseRecipients, validateGoogleChatUrl, validateRecipients, type ChannelKind } from "./notification-channel-kinds";
export { CHANNEL_KINDS, CHANNEL_LABEL, parseRecipients, validateGoogleChatUrl, validateRecipients };
export type { ChannelKind };

export const isChannelKind = (v: unknown): v is ChannelKind => typeof v === "string" && (CHANNEL_KINDS as readonly string[]).includes(v);

const PD_KEY = /^[A-Za-z0-9]{20,64}$/;

/** Shape check only (no network). Returns an error message or null. */
export function validateChannelName(name: unknown): string | null {
  if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 80) return "Name must be 1 to 80 characters.";
  return null;
}

export function validateChannelTargetShape(kind: ChannelKind, target: unknown): string | null {
  if (kind === "web_push") return target === "devices" ? null : "A web push channel has no target (it sends to every subscribed device).";
  if (kind === "email") { const r = validateRecipients(target); return r.ok ? null : r.error; }
  if (kind === "google_chat") return validateGoogleChatUrl(target);
  if (typeof target !== "string" || target.trim() === "") return kind === "pagerduty" ? "PagerDuty routing key is required." : "Webhook URL is required.";
  if (kind === "pagerduty") return PD_KEY.test(target.trim()) ? null : "PagerDuty routing key must be 20-64 letters/digits (the Events API v2 integration key).";
  const parsed = validateTargetUrl(target.trim(), { httpsOnly: true });
  return parsed.ok ? null : parsed.error;
}

/** The value to store as the channel target: recipients normalised to one deduped address per line, anything else trimmed. */
export function normalizeTarget(kind: ChannelKind, target: string): string {
  return kind === "email" ? parseRecipients(target).join("\n") : target.trim();
}

/** Shape check plus the SSRF resolution check used for every operator-supplied outbound URL. */
export async function validateChannelTarget(kind: ChannelKind, target: unknown): Promise<string | null> {
  const shape = validateChannelTargetShape(kind, target);
  if (shape || kind === "pagerduty" || kind === "email" || kind === "web_push") return shape;
  const parsed = validateTargetUrl((target as string).trim(), { httpsOnly: true });
  if (!parsed.ok) return parsed.error;
  const resolved = await validateResolvedTarget(parsed.url.hostname);
  return resolved.ok ? null : resolved.error;
}

export function validateSigningSecret(secret: unknown): string | null {
  if (typeof secret !== "string") return "Signing secret must be text.";
  if (secret.length < 16 || secret.length > 256) return "Signing secret must be 16 to 256 characters.";
  return null;
}

/** What the UI may show about a stored secret: never the whole value. URL -> host plus last 4 characters; key -> last 4 only. */
export function secretHint(kind: ChannelKind, plain: string | null): string | null {
  if (!plain) return null;
  if (kind === "email") { const list = parseRecipients(plain); return `${list.length} recipient${list.length === 1 ? "" : "s"}: ${list.slice(0, 2).join(", ")}${list.length > 2 ? ", …" : ""}`; }
  const tail = plain.slice(-4);
  if (kind === "pagerduty") return `••••${tail}`;
  try { return `${new URL(plain).host}/…${tail}`; } catch { return `••••${tail}`; }
}

/** A step notifies either a fixed channel or whoever is on call on a schedule (resolved when the step fires). Exactly one of the two is set. */
export type PolicyStepInput = { delayMinutes: number; channelId: string | null; scheduleId: string | null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** Steps must be 1..20, each with a channel id and a whole-minute delay 0..1440, delays non-decreasing (a later step never fires before an earlier one). */
export function validateSteps(steps: unknown): { ok: true; steps: PolicyStepInput[] } | { ok: false; error: string } {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 20) return { ok: false, error: "A policy needs 1 to 20 steps." };
  const out: PolicyStepInput[] = [];
  for (const [i, raw] of steps.entries()) {
    const delay = Number((raw as { delayMinutes?: unknown })?.delayMinutes);
    const channelId = (raw as { channelId?: unknown })?.channelId;
    const scheduleId = (raw as { scheduleId?: unknown })?.scheduleId;
    if (!Number.isInteger(delay) || delay < 0 || delay > 1440) return { ok: false, error: `Step ${i + 1}: delay must be a whole number of minutes between 0 and 1440.` };
    if (isUuid(scheduleId) && (channelId === undefined || channelId === null || channelId === "")) { /* on-call step */ }
    else if (!isUuid(channelId) || (scheduleId !== undefined && scheduleId !== null && scheduleId !== "")) return { ok: false, error: `Step ${i + 1}: choose a channel or an on-call schedule.` };
    if (out.length > 0 && delay < out[out.length - 1].delayMinutes) return { ok: false, error: `Step ${i + 1}: delays must not decrease from one step to the next.` };
    out.push({ delayMinutes: delay, channelId: isUuid(channelId) ? channelId : null, scheduleId: isUuid(scheduleId) ? scheduleId : null });
  }
  return { ok: true, steps: out };
}
