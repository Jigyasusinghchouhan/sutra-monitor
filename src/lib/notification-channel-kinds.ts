// Client-safe constants for the extra notification channels. Kept free of server imports (net-guard uses node:dns)
// so "use client" components can import them without pulling server code into the browser bundle.
export const CHANNEL_KINDS = ["slack", "teams_webhook", "pagerduty", "webhook", "google_chat", "email", "web_push"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const CHANNEL_LABEL: Record<ChannelKind, string> = {
  slack: "Slack", teams_webhook: "Microsoft Teams", pagerduty: "PagerDuty", webhook: "Signed webhook", google_chat: "💬 Google Chat", email: "✉️ Email", web_push: "Web Push (mobile / browser)",
};
export const MAX_EMAIL_RECIPIENTS = 20;

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** Splits on commas, semicolons, whitespace and newlines; trims, lower-cases, dedupes (order kept). */
export function parseRecipients(raw: unknown): string[] {
  const text = Array.isArray(raw) ? raw.join(",") : typeof raw === "string" ? raw : "";
  const out: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    const v = part.trim().toLowerCase();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/** 1-20 distinct valid addresses. Header injection is impossible: whitespace/CR/LF/commas are separators, not part of an address. */
export function validateRecipients(raw: unknown): { ok: true; recipients: string[] } | { ok: false; error: string } {
  const recipients = parseRecipients(raw);
  if (recipients.length < 1) return { ok: false, error: "Enter at least one recipient email address." };
  if (recipients.length > MAX_EMAIL_RECIPIENTS) return { ok: false, error: `At most ${MAX_EMAIL_RECIPIENTS} recipients per channel.` };
  const bad = recipients.find((r) => r.length > 254 || !EMAIL_RE.test(r));
  if (bad) return { ok: false, error: `"${bad.slice(0, 80)}" is not a valid email address.` };
  return { ok: true, recipients };
}

export const GOOGLE_CHAT_HOST = "chat.googleapis.com";
/** https + host chat.googleapis.com + /v1/spaces/... path. Returns an error message or null. */
export function validateGoogleChatUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return "Google Chat webhook URL is required.";
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return "Google Chat webhook URL is not a valid URL."; }
  if (u.protocol !== "https:") return "Google Chat webhook URL must use https://.";
  if (u.hostname.toLowerCase() !== GOOGLE_CHAT_HOST || u.port !== "" || u.username || u.password) return `Google Chat webhook URL must be on ${GOOGLE_CHAT_HOST}.`;
  if (!/^\/v1\/spaces\/[^/]+\/messages$/.test(u.pathname)) return "Google Chat webhook URL must look like https://chat.googleapis.com/v1/spaces/…/messages?key=…&token=….";
  return null;
}
