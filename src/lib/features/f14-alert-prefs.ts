// F14: request parsing/validation for PUT /api/me/alert-preferences, and row -> DTO mapping. Pure (no DB, no DNS):
// the route adds the resolved-address SSRF check and the "servers exist" check on top.
import { formatTimeOfDay, isSeverity, isValidEmail, isValidTimeZone, parseTimeOfDay, SUBSCRIBABLE_EVENTS } from "../../../apps/worker/src/subscription-rules";
import { validateTargetUrl } from "../../../apps/worker/src/net-guard";
import type { AlertPreferencesDto, F14EventType, F14Severity } from "./f14-types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SERVERS = 500;

export type ParsedPreferences = {
  personalEmail: string | null;
  webhookUrl: string | null;      // new webhook to encrypt + store (already https + structurally SSRF-checked)
  clearWebhook: boolean;
  serverScope: "all" | "selected";
  serverIds: string[];
  minSeverity: F14Severity;
  eventTypes: F14EventType[];
  quietStart: string | null;      // "HH:MM"
  quietEnd: string | null;
  timezone: string;
  paused: boolean;
};

export function parsePreferences(body: unknown): { ok: true; value: ParsedPreferences } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "A JSON object is required." };
  const b = body as Record<string, unknown>;

  let personalEmail: string | null = null;
  if (b.personalEmail !== undefined && b.personalEmail !== null) {
    if (typeof b.personalEmail !== "string") return { ok: false, error: "personalEmail must be a string." };
    const trimmed = b.personalEmail.trim();
    if (trimmed !== "") {
      if (!isValidEmail(trimmed)) return { ok: false, error: "Enter a single valid email address (name@example.com)." };
      personalEmail = trimmed;
    }
  }

  const clearWebhook = b.clearWebhook === true;
  let webhookUrl: string | null = null;
  if (b.webhook !== undefined && b.webhook !== null) {
    if (typeof b.webhook !== "string") return { ok: false, error: "webhook must be a string." };
    const trimmed = b.webhook.trim();
    if (trimmed !== "") {
      if (clearWebhook) return { ok: false, error: "Either paste a new webhook or remove it, not both." };
      // Fetched server-side by the worker: same SSRF rules as the team webhooks, https only.
      const target = validateTargetUrl(trimmed, { httpsOnly: true });
      if (!target.ok) return { ok: false, error: `Webhook: ${target.error}` };
      webhookUrl = target.url.toString();
    }
  }

  const serverScope = b.serverScope ?? "all";
  if (serverScope !== "all" && serverScope !== "selected") return { ok: false, error: "serverScope must be 'all' or 'selected'." };
  const rawIds = b.serverIds ?? [];
  if (!Array.isArray(rawIds) || rawIds.length > MAX_SERVERS || !rawIds.every((id) => typeof id === "string" && UUID_RE.test(id))) {
    return { ok: false, error: `serverIds must be a list of server ids (max ${MAX_SERVERS}).` };
  }
  const serverIds = serverScope === "selected" ? [...new Set((rawIds as string[]).map((id) => id.toLowerCase()))] : [];
  if (serverScope === "selected" && serverIds.length === 0) return { ok: false, error: "Pick at least one server, or choose all servers." };

  const minSeverity = b.minSeverity ?? "warning";
  if (!isSeverity(minSeverity)) return { ok: false, error: "minSeverity must be info, warning or critical." };

  const rawEvents = b.eventTypes ?? [...SUBSCRIBABLE_EVENTS];
  if (!Array.isArray(rawEvents) || !rawEvents.every((e) => typeof e === "string" && (SUBSCRIBABLE_EVENTS as readonly string[]).includes(e))) {
    return { ok: false, error: "eventTypes may only contain failure, recovery and escalation." };
  }
  const eventTypes = SUBSCRIBABLE_EVENTS.filter((e) => (rawEvents as string[]).includes(e)) as F14EventType[];

  const startRaw = b.quietStart ?? null;
  const endRaw = b.quietEnd ?? null;
  const noStart = startRaw === null || startRaw === "";
  const noEnd = endRaw === null || endRaw === "";
  let quietStart: string | null = null;
  let quietEnd: string | null = null;
  if (noStart !== noEnd) return { ok: false, error: "Quiet hours need both a start and an end time." };
  if (!noStart) {
    quietStart = parseTimeOfDay(startRaw) === null ? null : formatTimeOfDay(startRaw);
    quietEnd = parseTimeOfDay(endRaw) === null ? null : formatTimeOfDay(endRaw);
    if (!quietStart || !quietEnd) return { ok: false, error: "Quiet hours must be times like 22:00." };
    if (quietStart === quietEnd) return { ok: false, error: "Quiet hours start and end must differ." };
  }

  const timezone = b.timezone ?? "UTC";
  if (!isValidTimeZone(timezone)) return { ok: false, error: "timezone must be a valid IANA time zone (e.g. Europe/London)." };

  if (b.paused !== undefined && typeof b.paused !== "boolean") return { ok: false, error: "paused must be true or false." };
  const paused = b.paused === true;

  return { ok: true, value: { personalEmail, webhookUrl, clearWebhook, serverScope, serverIds, minSeverity, eventTypes, quietStart, quietEnd, timezone, paused } };
}

/** Columns every SELECT/RETURNING of a subscription uses — the ciphertext itself is never selected. */
export const PREFERENCE_COLUMNS = `personal_email AS "personalEmail", teams_webhook_ciphertext IS NOT NULL AS "hasWebhook", teams_webhook_hint AS "webhookHint",
  server_scope AS "serverScope", server_ids::text[] AS "serverIds", min_severity AS "minSeverity", event_types AS "eventTypes",
  quiet_start::text AS "quietStart", quiet_end::text AS "quietEnd", timezone, paused, updated_at AS "updatedAt"`;

export function toPreferencesDto(row: Record<string, unknown> | undefined): AlertPreferencesDto {
  if (!row) {
    return {
      personalEmail: null, hasWebhook: false, webhookHint: null, serverScope: "all", serverIds: [], minSeverity: "warning",
      eventTypes: [...SUBSCRIBABLE_EVENTS], quietStart: null, quietEnd: null, timezone: "UTC", paused: false, updatedAt: null,
    };
  }
  return {
    personalEmail: (row.personalEmail as string | null) ?? null,
    hasWebhook: Boolean(row.hasWebhook),
    webhookHint: row.hasWebhook ? ((row.webhookHint as string | null) ?? null) : null,
    serverScope: row.serverScope === "selected" ? "selected" : "all",
    serverIds: (row.serverIds as string[] | null) ?? [],
    minSeverity: isSeverity(row.minSeverity) ? row.minSeverity : "warning",
    eventTypes: ((row.eventTypes as string[] | null) ?? []).filter((e): e is F14EventType => (SUBSCRIBABLE_EVENTS as readonly string[]).includes(e)),
    quietStart: formatTimeOfDay(row.quietStart),
    quietEnd: formatTimeOfDay(row.quietEnd),
    timezone: (row.timezone as string) || "UTC",
    paused: Boolean(row.paused),
    updatedAt: row.updatedAt ? new Date(row.updatedAt as string).toISOString() : null,
  };
}
