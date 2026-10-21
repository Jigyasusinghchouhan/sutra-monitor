// F15 — alert preview + per-channel test. Shared between the preview route and the Configuration → Notifications UI.

export const F15_CHANNELS = ["teams", "email", "power_automate", "escalation"] as const;
export type F15Channel = (typeof F15_CHANNELS)[number];

export const F15_EVENT_TYPES = ["failure", "recovery", "reminder", "escalation"] as const;
export type F15EventType = (typeof F15_EVENT_TYPES)[number];

export const F15_CHANNEL_LABEL: Record<F15Channel, string> = {
  teams: "Microsoft Teams",
  email: "Email (SMTP)",
  power_automate: "Power Automate",
  escalation: "Escalation (Teams)",
};

export const F15_EVENT_LABEL: Record<F15EventType, string> = {
  failure: "Failure",
  recovery: "Recovery",
  reminder: "Reminder",
  escalation: "Escalation",
};

/** A loose Adaptive Card shape: enough for the visual renderer, which ignores what it does not know. */
export type F15AdaptiveElement = { type: string; [key: string]: unknown };
export type F15AdaptiveCard = { type: string; version?: string; body?: F15AdaptiveElement[]; actions?: F15AdaptiveElement[]; [key: string]: unknown };

/** `data` of POST /api/notifications/preview. Only the parts that apply to the channel are present. */
export type F15Preview = {
  /** Always true: the content is built from a made-up sample incident, never from real data. */
  sample: true;
  channel: F15Channel;
  /** The event type actually rendered (the escalation channel only ever carries escalations). */
  eventType: F15EventType;
  subject?: string;
  teamsCard?: F15AdaptiveCard;
  html?: string;
  text?: string;
  json?: Record<string, unknown>;
};

/** One row of `results` from POST /api/notifications/test (unchanged shape; "escalation" only when asked for). */
export type F15TestResult = { channel: "teams" | "smtp" | "power_automate" | "escalation"; ok: boolean; error?: string };
